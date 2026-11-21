/**
 * Сквозной двухклиентский сценарий эпика E10 (E10-S6, AC1–AC2, AC6; AD-30,
 * AD-34, AD-39, AD-42, AD-44, AD-50).
 *
 * Что доказывается **одним** прогоном, а не набором юнит-тестов: сигнал (S2),
 * политика (S3) и отказ (S4) работают подряд, на двух независимых клиентах, в
 * одной временной линии, и каждый шаг виден в состоянии, а не в намерении.
 *
 * 1. **Встреча.** Оба клиента открывают одну заметку и видят друг друга: каждый
 *    публикует присутствие, каждый получает чужое, `checklistPeers === 1`.
 * 2. **Правка с дублем и задержкой.** Каждый добавляет пункт и пишет текст; кадры
 *    доставляются по расписанию `duplicateEvery` + `delayEvery`, и документы
 *    сходятся (state vector, порядок, `id`, тексты). Дубль — вторая доставка того
 *    же кадра, а не «второй кадр».
 * 3. **Перестановка при втором клиенте недоступна.** `canMoveUp`/`canMoveDown` и
 *    `canReorder` ложны у обеих сторон, причина — строка словаря, а прямой вызов
 *    порта даёт `REORDER_BLOCKED_PEER` без строки `yjs_updates` и без кадра.
 * 4. **Оба офлайн.** Сокеты закрыты, awareness пуст, оба переставляют **один** и
 *    тот же пункт: у каждого `sent === false`, новая строка `acked = 0`,
 *    локальный документ валиден.
 * 5. **Слияние — отказ, а не «первый победил».** После возврата связи каждый
 *    получает чужой апдейт и **обе** стороны отвергают его типизированно
 *    (`CHECKLIST_DUPLICATE_ITEM_ID`): строки не появляется, байты документа
 *    прежние, `notes.title` не пересчитывается, «починки» нет.
 * 6. **Read-only с причиной.** Экран каждой стороны — строки без единого действия,
 *    коллизия в словаре, локальная правка отклонена кодом.
 * 7. **Снятие.** Второй клиент уходит (сервер присылает removal-update), у первого
 *    `checklistPeers === 0`, коллизия снята, перестановка снова выполняется и даёт
 *    ровно одну строку хвоста и один кадр.
 *
 * Числа печатаются одной строкой `[E10] {…}` (AD-39): только счётчики, коды,
 * размеры и время. Ни текста пунктов, ни состояния awareness, ни payload, ни
 * base64 в выводе нет.
 *
 * Пять повторов — не «на всякий случай»: геометрия прогона обязана совпасть, а
 * время и байтовые размеры — единственное, что гуляет (случайные `clientID`
 * документов и загрузка хоста).
 */

import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { carriesOnlyDeleteSet } from '@/shared/lib/content/compaction/durableStateVector';
import { readChecklistItems } from '@/shared/lib/content';
import { SESSION_SCOPED_TABLES } from '@/shared/lib/session/wipe';
import { LATEST_SCHEMA_VERSION } from '@/shared/lib/storage/migrations';
import { SYNC_SESSION_PHASES } from '@/shared/lib/sync';

import {
  CHECKLIST_ACTION_TEXTS,
  checklistReorderReason,
} from '@/features/edit-checklist/model/checklistActionState';
import {
  CHECKLIST_COLLISION_TEXTS,
  describeChecklistCollision,
  resolveNoteView,
} from '@/pages/note-view/model/noteViewState';

import {
  NOTE_ID,
  contentBody,
  contentStep,
  emptyChecklistFixture,
  initialSnapshotChanges,
  openEpic10Scenario,
  pageOf,
  type Epic10Client,
  type Epic10Scenario,
} from './support';

/** Сколько раз сценарий повторяется для медианы времени (как § `[E6]`–§ `[E9]`). */
const REPEATS = 5;

/** Тексты пунктов сценария: короткие, чтобы документ был предсказуем по размеру. */
const TEXT_A = 'alpha text';
const TEXT_B = 'beta text';

/** Расписание доставки правок: каждый второй кадр — дважды и с задержкой. */
const DELIVERY_SCHEDULE = { duplicateEvery: 2, delayEvery: 2, delayDepth: 1 } as const;

let scenario: Epic10Scenario | undefined;

afterEach(async () => {
  await scenario?.close();
  scenario = undefined;
});

/** Байты равны: `toEqual` на `Uint8Array` сравнивает индексы, но не длину. */
function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return Buffer.from(left).equals(Buffer.from(right));
}

/** Состояние строки документа: id, текст, `checked` — значения, не Yjs-объекты. */
interface ItemView {
  readonly id: string;
  readonly text: string;
  readonly checked: boolean;
}

function itemsOf(client: Epic10Client): readonly ItemView[] {
  return client
    .noteSession(NOTE_ID)
    ?.editor()
    .state.rows.map((row) => ({ id: row.id, text: row.text, checked: row.checked })) ?? [];
}

