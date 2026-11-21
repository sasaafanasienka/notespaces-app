/**
 * Сквозной сценарий эпика E9 (E9-S6, AC1–AC2; AD-30, AD-34, AD-39, AD-44, AD-49,
 * AD-50).
 *
 * Что доказывается одним прогоном, а не набором юнит-тестов:
 * 1. **`CHECKLIST`-заметка проживает полный путь.** Приходит в проект pull'ом и
 *    каноническим документом контракта (`GET /notes/{id}/content`); три пункта
 *    добавляются, один отмечается, порядок меняется перестановкой, один пункт
 *    удаляется носителем delete set; компакция по DV впитывает структуры в
 *    `yjs_snapshot`, и после перезапуска документ собирается `snapshot + tail` и
 *    читается теми же пунктами.
 * 2. **Офлайн не теряет, `connected` доставляет.** Правка без сокета остаётся
 *    `yjs_updates` с `acked = 0` (`send === false`), затем на переходе в
 *    `connected` переотправляется теми же байтами в порядке `seq`; `acked` при
 *    этом не ставится (AD-5, AD-34).
 * 3. **Входящий апдейт сводится, ничего не разжаловывая.** Чужой пункт приходит
 *    кадром `SYNC` на шаге `yjs-exchange` сессии: локальные пункты на месте,
 *    `acked` не снят, `PARKED`/`RESOLVED` не появились.
 * 4. **Recurring берёт `checked` из overlay (AD-49).** Переключение идёт
 *    `toggleOccurrenceItem` с полной картой `checklistState`; документ не
 *    меняется, новых строк `yjs_updates` нет, а `checked` документа этой заметки
 *    не читается в overlay-режиме.
 * 5. **Ни второго пути, ни переставленной ступени (AC2).** Ни одной строки
 *    `outbox` от документных действий, ни одного push-запроса; порядок AD-30
 *    совпадает трассой, ровно один push и один pull за шаг, страница и курсор —
 *    одной транзакцией; DS-строка остаётся `acked = 0`; схема v7 и те же восемь
 *    таблиц.
 *
 * Числа печатаются одной строкой `[E9] {…}` (AD-39): только счётчики, коды,
 * количества и время. Ни текста пунктов, ни `checklistState`, ни payload, ни
 * base64 в выводе нет.
 *
 * Пять повторов — не «на всякий случай»: геометрия прогона обязана совпасть, а
 * время (и на единицы байт — размеры, потому что `clientID` документа не 1 и
 * случаен) — единственное, что гуляет.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { SYNC_SESSION_PHASES } from '@/shared/lib/sync';
import { SESSION_SCOPED_TABLES } from '@/shared/lib/session/wipe';
import {
  readChecklistItemsWithChecked,
  resetFenceForTests,
  setTitleWriter,
  type TitleWriter,
} from '@/shared/lib/content';
import { carriesOnlyDeleteSet } from '@/shared/lib/content/compaction/durableStateVector';
import { ULID_PATTERN } from '@/shared/lib/core/ulid';
import { LATEST_SCHEMA_VERSION } from '@/shared/lib/storage/migrations';

import { checklistCheckAction } from '@/features/edit-checklist/model/checklistActionState';
import { toggleChecklistItemAction } from '@/features/toggle-checklist-item/model/toggleChecklistItemState';
import { resolveChecklistAuthority } from '@/entities/occurrence/model/occurrenceChecklist';

import {
  CHECKED_ITEM_INDEX,
  CHECKLIST_NOTE_ID,
  FOREIGN_ITEM_TEXT,
  ITEM_TEXTS,
  RECURRING_ITEM_IDS,
  RECURRING_NOTE_ID,
  RECURRING_OCCURRENCE_ID,
  REMOVED_ITEM_INDEX,
  contentBody,
  contentStep,
  emptyChecklistFixture,
  epic9ItemId,
  foreignItemFrame,
  initialSnapshotChanges,
  openEpic9Scenario,
  pageOf,
  recurringChecklistDocument,
  recurringScheduleChanges,
  workspaceChange,
  type Epic9Scenario,
} from './support';

/** Сколько раз сценарий повторяется для медианы времени (как § `[E6]`/`[E8]`). */
const REPEATS = 5;

/** Чужой пункт: ULID, чтобы документ после слияния проходил схему v1. */
const FOREIGN_ITEM_ID = epic9ItemId(9);