/** Числа прогона: только счётчики, коды, размеры и время (AD-39). */
interface ScenarioNumbers {
  readonly dataFrames: number;
  readonly dataDelivered: number;
  readonly duplicates: number;
  readonly delays: number;
  readonly awarenessFrames: number;
  readonly awarenessApplied: number;
  readonly awarenessDropped: number;
  readonly awarenessPublished: number;
  readonly peersMeeting: number;
  readonly peersAfterLeave: number;
  readonly reorderBlocked: number;
  readonly offlineReorders: number;
  readonly refusals: number;
  readonly refusalCode: string;
  readonly reorderRowsAfterLeave: number;
  readonly reorderFramesAfterLeave: number;
  readonly items: number;
  readonly documentBytesA: number;
  readonly documentBytesB: number;
  readonly yjsUpdatesA: number;
  readonly yjsUpdatesB: number;
  readonly yjsUpdatesBeforeCompaction: number;
  readonly sessions: number;
  readonly pullPages: number;
  readonly pullCalls: number;
  readonly pushBatches: number;
  readonly tickets: number;
  readonly compactions: number;
  readonly compacted: number;
  readonly coveredUpdates: number;
  readonly dsRows: number;
  readonly dsAcked: number;
  readonly requests: Readonly<Record<string, number>>;
  readonly endpoints: Readonly<Record<string, number>>;
  readonly rowsA: Readonly<Record<string, number>>;
  readonly rowsB: Readonly<Record<string, number>>;
  readonly schemaVersion: number;
  readonly durationMs: number;
}

/** Счётчики по значениям: одинаковый порядок ключей, чтобы числа были стабильны. */
function tally(values: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};

  for (const value of values) {
    counts[value] = (counts[value] ?? 0) + 1;
  }

  return Object.fromEntries(
    Object.entries(counts).sort(([left], [right]) => left.localeCompare(right)),
  );
}

/** Строки таблиц по именам: снимок нужен для «схема и таблицы те же». */
async function rowsByTable(client: Epic10Client): Promise<Record<string, number>> {
  const tables = await client.snapshot();

  return Object.fromEntries(
    tables
      .filter((table) => table.table !== 'schema_version')
      .map((table) => [table.table, table.count]),
  );
}

/**
 * Один прогон сценария: все шаги AC1 и утверждение на каждом шаге.
 *
 * Порядок шагов — часть доказательства: сигнал появляется **до** политики,
 * политика — до отказа, отказ — до снятия. Переставить их местами значило бы
 * проверять другое поведение.
 */