/** Заглушка писателя заголовка: дебаунс — предмет S4, не сквозного прогона. */
function inertTitleWriter(): TitleWriter {
  return {
    schedule: () => undefined,
    flush: async () => undefined,
    dispose: () => undefined,
  };
}

beforeEach(() => {
  resetFenceForTests();
  setTitleWriter(inertTitleWriter());
});

afterEach(async () => {
  await scenario?.close();
  scenario = undefined;
  resetFenceForTests();
  setTitleWriter(null);
});

let scenario: Epic9Scenario | undefined;

/** Числа прогона: только счётчики, коды и время (AD-39). */
interface ScenarioNumbers {
  readonly itemsAdded: number;
  readonly itemsRemoved: number;
  readonly itemsInDocument: number;
  readonly foreignItems: number;
  readonly yjsUpdates: number;
  readonly deleteSetRows: number;
  readonly pendingAfterOffline: number;
  readonly resends: number;
  readonly resendBytes: number;
  readonly documentBytes: number;
  readonly sessions: number;
  readonly snapshotPages: number;
  readonly pushBatches: number;
  readonly pullPages: number;
  readonly tickets: number;
  readonly compactions: number;
  readonly compacted: number;
  readonly occurrences: number;
  readonly schedules: number;
  readonly contentReads: number;
  readonly pushRequests: number;
  readonly requests: Readonly<Record<string, number>>;
  readonly rows: Readonly<Record<string, number>>;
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

/** Один прогон сценария: все шаги AC1 и утверждение на каждом шаге. */
async function runScenarioOnce(): Promise<ScenarioNumbers> {
  const startedAt = performance.now();
  const s = await openEpic9Scenario();

  scenario = s;

  const calls = s.recorder.calls;

  /** Сколько сессий AD-30 прошло: счётчик, а не догадка. */
  const totals = {
    sessions: 0,
    snapshotPages: 0,
    pushBatches: 0,
    pullPages: 0,
    tickets: 0,
    compactions: 0,
  };

  let pullTransactions = 0;

  /**
   * Прогон «заметки приходят в проект»: открытой заметки ещё нет.
   *
   * `phases` этого прогона — те же и в том же порядке: конвейер объявлен целиком
   * (`pull-initial-snapshot` → `push` → `pull` → `tickets` → `yjs-exchange` →
   * `compaction`). Портов тикетов и обмена он не зовёт, потому что
   * `readOpenNoteIds()` пуст: открывать и обменивать нечего. Поэтому трасса
   * короче, а не переставлена; полная трасса проверяется следующими сессиями —
   * уже с открытой заметкой.
   */
  async function runArrival(): Promise<void> {
    const traceBefore = s.trace.length;
    const transactionsBefore = s.pullTransactions();
    const result = await s.run();

    totals.sessions += 1;
    totals.snapshotPages += result.snapshotPages;
    totals.pushBatches += result.pushBatches;
    totals.pullPages += result.pullPages;
    totals.tickets += result.tickets;
    totals.compactions += result.compactions;

    expect(result.outcome).toBe('completed');
    expect(result.phases).toEqual([...SYNC_SESSION_PHASES]);
    expect(s.trace.slice(traceBefore)).toEqual(['pull', 'push', 'pull']);
    expect(result.pushedCommands).toBe(0);
    expect(result.tickets).toBe(0);
    expect(s.pullTransactions() - transactionsBefore).toBe(result.pullPages);

    pullTransactions += s.pullTransactions() - transactionsBefore;
  }

  /**
   * Один прогон сессии с открытой заметкой: полный конвейер AD-30 и проверка
   * формы результата.
   *
   * `initial` — прогон без курсора: только он несёт шаг
   * `pull-initial-snapshot` (AD-30). Порядок проверяется трассой портов, а не
   * числом: `pull` (snapshot — только без курсора) → `push` → `pull` до
   * `hasMore:false` → `tickets` → `yjs-exchange` → `compaction`.
   *
   * `compacts` — сервер в этом прогоне подтвердил состояние (DV) и компакция
   * действительно запускалась. Без подтверждения шаг `compaction` объявлен в
   * `phases`, но порт не зовётся: компакция — только по DV (AD-34).
   */
  async function runPhase(options: { readonly initial?: boolean; readonly compacts?: boolean } = {}): Promise<void> {
    const initial = options.initial ?? false;
    const compacts = options.compacts ?? true;
    const traceBefore = s.trace.length;
    const transactionsBefore = s.pullTransactions();
    const result = await s.run();
    const expected = initial ? [...SYNC_SESSION_PHASES] : SYNC_SESSION_PHASES.slice(1);

    totals.sessions += 1;
    totals.snapshotPages += result.snapshotPages;
    totals.pushBatches += result.pushBatches;
    totals.pullPages += result.pullPages;
    totals.tickets += result.tickets;
    totals.compactions += result.compactions;

    expect(result.outcome).toBe('completed');
    expect(result.phases).toEqual(expected);

    const trace = s.trace.slice(traceBefore);
    const expectedTrace = initial
      ? ['pull', 'push', 'pull', 'tickets', 'yjs-exchange', 'compaction']
      : ['push', 'pull', 'tickets', 'yjs-exchange', 'compaction'].filter(
          (entry) => entry !== 'compaction' || compacts,
        );

    expect(trace).toEqual(expectedTrace);
    expect(trace.filter((entry) => entry === 'push')).toHaveLength(1);
    expect(trace.filter((entry) => entry === 'pull')).toHaveLength(initial ? 2 : 1);
    expect(result.pushedCommands).toBe(0);

    // Страница и курсор — одной эксклюзивной транзакцией: транзакций ровно
    // столько же, сколько страниц применил pull.
    pullTransactions += s.pullTransactions() - transactionsBefore;
    expect(s.pullTransactions() - transactionsBefore).toBe(result.pullPages);
  }

  // --- Шаг 0: заметки приходят в проект pull'ом, документ — сервером
  s.script(
    pageOf({
      cursor: 'cursor-e9-1',
      snapshot: true,
      changes: [
        workspaceChange(),
        ...initialSnapshotChanges(),
        ...recurringScheduleChanges(),
      ],
    }),
    pageOf({ cursor: 'cursor-e9-2', changes: [] }),
  );
  s.script(
    contentStep(
      contentBody({
        noteId: CHECKLIST_NOTE_ID,
        update: emptyChecklistFixture().update,
        stateVector: emptyChecklistFixture().stateVector,
      }),
    ),
  );

  await runArrival();

  expect(await s.countNotes()).toBe(2);
  expect(await s.countRows('schedules')).toBe(1);
  expect(await s.countRows('occurrences')).toBe(1);
  expect(await s.countRows('outbox')).toBe(0);

  const note = await s.openNote(CHECKLIST_NOTE_ID);
  const view = note.controller.getView();

  expect(view.phase).toBe('ready');
  expect(view.connection).toBe('offline');
  expect(note.opens).toHaveLength(1);
  expect(note.opens[0]?.snapshotStateBytes).toBeGreaterThan(0);
  expect(note.opens[0]?.tailCount).toBe(0);
  expect(await s.tailRows(CHECKLIST_NOTE_ID)).toHaveLength(0);
  expect(note.realtime.sends).toHaveLength(0);
  expect(note.editor().state.kind).toBe('items');
  expect(note.editor().state.empty).toBe(true);
  expect(note.editor().state.counts.items).toBe(0);

  // Заголовок чек-листа — производная (S4): пустой список даёт пустую строку, а
  // корень `title` документом не материализуется.
  expect(view.title).toBe('');

  // --- Шаг 1: добавить три пункта (путь экрана: `addItem` + подтверждение текста)
  const addedIds: string[] = [];
  let itemsAdded = 0;

  for (const text of ITEM_TEXTS.slice(0, 3)) {
    const added = await note.editor().addItem();

    expect(added).toMatchObject({ ok: true, itemCount: itemsAdded + 1, sent: true });
    itemsAdded += 1;

    const rows = note.editor().state.rows;
    const created = rows[rows.length - 1];

    if (created === undefined) throw new Error('expected the added row');

    addedIds.push(created.id);

    const written = await note.editor().setItemText(created.id, text);

    expect(written).toMatchObject({ ok: true, itemCount: itemsAdded });
  }

  const doc = note.doc();

  if (doc === null) throw new Error('expected the checklist document');

  const items = doc.getArray<Y.Map<unknown>>('items');

  expect(items.length).toBe(3);

  // Форма элемента — ровно контракт: `id` ULID, `text` — `Y.Text`, `checked` —
  // boolean, ключей ровно три и в контрактном порядке (AD-4, AD-44).
  for (const [index, item] of items.toArray().entries()) {
    expect([...item.keys()]).toEqual(['id', 'text', 'checked']);
    expect(typeof item.get('id')).toBe('string');
    expect(ULID_PATTERN.test(item.get('id') as string)).toBe(true);
    expect(item.get('text')).toBeInstanceOf(Y.Text);
    expect(item.get('checked')).toBe(false);
    expect((item.get('text') as Y.Text).toString()).toBe(ITEM_TEXTS[index]);
  }

  expect(note.editor().state.rows.map((row) => row.text)).toEqual([
    ITEM_TEXTS[0],
    ITEM_TEXTS[1],
    ITEM_TEXTS[2],
  ]);
  expect(note.editor().state.canToggle).toBe(true);

  // --- Шаг 2: отметить один пункт — `checked` в документе, не в outbox
  const checkedId = addedIds[CHECKED_ITEM_INDEX] ?? '';
  const checkedBefore = await s.tailRows(CHECKLIST_NOTE_ID);
  const marked = await note.editor().setItemChecked(checkedId, true);

  expect(marked).toMatchObject({ ok: true, sent: true, itemCount: 3 });

  const afterCheck = readChecklistItemsWithChecked(doc);

  expect(afterCheck.map((item) => item.id)).toEqual(addedIds);
  expect(afterCheck.map((item) => item.checked)).toEqual([false, true, false]);
  expect(afterCheck.map((item) => item.text)).toEqual([ITEM_TEXTS[0], ITEM_TEXTS[1], ITEM_TEXTS[2]]);

  // Ни одной строки outbox и ни одной команды occurrence: отметка без расписания
  // живёт в документе (AD-49), а не в `PATCH_OCCURRENCE`.
  expect(await s.countRows('outbox')).toBe(0);
  expect(await s.tailRows(CHECKLIST_NOTE_ID)).toHaveLength(checkedBefore.length + 1);

  // --- Шаг 3: переставить пункт — порядок меняется, набор `id` тот же
  const beforeMove = note.editor().state.rows.map((row) => ({
    id: row.id,
    text: row.text,
    checked: row.checked,
  }));
  const moved = await note.editor().moveUp(checkedId);

  expect(moved).toMatchObject({ ok: true, itemCount: 3 });

  const afterMove = note.editor().state.rows.map((row) => ({
    id: row.id,
    text: row.text,
    checked: row.checked,
  }));

  expect(afterMove.map((row) => row.id)).toEqual([checkedId, addedIds[0], addedIds[2]]);
  expect(afterMove.map((row) => row.text)).toEqual([ITEM_TEXTS[1], ITEM_TEXTS[0], ITEM_TEXTS[2]]);
  expect(new Set(afterMove.map((row) => row.id))).toEqual(new Set(beforeMove.map((row) => row.id)));

  // Тексты и `checked` каждого пункта сохранены перестановкой (AD-4).
  for (const row of beforeMove) {
    const same = afterMove.find((entry) => entry.id === row.id);

    expect(same).toEqual(row);
  }

  // --- Шаг 4: удалить один пункт — осталось два, DS-строка `acked = 0`
  const removedId = addedIds[REMOVED_ITEM_INDEX] ?? '';
  const removed = await note.editor().removeItem(removedId);

  expect(removed).toMatchObject({ ok: true, itemCount: 2 });

  const beforeDelete = await s.tailRows(CHECKLIST_NOTE_ID);
  const deleteSetRow = beforeDelete[beforeDelete.length - 1];

  if (deleteSetRow === undefined) throw new Error('expected the delete-set row');

  expect(carriesOnlyDeleteSet(deleteSetRow.update)).toBe(true);
  expect(deleteSetRow.acked).toBe(0);

  const afterDelete = note.editor().state.rows;

  expect(afterDelete).toHaveLength(2);
  expect(afterDelete.map((row) => row.id)).not.toContain(removedId);
  expect(await s.countRows('outbox')).toBe(0);

  const survivingItems: readonly ItemView[] = afterDelete.map((row) => ({
    id: row.id,
    text: row.text,
    checked: row.checked,
  }));

  // --- Шаг 5: компакция по DV, затем перезапуск — `snapshot + tail`
  s.script(pageOf({ cursor: 'cursor-e9-3', changes: [] }));
  s.planExchange({ acknowledge: true });

  const tailBeforeCompaction = await s.tailRows(CHECKLIST_NOTE_ID);

  await runPhase();

  expect(s.compactions).toHaveLength(1);

  const compaction = s.compactions[0];

  expect(compaction?.compacted).toBe(true);
  // Критерий AD-34 + Q1: структуры впитаны, DS-строка осталась носителем.
  expect(compaction?.coveredUpdates).toBe(tailBeforeCompaction.length - 1);
  expect(compaction?.deleteSetRowSeq).toBe(deleteSetRow.seq);

  const afterCompaction = await s.tailRows(CHECKLIST_NOTE_ID);

  expect(afterCompaction).toHaveLength(1);
  expect(afterCompaction[0]?.seq).toBe(deleteSetRow.seq);
  expect(afterCompaction[0]?.acked).toBe(0);
  expect(await s.countRows('yjs_snapshot')).toBe(1);

  // «Перезапуск»: сессия закрывается (документ уничтожается), открывается новая.
  s.closeNote(CHECKLIST_NOTE_ID);

  const restarted = await s.openNote(CHECKLIST_NOTE_ID);

  expect(restarted.controller.getView().phase).toBe('ready');
  // Документ собран из двух источников: снапшот компакции + хвост (DS-строка).
  expect(restarted.opens[0]?.snapshotStateBytes).toBeGreaterThan(0);
  expect(restarted.opens[0]?.tailCount).toBe(1);

  const restartedItems: readonly ItemView[] = restarted.editor().state.rows.map((row) => ({
    id: row.id,
    text: row.text,
    checked: row.checked,
  }));

  expect(restartedItems).toEqual(survivingItems);

  // Повторного `GET /notes/{id}/content` нет: контент уже локальный.
  expect(
    calls.filter((call) => call.url.endsWith(`/notes/${CHECKLIST_NOTE_ID}/content`)),
  ).toHaveLength(1);

  // --- Шаг 6: офлайн-правка — durable, но ещё не передана
  restarted.realtime.setSendResult(() => false);

  const offlineAdd = await restarted.editor().addItem();
  const offlineRow = restarted.editor().state.rows.at(-1);

  if (offlineRow === undefined) throw new Error('expected the offline row');

  const offlineText = await restarted.editor().setItemText(offlineRow.id, ITEM_TEXTS[3]);

  expect(offlineAdd).toMatchObject({ ok: true, sent: false });
  expect(offlineText).toMatchObject({ ok: true, sent: false });
  expect(restarted.controller.getView().pendingSend).toBe(true);
  expect(restarted.editor().state.pendingSend).toBe(true);

  const pendingRows = await s.tailRows(CHECKLIST_NOTE_ID);

  expect(pendingRows).toHaveLength(3);
  expect(pendingRows.every((row) => row.acked === 0)).toBe(true);
  expect(restartedItems.map((row) => row.id)).not.toContain(offlineRow.id);
  expect(restarted.editor().state.rows).toHaveLength(3);
  // Текст правки на месте: офлайн ничего не теряет (AD-5).
  expect(restarted.editor().state.rows.at(-1)?.text).toBe(ITEM_TEXTS[3]);

  // --- Шаг 7: `connected` → переотправка теми же байтами в порядке `seq`
  const sendsBefore = restarted.realtime.sends.length;

  restarted.realtime.setSendResult(() => true);
  restarted.realtime.emitStatus('connected');
  await restarted.controller.settle();

  const resent = restarted.realtime.sends.slice(sendsBefore);
  const pendingAfter = await s.tailRows(CHECKLIST_NOTE_ID);

  // Переотправляется **весь** неподтверждённый хвост: `acked = 0` — это «не
  // подтверждено», а не «не отправлено» (AD-5), поэтому DS-строка тоже едет.
  expect(resent).toHaveLength(pendingRows.length);
  expect(resent.map((frame) => frame.noteId)).toEqual(
    pendingRows.map(() => CHECKLIST_NOTE_ID),
  );

  for (const [index, frame] of resent.entries()) {
    const row = pendingRows[index];

    if (row === undefined) throw new Error('expected the pending row');

    expect(sameBytes(frame.update, row.update)).toBe(true);
  }

  // `acked` не изменился и новых строк не появилось: отправка — не подтверждение.
  expect(pendingAfter).toEqual(pendingRows);
  expect(restarted.controller.getView().pendingSend).toBe(false);

  // --- Шаг 8: сессия сводит входящий апдейт (чужой пункт)
  const liveDoc = restarted.doc();

  if (liveDoc === null) throw new Error('expected the checklist document');

  const frame = foreignItemFrame(liveDoc, FOREIGN_ITEM_ID);

  s.planExchange({ frame });
  s.script(pageOf({ cursor: 'cursor-e9-4', changes: [] }));

  await runPhase({ compacts: false });

  const merged = restarted.editor().state.rows;

  expect(merged).toHaveLength(4);
  expect(merged.map((row) => row.id)).toEqual([
    ...survivingItems.map((row) => row.id),
    offlineRow.id,
    FOREIGN_ITEM_ID,
  ]);
  // Удалённый `id` не вернулся ни одной из следующих правок (AD-4).
  expect(merged.map((row) => row.id)).not.toContain(removedId);
  // Локальные пункты не потеряны и не переписаны входящим апдейтом.
  for (const local of survivingItems) {
    expect(merged.find((row) => row.id === local.id)).toMatchObject({
      text: local.text,
      checked: local.checked,
    });
  }
  expect(merged.at(-1)?.text).toBe(FOREIGN_ITEM_TEXT);

  const afterMergeRows = await s.tailRows(CHECKLIST_NOTE_ID);

  // Входящий апдейт персистится строкой, но никого не разжаловывает.
  expect(afterMergeRows).toHaveLength(pendingRows.length + 1);
  expect(afterMergeRows.every((row) => row.acked === 0)).toBe(true);
  expect(await s.countRows('outbox')).toBe(0);
  expect(
    await s.rows<{ total: number }>(
      "SELECT COUNT(*) AS total FROM outbox WHERE state IN ('PARKED', 'RESOLVED')",
    ),
  ).toEqual([{ total: 0 }]);
  // Второй компакции не было: DV в этом прогоне не приходил (AD-34).
  expect(s.compactions).toHaveLength(1);

  // --- Шаг 9: recurring-заметка — `checked` из overlay, документ не пишется
  const recurringDoc = recurringChecklistDocument();

  s.script(
    contentStep(
      contentBody({
        noteId: RECURRING_NOTE_ID,
        update: Y.encodeStateAsUpdate(recurringDoc),
        stateVector: Y.encodeStateVector(recurringDoc),
      }),
      '"e9-content-2"',
    ),
  );

  const recurring = await s.openNote(RECURRING_NOTE_ID);
  const recurringView = recurring.controller.getView();

  expect(recurringView.phase).toBe('ready');

  // Режим авторитета решает одна чистая функция (AD-20, AD-49).
  expect(resolveChecklistAuthority('CHECKLIST', 'RECURRING')).toBe('overlay');
  expect(
    checklistCheckAction({ scheduleKind: 'RECURRING', authority: 'overlay' }).mode,
  ).toBe('overlay');
  expect(
    checklistCheckAction({ scheduleKind: 'RECURRING', authority: 'overlay' }).canCheck,
  ).toBe(false);

  const documentMode = recurring.editor('document').state;
  const overlayMode = recurring.editor('overlay').state;

  // В документе первый пункт отмечен, но в overlay-режиме это значение не читается.
  expect(documentMode.rows[0]?.checked).toBe(true);
  expect(overlayMode.rows.every((row) => !row.checked)).toBe(true);
  expect(overlayMode.canToggle).toBe(false);
  expect(overlayMode.checkMode).toBe('overlay');

  const recurringBytesBefore = recurring.bytes();
  const recurringTailBefore = await s.tailRows(RECURRING_NOTE_ID);
  const itemIds = overlayMode.rows.map((row) => row.id);
  const toggleItemId = RECURRING_ITEM_IDS[1];

  const command = await toggleChecklistItemAction(
    RECURRING_OCCURRENCE_ID,
    toggleItemId,
    true,
    itemIds,
    { openDatabase: async () => ({ driver: s.db.driver }) },
  );

  expect(command.commandId).not.toBeNull();
  // Документ байт-в-байт прежний и новых строк `yjs_updates` нет: recurring-путь
  // не касается Yjs (AD-49).
  expect(sameBytes(recurring.bytes(), recurringBytesBefore)).toBe(true);
  expect(await s.tailRows(RECURRING_NOTE_ID)).toEqual(recurringTailBefore);

  const outbox = await s.outboxRows();

  expect(outbox).toHaveLength(1);
  expect(outbox[0]?.type).toBe('PATCH_OCCURRENCE');
  expect(outbox[0]?.state).toBe('PENDING');
  expect(outbox[0]?.entity_id).toBe(RECURRING_OCCURRENCE_ID);

  // Полная карта overlay: прежняя отметка сервера сохранена, новая добавлена.
  const payload = JSON.parse(outbox[0]?.payload_json ?? '{}') as {
    changes?: { checklistState?: Record<string, boolean> };
  };

  expect(payload.changes?.checklistState).toEqual({
    [RECURRING_ITEM_IDS[0]]: true,
    [toggleItemId]: true,
  });

  // --- Итог по AC2: один путь, ни одной переставленной ступени, схема v7
  const finalTail = await s.tailRows(CHECKLIST_NOTE_ID);
  const deleteSetRows = finalTail.filter((row) => carriesOnlyDeleteSet(row.update));

  expect(deleteSetRows).toHaveLength(1);
  expect(deleteSetRows[0]?.acked).toBe(0);

  const tables = await s.snapshot();
  const rowsByTable = Object.fromEntries(tables.map((table) => [table.table, table.count]));

  expect(rowsByTable['outbox']).toBe(1);
  expect(rowsByTable['access_revocations']).toBe(0);
  expect(rowsByTable['notes']).toBe(2);
  expect(rowsByTable['schedules']).toBe(1);
  expect(rowsByTable['occurrences']).toBe(1);
  expect(rowsByTable['schema_version']).toBe(LATEST_SCHEMA_VERSION);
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

  // Ни одной команды чек-листа в outbox: единственная строка — occurrence-команда
  // существующего движка E7, а `SyncCommand` про пункты не знает ничего.
  expect(outbox.every((row) => row.type === 'PATCH_OCCURRENCE')).toBe(true);
  expect(outbox.filter((row) => row.state === 'PARKED' || row.state === 'RESOLVED')).toHaveLength(0);
  // Ни одного push-запроса за весь прогон: push-шаги сессии отправить было
  // нечего, а документные правки команд не создают.
  expect(calls.filter((call) => call.url.endsWith('/sync/push'))).toHaveLength(0);
  expect(s.recorder.remaining).toBe(0);

  const requestCodes = tally(calls.map((call) => String(call.status)));

  expect(requestCodes['200']).toBe(calls.length);
  expect(pullTransactions).toBe(totals.pullPages);

  return {
    itemsAdded: itemsAdded + 1,
    itemsRemoved: 1,
    itemsInDocument: merged.length,
    foreignItems: merged.filter((row) => row.id === FOREIGN_ITEM_ID).length,
    yjsUpdates: finalTail.length,
    deleteSetRows: deleteSetRows.length,
    pendingAfterOffline: pendingRows.length,
    resends: resent.length,
    resendBytes: resent.reduce((sum, frame) => sum + frame.update.length, 0),
    documentBytes: restarted.bytes().length,
    sessions: totals.sessions,
    snapshotPages: totals.snapshotPages,
    pushBatches: totals.pushBatches,
    pullPages: totals.pullPages,
    tickets: totals.tickets,
    compactions: totals.compactions,
    compacted: s.compactions.filter((result) => result.compacted).length,
    occurrences: rowsByTable['occurrences'] ?? 0,
    schedules: rowsByTable['schedules'] ?? 0,
    contentReads: calls.filter((call) => call.url.endsWith('/content')).length,
    pushRequests: calls.filter((call) => call.url.endsWith('/sync/push')).length,
    requests: tally(calls.map((call) => call.method)),
    rows: Object.fromEntries(
      tables.filter((table) => table.table !== 'schema_version').map((table) => [table.table, table.count]),
    ),
    schemaVersion: rowsByTable['schema_version'] ?? -1,
    durationMs: performance.now() - startedAt,
  };
}

/** Медиана пяти чисел: чётное число здесь невозможно (`REPEATS = 5`). */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);

  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** Геометрия прогона: всё, кроме того, что измеряет время и байты clientID. */
function geometry(entry: ScenarioNumbers): Omit<ScenarioNumbers, 'durationMs' | 'documentBytes' | 'resendBytes'> {
  const { durationMs, documentBytes, resendBytes, ...rest } = entry;

  void durationMs;
  void documentBytes;
  void resendBytes;

  return rest;
}

describe('E9-S6 — чек-лист проживает полный путь одним прогоном (AD-30, AD-34, AD-49)', () => {
  it('проходит «пришёл → добавил → отметил → переставил → удалил → перезапуск → офлайн → connected → слияние → recurring»', async () => {
    const numbers: ScenarioNumbers[] = [];

    for (let repeat = 0; repeat < REPEATS; repeat += 1) {
      numbers.push(await runScenarioOnce());
      // База повтора закрывается сразу: пять прогонов не держат пять соединений.
      await scenario?.close();
      scenario = undefined;
    }

    const first = numbers[0]!;
    const medianMs = median(numbers.map((entry) => entry.durationMs));

    // Геометрия прогона совпала во всех повторах: гуляют только время и размеры
    // байтов (случайный `clientID` документа — свойство формата, а не пути).
    for (const entry of numbers.slice(1)) {
      expect(geometry(entry)).toEqual(geometry(first));
    }

    const line = {
      items: { added: first.itemsAdded, removed: first.itemsRemoved, kept: first.itemsInDocument, foreign: first.foreignItems },
      yjsUpdates: first.yjsUpdates,
      deleteSetRows: first.deleteSetRows,
      pendingAfterOffline: first.pendingAfterOffline,
      resends: first.resends,
      resendBytes: first.resendBytes,
      documentBytes: first.documentBytes,
      sessions: first.sessions,
      snapshotPages: first.snapshotPages,
      pushBatches: first.pushBatches,
      pullPages: first.pullPages,
      tickets: first.tickets,
      compactions: first.compactions,
      compacted: first.compacted,
      occurrences: first.occurrences,
      schedules: first.schedules,
      contentReads: first.contentReads,
      pushRequests: first.pushRequests,
      requests: first.requests,
      rows: first.rows,
      schemaVersion: first.schemaVersion,
      medianRunMs: Number(medianMs.toFixed(2)),
    };
    const text = JSON.stringify(line);

    // Числа-контракты: три пункта добавлено пользователем в документ + один
    // офлайн, один удалён, один пришёл кадром; в конце четыре пункта (три
    // локальных и чужой); DS-строка одна; хвост — 4 строки; переотправлено 3
    // строки (DS + две офлайн); сессий 3; push-батчей 0.
    expect(first.itemsAdded).toBe(4);
    expect(first.itemsRemoved).toBe(1);
    expect(first.itemsInDocument).toBe(4);
    expect(first.foreignItems).toBe(1);
    expect(first.yjsUpdates).toBe(4);
    expect(first.deleteSetRows).toBe(1);
    expect(first.pendingAfterOffline).toBe(3);
    expect(first.resends).toBe(3);
    expect(first.sessions).toBe(3);
    expect(first.compactions).toBe(1);
    expect(first.compacted).toBe(1);
    expect(first.pushBatches).toBe(0);
    expect(first.pushRequests).toBe(0);
    expect(first.occurrences).toBe(1);
    expect(first.schedules).toBe(1);
    expect(first.contentReads).toBe(2);
    expect(first.requests).toEqual({ GET: first.pullPages + first.contentReads });
    expect(first.rows['outbox']).toBe(1);
    expect(first.rows['access_revocations']).toBe(0);
    expect(first.schemaVersion).toBe(8);

    // Строка замера не содержит контента (AD-39): проверяется по форме, а не на
    // глаз — ни `checklistState`, ни текста, ни base64, и ключи ровно ожидаемые.
    expect(text).not.toContain('checklistState');
    expect(text).not.toContain('"text"');
    expect(text).not.toMatch(/[A-Za-z0-9+/]{40,}/);
    expect(Object.keys(line).sort()).toEqual([
      'compacted',
      'compactions',
      'contentReads',
      'deleteSetRows',
      'documentBytes',
      'items',
      'medianRunMs',
      'occurrences',
      'pendingAfterOffline',
      'pullPages',
      'pushBatches',
      'pushRequests',
      'requests',
      'resendBytes',
      'resends',
      'rows',
      'schedules',
      'schemaVersion',
      'sessions',
      'snapshotPages',
      'tickets',
      'yjsUpdates',
    ]);

    process.stdout.write(`\n[E9] ${text}\n`);
  }, 120_000);
});