async function runScenarioOnce(): Promise<ScenarioNumbers> {
  const startedAt = performance.now();
  const s = await openEpic10Scenario();

  scenario = s;

  const fixture = emptyChecklistFixture();

  /** Счётчики сессий: сумма по двум клиентам, а не «на глаз». */
  const totals = {
    sessions: 0,
    pullPages: 0,
    pullCalls: 0,
    pushBatches: 0,
    tickets: 0,
    compactions: 0,
  };

  let pullTransactions = 0;

  /**
   * Один прогон сессии AD-30 с проверкой порядка.
   *
   * `initial` — прогон без курсора: только он несёт шаг
   * `pull-initial-snapshot` (AD-30). Порядок проверяется трассой портов, а не
   * числом: `pull` (snapshot — только без курсора) → `push` → `pull` до
   * `hasMore:false` → `tickets` → `yjs-exchange` → `compaction`.
   *
   * `compacts` — сервер в этом прогоне подтвердил состояние (DV) и порт
   * компакции действительно звался. Без DV шаг `compaction` объявлен в `phases`,
   * но порт не зовётся: компакция — только по DV (AD-34).
   */
  async function runSession(
    client: Epic10Client,
    options: { readonly initial?: boolean; readonly compacts?: boolean; readonly open?: boolean } = {},
  ): Promise<void> {
    const initial = options.initial ?? false;
    const compacts = options.compacts ?? false;
    const open = options.open ?? true;
    const traceBefore = client.trace.length;
    const transactionsBefore = client.pullTransactions();
    const result = await client.run();
    const expected = initial ? [...SYNC_SESSION_PHASES] : SYNC_SESSION_PHASES.slice(1);

    totals.sessions += 1;
    totals.pullPages += result.pullPages;
    totals.pullCalls += result.pullCalls;
    totals.pushBatches += result.pushBatches;
    totals.tickets += result.tickets;
    totals.compactions += result.compactions;

    expect(result.outcome).toBe('completed');
    // Шаги те же и в том же порядке — с точностью до начального снапшота,
    // которого без курсора не бывает (AD-30).
    expect(result.phases).toEqual(expected);

    const trace = client.trace.slice(traceBefore);
    const expectedTrace = [
      ...(initial ? ['pull'] : []),
      'push',
      'pull',
      ...(open ? ['tickets', 'yjs-exchange'] : []),
      ...(open && compacts ? ['compaction'] : []),
    ];

    expect(trace).toEqual(expectedTrace);
    // Ровно один push и один «обычный» pull за сессию; у прогона без курсора
    // плюс один pull-снапшот. Awareness-кадра среди шагов нет вовсе.
    expect(trace.filter((entry) => entry === 'push')).toHaveLength(1);
    expect(trace.filter((entry) => entry === 'pull')).toHaveLength(initial ? 2 : 1);
    expect((SYNC_SESSION_PHASES as readonly string[]).some((phase) => phase.includes('awareness'))).toBe(
      false,
    );
    expect(result.pushedCommands).toBe(0);
    expect(result.pushBatches).toBe(0);

    // Страница и курсор — одной эксклюзивной транзакцией: транзакций ровно
    // столько, сколько страниц применил pull.
    pullTransactions += client.pullTransactions() - transactionsBefore;
    expect(client.pullTransactions() - transactionsBefore).toBe(result.pullPages);
  }

  // --- Шаг 0: заметка приходит в проект pull'ом, документ — сервером
  for (const [client, tag] of [
    [s.a, 'a'],
    [s.b, 'b'],
  ] as const) {
    client.script(
      pageOf({
        cursor: `cursor-e10-${tag}-1`,
        snapshot: true,
        changes: [...initialSnapshotChanges()],
      }),
      pageOf({ cursor: `cursor-e10-${tag}-2` }),
      contentStep(
        contentBody({ noteId: NOTE_ID, update: fixture.update, stateVector: fixture.stateVector }),
        `"e10-${tag}"`,
      ),
      pageOf({ cursor: `cursor-e10-${tag}-3` }),
    );
  }

  await runSession(s.a, { initial: true, open: false });
  await runSession(s.b, { initial: true, open: false });

  for (const client of [s.a, s.b]) {
    expect(await client.countRows('notes')).toBe(1);
    expect(await client.countRows('yjs_updates')).toBe(0);
    expect(await client.countRows('outbox')).toBe(0);
  }

  const clientA = await s.a.openNote(NOTE_ID);
  const clientB = await s.b.openNote(NOTE_ID);

  expect(clientA.controller.getView().phase).toBe('ready');
  expect(clientB.controller.getView().phase).toBe('ready');
  // Обе стороны начали с **одного** контрактного документа: байты фикстуры.
  expect(clientA.opens[0]?.snapshotStateBytes).toBeGreaterThan(0);
  expect(clientB.opens[0]?.snapshotStateBytes).toBe(clientA.opens[0]?.snapshotStateBytes);
  expect(clientA.editor().state.counts.items).toBe(0);

  // --- Шаг 1: встреча — каждый публикует присутствие, каждый получает чужое
  await s.connect('a');
  await s.connect('b');
  await clientA.controller.settle();
  await clientB.controller.settle();

  expect(s.a.realtime.published).toBe(1);
  expect(s.b.realtime.published).toBe(1);
  expect(clientA.controller.getView().checklistPeers).toBe(1);
  expect(clientB.controller.getView().checklistPeers).toBe(1);
  expect(clientA.controller.getView().checklistCollisionCode).toBeNull();
  expect(clientB.controller.getView().checklistCollisionCode).toBeNull();
  // Присутствие проверено не «на глаз»: кадры действительно ушли по каналу.
  expect(s.presenceStats.sent).toBeGreaterThanOrEqual(2);

  // Число наблюдаемых клиентов — из снимка сессии, а не из ожидания: в отчёт
  // попадает то, что прогон действительно показал.
  const peersAtMeeting = clientA.controller.getView().checklistPeers;
  const peersAtMeetingB = clientB.controller.getView().checklistPeers;

  // --- Шаг 2: правка каждого — кадры с дублем и задержкой, документы сходятся
  const addedA = await clientA.editor().addItem();

  expect(addedA).toMatchObject({ ok: true, sent: true, itemCount: 1 });

  const rowA = clientA.editor().state.rows.at(-1);

  if (rowA === undefined) throw new Error('expected the item added by client A');

  const writtenA = await clientA.editor().setItemText(rowA.id, TEXT_A);

  expect(writtenA).toMatchObject({ ok: true, sent: true });

  const addedB = await clientB.editor().addItem();

  expect(addedB).toMatchObject({ ok: true, sent: true, itemCount: 1 });

  const rowB = clientB.editor().state.rows.at(-1);

  if (rowB === undefined) throw new Error('expected the item added by client B');

  const writtenB = await clientB.editor().setItemText(rowB.id, TEXT_B);

  expect(writtenB).toMatchObject({ ok: true, sent: true });
  // Правка — не outbox-команда: четыре строки хвоста и ни одной строки очереди.
  expect(await s.a.countRows('outbox')).toBe(0);
  expect(await s.b.countRows('outbox')).toBe(0);

  const delivery = s.deliverData(DELIVERY_SCHEDULE);

  await clientA.controller.settle();
  await clientB.controller.settle();

  expect(delivery.stats.framesSent).toBe(4);
  expect(delivery.stats.duplicates).toBeGreaterThan(0);
  expect(delivery.stats.delays).toBeGreaterThan(0);
  expect(delivery.dropped).toBe(0);
  // Дубль — вторая доставка того же кадра, а не второй кадр.
  expect(delivery.stats.delivered).toBeGreaterThan(delivery.stats.framesSent);

  // Сходимость: одинаковый state vector — самое сильное утверждение о состоянии,
  // одинаковые строки — о содержимом (порядок, `id`, тексты).
  expect(sameBytes(Y.encodeStateVector(clientA.doc() as Y.Doc), Y.encodeStateVector(clientB.doc() as Y.Doc))).toBe(
    true,
  );
  expect(itemsOf(s.a)).toEqual(itemsOf(s.b));
  expect(itemsOf(s.a)).toHaveLength(2);
  expect(itemsOf(s.a).map((item) => item.text).sort()).toEqual([TEXT_A, TEXT_B].sort());
  expect(itemsOf(s.a).every((item) => item.checked === false)).toBe(true);
  // Ни одна правка не потеряна: входящие апдейты оставили строки в хвосте обеих
  // сторон (дубликат — тоже строка, и это названная цена, а не потеря).
  expect((await s.a.tailRows(NOTE_ID)).length).toBe(5);
  expect((await s.b.tailRows(NOTE_ID)).length).toBe(5);

  // --- Шаг 3: при втором клиенте перестановка недоступна и объяснена
  const sharedItemId = itemsOf(s.a)[0]?.id ?? '';
  let blockedRefusals = 0;

  expect(sharedItemId).not.toBe('');
  expect(itemsOf(s.b)[0]?.id).toBe(sharedItemId);

  for (const [client, record] of [
    [s.a, clientA],
    [s.b, clientB],
  ] as const) {
    const state = record.editor().state;

    expect(state.canReorder).toBe(false);
    expect(state.rows.every((row) => !row.canMoveUp && !row.canMoveDown)).toBe(true);
    // Причина — строка словаря, а не литерал на экране: ровно та, что у среза
    // действий, и только у перестановки.
    expect(checklistReorderReason(state)).toBe(CHECKLIST_ACTION_TEXTS.peer);

    const tailBefore = await client.tailRows(NOTE_ID);
    const framesBefore = client.realtime.sent.length;
    const port = record.controller.readChecklistDocument();

    if (port === null) throw new Error('expected the checklist write port');

    // Обход модели: прямой вызов порта. Дверь отвечает кодом до схемы, мутации и
    // базы — ни строки, ни кадра, ни байта изменения.
    const refusal = await port.reorderChecklistItem(sharedItemId, 1);

    expect(refusal).toEqual({ ok: false, code: 'REORDER_BLOCKED_PEER' });

    if (!refusal.ok) blockedRefusals += 1;

    expect(await client.tailRows(NOTE_ID)).toEqual(tailBefore);
    expect(client.realtime.sent).toHaveLength(framesBefore);
  }

  expect(blockedRefusals).toBe(2);

  // --- Шаг 4: оба офлайн и оба переставляют один и тот же пункт
  await s.disconnect('a');
  await s.disconnect('b');
  await clientA.controller.settle();
  await clientB.controller.settle();

  expect(clientA.controller.getView().checklistPeers).toBe(0);
  expect(clientB.controller.getView().checklistPeers).toBe(0);
  expect(s.a.realtime.peers).toBe(0);
  expect(s.b.realtime.peers).toBe(0);
  expect(clientA.controller.getView().connection).toBe('offline');

  const blockedRowsA = await s.a.tailRows(NOTE_ID);
  const blockedRowsB = await s.b.tailRows(NOTE_ID);
  const offlineMoves: number[] = [];

  for (const record of [clientA, clientB]) {
    const state = record.editor().state;

    // Офлайн — не «второй клиент исчез, значит можно всё»: документ по-прежнему
    // валиден, и перестановка разрешена политикой.
    expect(state.canReorder).toBe(true);

    const moved = await record.editor().moveDown(sharedItemId);

    expect(moved).toMatchObject({ ok: true, sent: false });

    if (moved.ok) offlineMoves.push(moved.seq ?? -1);
  }

  expect(offlineMoves).toHaveLength(2);
  expect(offlineMoves.every((seq) => seq > 0)).toBe(true);

  for (const [client, before] of [
    [s.a, blockedRowsA],
    [s.b, blockedRowsB],
  ] as const) {
    const rows = await client.tailRows(NOTE_ID);

    expect(rows.length).toBe(before.length + 1);

    const last = rows[rows.length - 1];

    if (last === undefined) throw new Error('expected the offline reorder row');

    // `sent === false` — строка durable, но не передана: подтверждения нет.
    expect(last.acked).toBe(0);
    expect(last.quarantined).toBe(0);
    expect(last.bytes).toBeGreaterThan(0);
    // Локальный документ валиден: перестановка пересоздала пункт, а не
    // дублировала его — иначе отказ случился бы уже здесь.
    expect(readChecklistItems(client.noteSession(NOTE_ID)?.doc() as Y.Doc)).toHaveLength(2);
  }

  // --- Шаг 5: возврат связи — обе стороны отвергают чужой апдейт типизированно
  const bytesBeforeMergeA = clientA.bytes();
  const bytesBeforeMergeB = clientB.bytes();
  const tailsBeforeMergeA = await s.a.tailRows(NOTE_ID);
  const tailsBeforeMergeB = await s.b.tailRows(NOTE_ID);
  const titleWritesBeforeA = s.a.titleWrites.length;
  const titleWritesBeforeB = s.b.titleWrites.length;
  const appliedBeforeA = s.a.receives.filter((entry) => entry.applied).length;
  const appliedBeforeB = s.b.receives.filter((entry) => entry.applied).length;
  const framesBeforeResendA = s.a.realtime.sent.length;
  const framesBeforeResendB = s.b.realtime.sent.length;

  await s.connect('a');
  await s.connect('b');
  await clientA.controller.settle();
  await clientB.controller.settle();

  // Присутствие вернулось: у обеих сторон снова один чужой клиент — поэтому
  // коллизия, если она появится, не снимет себя сама «пустым сигналом».
  expect(clientA.controller.getView().checklistPeers).toBe(1);
  expect(clientB.controller.getView().checklistPeers).toBe(1);
  expect(s.a.realtime.published).toBe(2);
  expect(s.b.realtime.published).toBe(2);

  const sentOnReconnectA = s.a.realtime.sent.length - framesBeforeResendA;
  const sentOnReconnectB = s.b.realtime.sent.length - framesBeforeResendB;

  // Неподтверждённый хвост переотправлен на переходе в `connected` — теми же
  // строками, что лежали в базе.
  expect(sentOnReconnectA).toBe(tailsBeforeMergeA.length);
  expect(sentOnReconnectB).toBe(tailsBeforeMergeB.length);

  const merge = s.deliverData();

  await clientA.controller.settle();
  await clientB.controller.settle();

  expect(merge.dropped).toBe(0);

  for (const client of [s.a, s.b]) {
    const refusals = client.receives.filter((entry) => entry.rejected);

    expect(refusals).toHaveLength(1);
    // Код — из словаря читателя чек-листа (AD-38), а не выдуманная строка.
    expect(refusals[0]?.code).toBe('CHECKLIST_DUPLICATE_ITEM_ID');
    expect(refusals[0]?.reason).toBe('DOCUMENT_SCHEMA_INVALID');
  }

  // Отказ не оставляет строки: число новых строк хвоста равно числу
  // применённых апдейтов, и ни одной строки на отвергнутый.
  const appliedAfterA = s.a.receives.filter((entry) => entry.applied).length;
  const appliedAfterB = s.b.receives.filter((entry) => entry.applied).length;
  const tailsAfterMergeA = await s.a.tailRows(NOTE_ID);
  const tailsAfterMergeB = await s.b.tailRows(NOTE_ID);

  expect(tailsAfterMergeA.length - tailsBeforeMergeA.length).toBe(appliedAfterA - appliedBeforeA);
  expect(tailsAfterMergeB.length - tailsBeforeMergeB.length).toBe(appliedAfterB - appliedBeforeB);
  expect(appliedAfterA - appliedBeforeA).toBe(5);
  expect(appliedAfterB - appliedBeforeB).toBe(5);

  // Документ не «починен»: байты прежние, ни одного удаления чужого пункта.
  expect(sameBytes(clientA.bytes(), bytesBeforeMergeA)).toBe(true);
  expect(sameBytes(clientB.bytes(), bytesBeforeMergeB)).toBe(true);
  expect(itemsOf(s.a)).toHaveLength(2);
  expect(new Set(itemsOf(s.a).map((item) => item.id)).size).toBe(2);

  // `notes.title` не пересчитан отвергнутым апдейтом: писатель зовётся ровно
  // один раз на применённый апдейт и ни разу на отвергнутый. Второго писателя
  // нет — колонка после прогона остаётся `NULL` (писатель в прогоне инертный).
  expect(s.a.titleWrites.length - titleWritesBeforeA).toBe(appliedAfterA - appliedBeforeA);
  expect(s.b.titleWrites.length - titleWritesBeforeB).toBe(appliedAfterB - appliedBeforeB);

  for (const client of [s.a, s.b]) {
    const rows = await client.rows<{ title: string | null }>('SELECT title FROM notes WHERE id = ?', [
      NOTE_ID,
    ]);

    expect(rows[0]?.title ?? null).toBeNull();
  }

  // --- Шаг 6: экран read-only с причиной, строки видны, действий нет
  for (const [client, record] of [
    [s.a, clientA],
    [s.b, clientB],
  ] as const) {
    const view = record.controller.getView();
    const state = record.editor().state;

    expect(view.phase).toBe('ready');
    expect(view.checklistCollisionCode).toBe('CHECKLIST_DUPLICATE_ITEM_ID');
    expect(state.collisionCode).toBe('CHECKLIST_DUPLICATE_ITEM_ID');
    // Read-only не значит «пусто»: строки пунктов остаются видимыми.
    expect(state.kind).toBe('items');
    expect(state.rows).toHaveLength(2);
    expect(state.editable).toBe(false);
    expect(state.canAdd).toBe(false);
    expect(state.canEditText).toBe(false);
    expect(state.canRemove).toBe(false);
    expect(state.canToggle).toBe(false);
    expect(state.canReorder).toBe(false);
    expect(state.rows.every((row) => !row.canMoveUp && !row.canMoveDown)).toBe(true);
    // Причина — из словаря модуля экрана, того же, что рисует полосу
    // `note-view-checklist-collision` (сам `testID` держит страж S5).
    expect(describeChecklistCollision('CHECKLIST_DUPLICATE_ITEM_ID')).toBe(
      CHECKLIST_COLLISION_TEXTS.duplicate,
    );
    expect(
      resolveNoteView({
        restoring: false,
        sessionState: 'AUTHENTICATED',
        phase: view.phase,
        hasDocument: view.hasDocument,
        hasTitle: view.title.trim() !== '',
        connection: view.connection,
        unavailableReason: view.unavailableReason,
        error: view.error,
        documentLimit: view.documentLimit,
        editable: view.editable,
        readOnlyReason: view.readOnlyReason,
        noteType: view.noteType,
        checklistReadOnlyReason: view.checklistReadOnlyReason,
        checklistCollisionCode: view.checklistCollisionCode,
        hasBlocks: view.blocks.length > 0,
      }).checklistCollisionText,
    ).toBe(CHECKLIST_COLLISION_TEXTS.duplicate);

    // Локальная попытка правки при коллизии отклонена **до** двери: ни строки,
    // ни кадра — иначе расхождение только углубилось бы.
    const tailBefore = await client.tailRows(NOTE_ID);
    const framesBefore = client.realtime.sent.length;

    expect(state.canReorder).toBe(false);
    await expect(record.editor().addItem()).resolves.toEqual({
      ok: false,
      code: 'CHECKLIST_DUPLICATE_ITEM_ID',
    });
    expect(await client.tailRows(NOTE_ID)).toEqual(tailBefore);
    expect(client.realtime.sent).toHaveLength(framesBefore);
  }

  // --- Шаг 7: сессия без DV — компакции нет (AD-34)
  await runSession(s.b);

  expect(s.b.compactions).toHaveLength(0);

  // --- Шаг 8: второй клиент уходит, коллизия снимается по пустому сигналу
  await s.disconnect('b');
  await clientA.controller.settle();
  await clientB.controller.settle();

  expect(clientA.controller.getView().checklistPeers).toBe(0);
  expect(clientB.controller.getView().checklistPeers).toBe(0);
  expect(clientA.controller.getView().checklistCollisionCode).toBeNull();
  // Строки остаются, правка снова доступна — это следствие сигнала, а не
  // ручного сброса состояния экрана.
  expect(clientA.editor().state.rows).toHaveLength(2);
  expect(clientA.editor().state.editable).toBe(true);
  expect(clientA.editor().state.canReorder).toBe(true);

  // --- Шаг 9: перестановка снова работает: одна строка, один кадр
  const idsBeforeMove = itemsOf(s.a).map((item) => item.id);
  const tailBeforeMove = await s.a.tailRows(NOTE_ID);
  const framesBeforeMove = s.a.realtime.sent.length;
  const movedAgain = await clientA.editor().moveDown(itemsOf(s.a)[0]?.id ?? '');

  expect(movedAgain).toMatchObject({ ok: true, sent: true });

  const tailAfterMove = await s.a.tailRows(NOTE_ID);
  const framesAfterMove = s.a.realtime.sent.length;

  expect(tailAfterMove.length).toBe(tailBeforeMove.length + 1);
  expect(framesAfterMove - framesBeforeMove).toBe(1);
  // Ожидаемый порядок: пункт, стоявший первым, стал вторым, набор `id` тот же.
  expect(itemsOf(s.a).map((item) => item.id)).toEqual([idsBeforeMove[1], idsBeforeMove[0]]);
  expect(new Set(itemsOf(s.a).map((item) => item.id)).size).toBe(2);

  // Кадр, ушедший в закрытый сокет второго клиента, доставлен не будет —
  // сервер не доставляет кадры в закрытый сокет, и это видно числом.
  const afterLeave = s.deliverData();

  expect(afterLeave.dropped).toBe(1);

  // --- Шаг 10: сессия с DV — компакция по DV, DS-строка без `acked`
  const yjsUpdatesBeforeCompaction = (await s.a.tailRows(NOTE_ID)).length;

  s.a.planExchange({ acknowledge: true });

  await runSession(s.a, { compacts: true });

  expect(s.a.compactions).toHaveLength(1);

  const compaction = s.a.compactions[0];

  expect(compaction?.compacted).toBe(true);
  expect(compaction?.coveredUpdates).toBe(yjsUpdatesBeforeCompaction);

  const tailAfterCompaction = await s.a.tailRows(NOTE_ID);

  expect(tailAfterCompaction).toHaveLength(1);

  const deleteSetRow = tailAfterCompaction[0];

  if (deleteSetRow === undefined) throw new Error('expected the delete-set row');

  // AD-34 + Q1: структуры впитаны, носитель delete set остался единственной
  // строкой хвоста и `acked` ему не ставится — второго критерия нет.
  expect(carriesOnlyDeleteSet(deleteSetRow.update)).toBe(true);
  expect(deleteSetRow.acked).toBe(0);
  expect(await s.a.countRows('yjs_snapshot')).toBe(1);

  // --- Итог по AC2: один путь, ни одной переставленной ступени, схема v7
  for (const client of [s.a, s.b]) {
    expect(await client.countRows('outbox')).toBe(0);

    const calls = client.recorder.calls;

    // Ни одного push-запроса за весь прогон: документные правки команд не
    // создают, а `SyncCommand` про пункты не знает ничего.
    expect(calls.filter((call) => call.url.endsWith('/sync/push'))).toHaveLength(0);
    expect(await client.rows<{ total: number }>('SELECT COUNT(*) AS total FROM outbox')).toEqual([
      { total: 0 },
    ]);
    // Ни одной строки `outbox`, в том числе конфликтной: документный путь
    // очередь не трогает.
    expect(await client.outboxRows()).toHaveLength(0);
  }

  const rowsA = await rowsByTable(s.a);
  const rowsB = await rowsByTable(s.b);

  expect(rowsA['notes']).toBe(1);
  expect(rowsA['yjs_snapshot']).toBe(1);
  expect(rowsA['yjs_updates']).toBe(1);
  expect(rowsA['sync_state']).toBe(1);
  expect(rowsA['outbox']).toBe(0);
  expect(rowsA['access_revocations']).toBe(0);
  expect(rowsA['schedules']).toBe(0);
  expect(rowsA['occurrences']).toBe(0);
  expect(rowsB['notes']).toBe(1);
  expect(rowsB['yjs_snapshot']).toBe(1);
  expect(rowsB['yjs_updates']).toBe(11);
  expect(rowsB['outbox']).toBe(0);

  expect(await s.a.schemaVersion()).toBe(LATEST_SCHEMA_VERSION);
  expect(await s.b.schemaVersion()).toBe(LATEST_SCHEMA_VERSION);
  expect(LATEST_SCHEMA_VERSION).toBe(8);
  expect(SESSION_SCOPED_TABLES).toEqual([
    'notes',
    'yjs_snapshot',
    'yjs_updates',
    'sync_state',
    'outbox',
    'access_revocations',
    'schedules',
    'occurrences',
    'workspaces',
  ]);
  expect(Object.keys(rowsA).sort()).toEqual([...SESSION_SCOPED_TABLES].sort());

  // Awareness — не шаг конвейера: список шагов объявлен целиком и его не
  // касается ни один кадр присутствия.
  expect(SYNC_SESSION_PHASES).toEqual([
    'pull-initial-snapshot',
    'push',
    'pull',
    'tickets',
    'yjs-exchange',
    'compaction',
  ]);

  // Запросы: pull-страницы и один `GET` контента на клиента; push — ноль.
  const calls = [...s.a.recorder.calls, ...s.b.recorder.calls];
  const requestCodes = tally(calls.map((call) => String(call.status)));

  expect(requestCodes['200']).toBe(calls.length);
  expect(calls.filter((call) => call.url.endsWith('/sync/push'))).toHaveLength(0);
  expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  expect(totals.pushBatches).toBe(0);
  expect(totals.sessions).toBe(4);
  expect(totals.pullCalls).toBe(6);
  expect(totals.tickets).toBe(2);
  expect(totals.compactions).toBe(1);
  expect(pullTransactions).toBe(totals.pullPages);
  expect(totals.pullPages).toBe(6);
  expect(s.a.recorder.remaining).toBe(0);
  expect(s.b.recorder.remaining).toBe(0);

  return {
    dataFrames: s.a.realtime.sent.length + s.b.realtime.sent.length,
    dataDelivered: delivery.stats.delivered,
    duplicates: delivery.stats.duplicates,
    delays: delivery.stats.delays,
    awarenessFrames: s.presenceStats.sent,
    awarenessApplied: s.presenceStats.applied,
    awarenessDropped: s.presenceStats.dropped,
    awarenessPublished: s.a.realtime.published + s.b.realtime.published,
    peersMeeting: Math.max(peersAtMeeting, peersAtMeetingB),
    peersAfterLeave: clientA.controller.getView().checklistPeers,
    reorderBlocked: blockedRefusals,
    offlineReorders: offlineMoves.length,
    refusals: s.a.receives.filter((entry) => entry.rejected).length +
      s.b.receives.filter((entry) => entry.rejected).length,
    refusalCode: 'CHECKLIST_DUPLICATE_ITEM_ID',
    reorderRowsAfterLeave: tailAfterMove.length - tailBeforeMove.length,
    reorderFramesAfterLeave: framesAfterMove - framesBeforeMove,
    items: itemsOf(s.a).length,
    documentBytesA: clientA.bytes().length,
    documentBytesB: clientB.bytes().length,
    yjsUpdatesA: tailAfterCompaction.length,
    yjsUpdatesB: tailsAfterMergeB.length,
    yjsUpdatesBeforeCompaction,
    sessions: totals.sessions,
    pullPages: totals.pullPages,
    pullCalls: totals.pullCalls,
    pushBatches: totals.pushBatches,
    tickets: totals.tickets,
    compactions: totals.compactions,
    compacted: s.a.compactions.filter((result) => result.compacted).length,
    coveredUpdates: compaction?.coveredUpdates ?? 0,
    dsRows: tailAfterCompaction.length,
    dsAcked: deleteSetRow.acked,
    requests: tally(calls.map((call) => call.method)),
    endpoints: tally(
      calls.map((call) => {
        const url = new URL(call.url);
        const path = url.pathname;

        if (path.endsWith('/sync/pull')) return 'pull';
        if (path.endsWith('/sync/push')) return 'push';
        if (path.endsWith('/content')) return 'content';
        if (path.endsWith('/realtime/ticket')) return 'ticket';

        return 'other';
      }),
    ),
    rowsA,
    rowsB,
    schemaVersion: await s.a.schemaVersion(),
    durationMs: performance.now() - startedAt,
  };
}

/** Медиана пяти чисел: чётное число здесь невозможно (`REPEATS = 5`). */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);

  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** Геометрия прогона: всё, кроме того, что измеряет время и байтовые размеры. */
function geometry(entry: ScenarioNumbers): Omit<ScenarioNumbers, 'durationMs' | 'documentBytesA' | 'documentBytesB'> {
  const { durationMs, documentBytesA, documentBytesB, ...rest } = entry;

  void durationMs;
  void documentBytesA;
  void documentBytesB;

  return rest;
}

describe('E10-S6 — два клиента, один документ: сигнал, политика и отказ одним прогоном', () => {
  it('проходит «встреча → правка с дублем и задержкой → недоступная перестановка → офлайн-перестановка обоих → отказ у обеих сторон → read-only → уход клиента → перестановка снова работает»', async () => {
    const numbers: ScenarioNumbers[] = [];

    for (let repeat = 0; repeat < REPEATS; repeat += 1) {
      numbers.push(await runScenarioOnce());
      // Базы повтора закрываются сразу: пять прогонов не держат пять соединений.
      await scenario?.close();
      scenario = undefined;
    }

    const first = numbers[0]!;
    const medianMs = median(numbers.map((entry) => entry.durationMs));

    // Геометрия прогона совпала во всех повторах: гуляют только время и размеры
    // байтов (случайные `clientID` двух документов — свойство формата).
    for (const entry of numbers.slice(1)) {
      expect(geometry(entry)).toEqual(geometry(first));
    }

    const line = {
      dataFrames: first.dataFrames,
      dataDelivered: first.dataDelivered,
      duplicates: first.duplicates,
      delays: first.delays,
      awareness: {
        frames: first.awarenessFrames,
        applied: first.awarenessApplied,
        dropped: first.awarenessDropped,
        published: first.awarenessPublished,
      },
      peers: { meeting: first.peersMeeting, afterLeave: first.peersAfterLeave },
      refusals: { codes: [first.refusalCode], count: first.refusals },
      reorder: {
        blocked: first.reorderBlocked,
        offline: first.offlineReorders,
        rowsAfterLeave: first.reorderRowsAfterLeave,
        framesAfterLeave: first.reorderFramesAfterLeave,
      },
      items: first.items,
      documentBytes: { clientA: first.documentBytesA, clientB: first.documentBytesB },
      yjsUpdates: { clientA: first.yjsUpdatesA, clientB: first.yjsUpdatesB, beforeCompaction: first.yjsUpdatesBeforeCompaction },
      sessions: first.sessions,
      pull: { calls: first.pullCalls, pages: first.pullPages },
      pushBatches: first.pushBatches,
      tickets: first.tickets,
      compactions: { called: first.compactions, compacted: first.compacted, covered: first.coveredUpdates },
      deleteSetRows: { rows: first.dsRows, acked: first.dsAcked },
      requests: first.requests,
      endpoints: first.endpoints,
      rows: { clientA: first.rowsA, clientB: first.rowsB },
      schemaVersion: first.schemaVersion,
      medianRunMs: Number(medianMs.toFixed(2)),
    };
    const text = JSON.stringify(line);

    // Числа-контракты прогона. Кадров данных семнадцать: четыре правки, шесть
    // переотправок на возврате связи у каждой стороны и одна перестановка после
    // ухода клиента; доставок шесть (два дубля), задержек две. Awareness-кадров
    // девять: четыре публикации присутствия, два серверных переслаха уже
    // подключённым и три removal-update (по одному на каждое закрытие сокета).
    expect(first.dataFrames).toBe(17);
    expect(first.dataDelivered).toBe(6);
    expect(first.duplicates).toBe(2);
    expect(first.delays).toBe(2);
    expect(first.awarenessFrames).toBe(9);
    expect(first.awarenessApplied).toBe(6);
    expect(first.awarenessPublished).toBe(4);
    expect(first.refusals).toBe(2);
    expect(first.reorderBlocked).toBe(2);
    expect(first.offlineReorders).toBe(2);
    expect(first.reorderRowsAfterLeave).toBe(1);
    expect(first.reorderFramesAfterLeave).toBe(1);
    expect(first.items).toBe(2);
    expect(first.yjsUpdatesA).toBe(1);
    expect(first.yjsUpdatesB).toBe(11);
    expect(first.yjsUpdatesBeforeCompaction).toBe(12);
    expect(first.sessions).toBe(4);
    expect(first.pullPages).toBe(6);
    expect(first.pushBatches).toBe(0);
    expect(first.tickets).toBe(2);
    expect(first.compactions).toBe(1);
    expect(first.compacted).toBe(1);
    expect(first.coveredUpdates).toBe(12);
    expect(first.dsRows).toBe(1);
    expect(first.dsAcked).toBe(0);
    expect(first.requests).toEqual({ GET: 8 });
    expect(first.endpoints).toEqual({ content: 2, pull: 6 });
    expect(first.rowsA['yjs_updates']).toBe(1);
    expect(first.rowsB['yjs_updates']).toBe(11);
    expect(first.rowsA['outbox']).toBe(0);
    expect(first.rowsB['outbox']).toBe(0);
    expect(first.schemaVersion).toBe(8);

    // Строка замера не содержит контента (AD-39): проверяется по форме, а не на
    // глаз — ни текста пункта, ни состояния awareness, ни base64.
    expect(text).not.toContain('alpha');
    expect(text).not.toContain('beta');
    expect(text).not.toContain('"state"');
    expect(text).not.toContain('clock');
    expect(text).not.toContain('checklistState');
    expect(text).not.toMatch(/[A-Za-z0-9+/]{40,}/);
    expect(Object.keys(line).sort()).toEqual([
      'awareness',
      'compactions',
      'dataDelivered',
      'dataFrames',
      'delays',
      'deleteSetRows',
      'documentBytes',
      'duplicates',
      'endpoints',
      'items',
      'medianRunMs',
      'peers',
      'pull',
      'pushBatches',
      'refusals',
      'reorder',
      'requests',
      'rows',
      'schemaVersion',
      'sessions',
      'tickets',
      'yjsUpdates',
    ]);

    process.stdout.write(`\n[E10] ${text}\n`);
  }, 180_000);
});
