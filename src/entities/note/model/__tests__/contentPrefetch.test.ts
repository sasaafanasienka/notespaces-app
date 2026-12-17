/**
 * Движок prefetch экрана: окно, очередь, ETag/304, отмена, пауза (E2-S5, AC1–AC8).
 *
 * Здесь проверяется склейка, а не части: настоящая база (`openTestDatabase`),
 * настоящий `shared/api`-клиент поверх объявленного транспорта, настоящий
 * контентный слой (`loadNoteContent`). Сеть запрещена, ответы объявляет тест;
 * часы и пауза подставлены, реальных таймеров нет (AC10).
 *
 * Транспорт объявлен локально, а не взят из `shared/api/__tests__`: тест живёт в
 * срезе `entities/note`, и импорт тестовых внутренностей другого среза был бы
 * обходом публичного API (AD-50, Steiger `no-public-api-sidestep`). Документ тоже
 * собирается здесь по схеме v1 — это дешевле, чем импортировать пиновую фикстуру
 * из чужого среза.
 *
 * Два вида проверок:
 * - **поведение**: окно собирается по видимым id, второй проход в той же области
 *   не делает запросов, новый проход после перезапуска делает условный `GET` и
 *   получает `304`, уход с экрана отменяет всё до применения, пауза по `AppState`
 *   прерывает in-flight и возобновляет очередь;
 * - **замеры AC8**: сценарий «25 заметок, окно 10, две ревизии списка» печатает
 *   числа, которые переносятся в `measurements.md`. Числа не оцениваются: они
 *   берутся из прогона (команда указана в отчёте стори).
 */

import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';

import {
  createApiClient,
  type HttpRequest,
  type HttpResponse,
  type HttpTransport,
} from '@/shared/api';
import { CONTENT_SESSION_BUDGET_BYTES } from '@/shared/config';
import {
  createPrefetchDiagnostics,
  createRateLimiter,
  enforceContentBudget,
  markContentUnavailable,
  readContentUnavailableReason,
  resetContentAvailability,
  resetContentBudgetState,
  type AppStateLike,
  type PrefetchDiagnostics,
  type RateLimiter,
  type TitleWriter,
} from '@/shared/lib/content';
import { insertMany, type Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  collectPrefetchTargets,
  createContentPrefetchEngine,
  type ContentPrefetchEngine,
} from '../contentPrefetch';

const WORKSPACE_ID = 'ws-prefetch';
const GENERATION = 1;

let db: Db | undefined;
const engines: ContentPrefetchEngine[] = [];

afterEach(async () => {
  while (engines.length > 0) {
    engines.pop()?.dispose();
  }
  resetContentAvailability();
  resetContentBudgetState();
  await db?.close();
  db = undefined;
});

interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** Модельные часы: пауза двигает время, тест не спит (AC10). */
function createClock(): Clock {
  let now = 0;

  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
  };
}

/** Документ схемы v1: `meta.schemaVersion`, `meta.noteType`, заголовок, тело. */
function createDocument(title: string): Y.Doc {
  const doc = new Y.Doc();
  // `clientID = 1` только в тестовых документах (AD-43): иначе случайный
  // идентификатор меняет длину varint и размер update «плавает» на байт, а
  // граница бюджета в AC3 должна быть точной.
  doc.clientID = 1;
  const meta = doc.getMap<unknown>('meta');
  meta.set('schemaVersion', 1);
  meta.set('noteType', 'TEXT');
  doc.getText('title').insert(0, title);
  doc.getXmlFragment('body');

  return doc;
}

/** Полный state update документа заметки с заголовком. */
function contentBody(noteId: string, title: string): string {
  const doc = createDocument(title);

  return JSON.stringify({
    noteId,
    noteGeneration: GENERATION,
    schemaVersion: 1,
    // Вектор состояния читается сервером и здесь не проверяется: контентный
    // слой считает его заново из документа.
    stateVector: Buffer.from(Y.encodeStateVector(doc)).toString('base64'),
    update: Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'),
    savedRevision: 1,
  });
}

function bodyFor(noteId: string): string {
  return contentBody(noteId, `staging hitl ${noteId}`);
}

/** Заголовок из тела ответа: то, что контентный слой запишет в `notes.title`. */
function titleFor(noteId: string): string {
  const parsed = JSON.parse(bodyFor(noteId)) as { update: string };
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(parsed.update, 'base64'));

  return doc.getText('title').toString().trim();
}

/** Байты `update` одной заметки: столько же учитывает бюджет сессии (AC3). */
function updateBytesFor(noteId: string): number {
  const parsed = JSON.parse(bodyFor(noteId)) as { update: string };

  return Buffer.from(parsed.update, 'base64').length;
}

/** Шаг сценария транспорта: ответ, «зависание» до отмены или отказ. */
type TransportStep =
  | { readonly status: number; readonly headers?: Readonly<Record<string, string>>; readonly body?: string }
  | { readonly hang: true };

/**
 * Транспорт, объявленный сценарием (AC10: сети в тестах нет).
 *
 * Локальная копия тестового двойника, а не импорт из `shared/api/__tests__`:
 * срез `entities/note` не имеет права лезть во внутренности другого среза
 * (AD-50). Шаги выдаются по очереди, запросы записываются, `hang` держит запрос
 * до отмены — этого достаточно для отмены и паузы.
 */
class ScriptedTransport implements HttpTransport {
  readonly requests: {
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
  }[] = [];

  private readonly steps: TransportStep[];

  constructor(steps: readonly TransportStep[]) {
    this.steps = [...steps];
  }

  async request(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push({ url: request.url, headers: { ...request.headers } });

    if (request.signal?.aborted === true) {
      throw new Error('aborted before the scripted reply');
    }

    const step = this.steps.shift();

    if (step === undefined) {
      throw new Error('ScriptedTransport: no scripted response left');
    }

    if ('hang' in step) {
      return new Promise<HttpResponse>((_resolve, reject) => {
        request.signal?.addEventListener('abort', () => {
          reject(new Error('hanging request aborted'));
        });
      });
    }

    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(step.headers ?? {})) {
      headers[name.toLowerCase()] = value;
    }

    return { status: step.status, headers, text: step.body ?? '' };
  }
}

/**
 * Транспорт с модельной задержкой и наблюдаемыми ответами.
 *
 * Задержка нужна, чтобы измерить **параллельность**: при мгновенном ответе
 * второй запрос стартует уже после того, как первый завершился, и максимум в
 * полёте был бы равен единице — не потому, что очередь так устроена, а потому
 * что ответ пришёл быстрее, чем лимитер отсчитал 100 мс.
 */
class ObservedTransport implements HttpTransport {
  readonly statuses: number[] = [];

  constructor(
    private readonly inner: ScriptedTransport,
    private readonly clock: Clock,
    private readonly latencyMs: number,
  ) {}

  async request(request: HttpRequest): Promise<HttpResponse> {
    if (this.latencyMs > 0) {
      await this.clock.sleep(this.latencyMs);
    }

    const response = await this.inner.request(request);
    this.statuses.push(response.status);

    return response;
  }
}

/** Писатель заголовка без таймеров: документ запоминается, база не трогается. */
function createRecordingTitleWriter(): TitleWriter & {
  readonly titles: Map<string, string | null>;
} {
  const titles = new Map<string, string | null>();

  return {
    titles,
    schedule(noteId: string, doc: Y.Doc): void {
      const title = doc.getText('title').toString().trim();
      titles.set(noteId, title === '' ? null : title);
    },
    async flush(): Promise<void> {},
    dispose(): void {},
  };
}

interface SetupOptions {
  readonly notes: number;
  readonly latencyMs?: number;
  readonly steps?: readonly TransportStep[];
}

interface Harness {
  readonly database: Db;
  readonly transport: ScriptedTransport;
  readonly observed: ObservedTransport;
  readonly clock: Clock;
  readonly limiter: RateLimiter;
  readonly writer: ReturnType<typeof createRecordingTitleWriter>;
  readonly diagnostics: PrefetchDiagnostics;
  readonly client: ReturnType<typeof createApiClient>;
  engine(options?: {
    readonly budgetBytes?: number;
    readonly appState?: AppStateLike;
    readonly concurrency?: number;
    readonly contentBudgetBytes?: number;
  }): ContentPrefetchEngine;
}

async function setup(options: SetupOptions): Promise<Harness> {
  db = await openTestDatabase();
  const database = db;

  await insertMany(
    database.driver,
    Array.from({ length: options.notes }, (_, index) => ({
      id: `note-${String(index + 1).padStart(2, '0')}`,
      workspaceId: WORKSPACE_ID,
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: GENERATION,
      version: 1,
      updatedAt: new Date(
        Date.parse('2026-11-12T00:00:00.000Z') - index * 60_000,
      ).toISOString(),
    })),
  );

  const clock = createClock();
  const writer = createRecordingTitleWriter();
  const diagnostics = createPrefetchDiagnostics();
  const limiter = createRateLimiter({ now: clock.now, sleep: clock.sleep });
  const transport = new ScriptedTransport(options.steps ?? []);
  const observed = new ObservedTransport(transport, clock, options.latencyMs ?? 0);
  const client = createApiClient({
    transport: observed,
    apiOrigin: 'https://staging.invalid/v1',
    sleep: async () => undefined,
    random: () => 0,
  });

  return {
    database,
    transport,
    observed,
    clock,
    limiter,
    writer,
    diagnostics,
    client,
    engine(engineOptions = {}) {
      const engine = createContentPrefetchEngine({
        workspaceId: WORKSPACE_ID,
        client,
        openDatabase: async () => ({ driver: database.driver }),
        titleWriter: writer,
        diagnostics,
        rateLimiter: limiter,
        now: clock.now,
        sleep: clock.sleep,
        sessionBudgetBytes: engineOptions.budgetBytes,
        contentBudgetBytes: engineOptions.contentBudgetBytes,
        appState: engineOptions.appState,
        concurrency: engineOptions.concurrency,
      });
      engines.push(engine);

      return engine;
    },
  };
}

/** Ответы `200` для указанных заметок: по одному шагу на заметку. */
function okSteps(noteIds: readonly string[]): TransportStep[] {
  return noteIds.map((noteId, index) => ({
    status: 200,
    headers: { etag: `"ncb1.${index}"` },
    body: bodyFor(noteId),
  }));
}

/** Ответы `304` для указанных заметок: тело не читается (AC5). */
function notModifiedSteps(noteIds: readonly string[]): TransportStep[] {
  return noteIds.map((_noteId, index) => ({
    status: 304,
    headers: { etag: `"ncb1.${index}"` },
  }));
}

function idsOf(notes: number, from: number, to: number): string[] {
  return Array.from({ length: to - from + 1 }, (_, index) =>
    `note-${String(from + index).padStart(2, '0')}`,
  );
}

/** Прокручивает микрозадачи: промисы очереди завершаются без реального времени. */
async function flush(): Promise<void> {
  for (let index = 0; index < 60; index += 1) {
    await Promise.resolve();
  }
}

/**
 * Строка `yjs_snapshot` для заметки: ETag и длина `state`.
 *
 * Читается SQL-запросом, а не репозиторием снапшота: тот живёт внутри
 * контентного движка и не входит в его публичный API (AD-50), а тест проверяет
 * наблюдаемый факт — что `304` не переписал строку.
 */
async function readSnapshotRow(
  database: Db,
  noteId: string,
): Promise<{ readonly etag: string | null; readonly stateBytes: number } | null> {
  const rows = await database.driver.getAll<{ etag: string | null; state_bytes: number }>(
    'SELECT etag, length(state) AS state_bytes FROM yjs_snapshot WHERE note_id = ? AND generation = ?',
    [noteId, GENERATION],
  );
  const row = rows[0];

  return row === undefined ? null : { etag: row.etag, stateBytes: row.state_bytes };
}

describe('collectPrefetchTargets (AC1, AC9)', () => {
  it('returns READY rows in list order for the visible ids and the lookahead', async () => {
    const harness = await setup({ notes: 25 });

    const targets = await collectPrefetchTargets({
      driver: harness.database.driver,
      workspaceId: WORKSPACE_ID,
      visibleIds: idsOf(25, 1, 3),
    });

    // Три видимые строки и два экрана по восемь вперёд.
    expect(targets.map((target) => target.noteId)).toEqual(idsOf(25, 1, 19));
    expect(targets[0]).toMatchObject({ noteGeneration: GENERATION, noteType: 'TEXT' });
  });

  it('bounds the lookahead by the end of the list', async () => {
    const harness = await setup({ notes: 3 });

    const targets = await collectPrefetchTargets({
      driver: harness.database.driver,
      workspaceId: WORKSPACE_ID,
      visibleIds: idsOf(3, 1, 2),
    });

    expect(targets.map((target) => target.noteId)).toEqual(idsOf(3, 1, 3));
  });

  it('excludes rows marked unavailable in this session (AC4)', async () => {
    const harness = await setup({ notes: 5 });
    markContentUnavailable('note-02', GENERATION, 'NOT_FOUND');

    const targets = await collectPrefetchTargets({
      driver: harness.database.driver,
      workspaceId: WORKSPACE_ID,
      visibleIds: idsOf(5, 1, 2),
    });

    expect(targets.map((target) => target.noteId)).not.toContain('note-02');
    expect(readContentUnavailableReason('note-02', GENERATION)).toBe('NOT_FOUND');
  });
});

describe('engine: ETag and 304 (AC5)', () => {
  it('never requests the same note twice within one scope', async () => {
    const harness = await setup({
      notes: 5,
      steps: okSteps(idsOf(5, 1, 5)),
    });
    const engine = harness.engine();

    await engine.update(idsOf(5, 1, 2));
    await engine.drain();

    const afterFirst = harness.transport.requests.length;

    // Второй проход с тем же окном: всё уже скачано в этой области, повтора нет.
    await engine.update(idsOf(5, 1, 2));
    await engine.drain();

    expect(afterFirst).toBe(5);
    expect(harness.transport.requests.length).toBe(afterFirst);
  });

  it('revalidates with If-None-Match on a new scope and applies nothing on 304', async () => {
    const harness = await setup({
      notes: 3,
      steps: [...okSteps(idsOf(3, 1, 3)), ...notModifiedSteps(idsOf(3, 1, 3))],
    });

    const first = harness.engine();
    await first.update(idsOf(3, 1, 1));
    await first.drain();

    const before = await readSnapshotRow(harness.database, 'note-01');

    // Новый проход (перезапуск процесса, возврат из фона) — новая область.
    const second = harness.engine();
    await second.update(idsOf(3, 1, 1));
    await second.drain();

    const revalidation = harness.transport.requests.find(
      (request) =>
        request.url.endsWith('/note-01/content') &&
        request.headers['If-None-Match'] !== undefined,
    );
    const after = await readSnapshotRow(harness.database, 'note-01');

    expect(harness.observed.statuses).toEqual([200, 200, 200, 304, 304, 304]);
    expect(revalidation?.headers['If-None-Match']).toBe('"ncb1.0"');
    // `304` не пишет снапшот: ETag и байты те же, обновлена только «использованность».
    expect(after?.etag).toBe(before?.etag);
    expect(after?.stateBytes).toBe(before?.stateBytes);
  });
});

describe('engine: cancel and pause (AC6, AC7)', () => {
  it('applies nothing and writes no snapshot after the screen is gone', async () => {
    const harness = await setup({
      notes: 3,
      steps: [{ hang: true }, { hang: true }, { hang: true }],
    });
    const engine = harness.engine();

    await engine.update(idsOf(3, 1, 3));
    await flush();

    expect(engine.getSnapshot().inFlight).toBeGreaterThan(0);

    // Уход с экрана происходит, пока запросы в полёте.
    engine.dispose();
    await flush();

    const rows = await harness.database.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM yjs_snapshot',
    );

    expect(rows[0]?.total ?? 0).toBe(0);
    expect(harness.writer.titles.size).toBe(0);
    expect(engine.getSnapshot().stoppedReason).toBe('cancelled');
  });

  it('pauses in background and resumes the same window on active', async () => {
    const listeners = new Set<(state: string) => void>();
    let current = 'active';
    const appState: AppStateLike = {
      get currentState(): string | null {
        return current;
      },
      addEventListener(_type, listener) {
        listeners.add(listener);

        return {
          remove: () => {
            listeners.delete(listener);
          },
        };
      },
    };
    const emit = (state: string): void => {
      current = state;

      for (const listener of Array.from(listeners)) {
        listener(state);
      }
    };

    const harness = await setup({
      notes: 3,
      steps: [
        { hang: true },
        { hang: true },
        ...okSteps(idsOf(3, 1, 3)),
      ],
    });
    const engine = harness.engine({ appState });

    await engine.update(idsOf(3, 1, 3));
    await flush();

    expect(engine.getSnapshot().inFlight).toBe(2);

    emit('background');
    await flush();

    expect(engine.getSnapshot().paused).toBe(true);
    expect(engine.getSnapshot().inFlight).toBe(0);

    emit('active');
    await engine.drain();

    // После возврата окно доехало целиком: очередь возобновилась, а не умерла.
    expect(harness.observed.statuses).toEqual([200, 200, 200]);
    expect(engine.getSnapshot().paused).toBe(false);
  });
});

describe('engine: titles come from the applied content (AD-47)', () => {
  it('writes the title from the document, not the placeholder', async () => {
    const harness = await setup({
      notes: 1,
      steps: okSteps(idsOf(1, 1, 1)),
    });
    const engine = harness.engine();

    await engine.update(idsOf(1, 1, 1));
    await engine.drain();

    expect(harness.writer.titles.get('note-01')).toBe(titleFor('note-01'));
    expect(harness.writer.titles.get('note-01')).not.toBeNull();
  });
});

describe('scenario: 25 notes, window 10, two list revisions (AC8)', () => {
  it('measures requests, concurrency, rate, 304 vs 200, bytes and the budget stop', async () => {
    const noteIds = idsOf(25, 1, 25);
    const harness = await setup({
      notes: 25,
      latencyMs: 250,
      steps: [...okSteps(noteIds), ...notModifiedSteps(noteIds)],
    });

    const first = harness.engine();
    const firstVisible = idsOf(25, 1, 10);

    await first.update(firstVisible);
    await first.drain();

    const firstRequests = harness.transport.requests.length;
    // Частоту задаёт лимитер: между его стартом и выходом запроса в транспорт
    // лежит чтение базы, поэтому моменты транспорта для этой метрики не годятся.
    const firstStarts = harness.limiter.starts.slice();
    const firstStatuses = harness.observed.statuses.slice();

    // Вторая ревизия списка: проекция перечитана, видимые строки те же, но
    // область prefetch новая (перезапуск процесса / возврат из фона).
    const secondEngine = harness.engine();
    await secondEngine.update(firstVisible);
    await secondEngine.drain();

    const secondRequests = harness.transport.requests.length - firstRequests;
    const elapsedMs = (firstStarts.at(-1) ?? 0) - (firstStarts[0] ?? 0);
    const ratePerSecond =
      elapsedMs === 0 ? 0 : (firstStarts.length - 1) / (elapsedMs / 1000);
    const diagnostics = harness.diagnostics.getSnapshot();

    // Числа печатаются, чтобы попасть в `measurements.md` из прогона, а не из головы.
    console.log(
      `[S2.5] ${JSON.stringify({
        notes: 25,
        visible: firstVisible.length,
        window: first.getSnapshot().windowSize,
        requests: firstRequests,
        secondRevisionRequests: secondRequests,
        maxInFlight: diagnostics.maxInFlight,
        ratePerSecond: Number(ratePerSecond.toFixed(2)),
        notModified: firstStatuses.filter((status) => status === 304).length,
        applied: firstStatuses.filter((status) => status === 200).length,
        downloadedBytes: diagnostics.downloadedBytes,
        latencyMs: 250,
      })}`,
    );

    // Окно накрывает весь список из 25 заметок: 10 видимых + два экрана по 10.
    expect(first.getSnapshot().windowSize).toBe(25);
    // Один запрос на заметку, ни одного повтора.
    expect(firstRequests).toBe(25);
    expect(new Set(harness.transport.requests.map((request) => request.url)).size).toBe(25);
    // Вторая ревизия в новой области проверяет контент условно: 25 × `304`.
    expect(secondRequests).toBe(25);
    expect(harness.observed.statuses.slice(firstRequests).every((status) => status === 304)).toBe(true);
    // Параллельность: два запроса в полёте при задержке 250 мс (AC2).
    expect(harness.diagnostics.getSnapshot().maxInFlight).toBe(2);
    // Частота: не больше 10 запросов в секунду на модельных часах (AC2).
    expect(ratePerSecond).toBeLessThanOrEqual(10);
  });

  it('paced rate without response latency stays at the 10 requests per second cap', async () => {
    // Тот же сценарий без модельной задержки: видно верхнюю границу частоты,
    // которую задаёт лимитер (AC2), а не время ответа.
    const noteIds = idsOf(25, 1, 25);
    const harness = await setup({ notes: 25, steps: okSteps(noteIds) });
    const engine = harness.engine();

    await engine.update(idsOf(25, 1, 10));
    await engine.drain();

    const starts = harness.limiter.starts;
    const elapsedMs = (starts.at(-1) ?? 0) - (starts[0] ?? 0);
    const ratePerSecond = elapsedMs === 0 ? 0 : (starts.length - 1) / (elapsedMs / 1000);
    // Главная метрика AC2 — не среднее, а максимум в любом секундном окне: именно
    // он показывает, укладывается ли клиент в 10 запросов в секунду.
    const maxPerSecond = Math.max(
      ...starts.map(
        (start) => starts.filter((instant) => instant >= start && instant < start + 1000).length,
      ),
    );

    console.log(
      `[S2.5-rate] ${JSON.stringify({
        requests: starts.length,
        elapsedMs,
        avgPerSecond: Number(ratePerSecond.toFixed(2)),
        maxPerSecond,
        maxInFlight: harness.diagnostics.getSnapshot().maxInFlight,
      })}`,
    );

    expect(starts).toHaveLength(25);
    expect(maxPerSecond).toBeLessThanOrEqual(10);
    // Двадцать пять запросов при потолке 10/с не могут уложиться в две секунды.
    expect(elapsedMs).toBeGreaterThanOrEqual(2_000);
  });

  it('stops at the session budget boundary and keeps what was downloaded', async () => {
    const noteIds = idsOf(25, 1, 25);
    // Предел равен ровно трём первым заметкам: четвёртая уже не уложится (AC3).
    const boundaryBytes =
      updateBytesFor('note-01') + updateBytesFor('note-02') + updateBytesFor('note-03');
    const harness = await setup({ notes: 25, steps: okSteps(noteIds) });
    // Параллельность 1 — чтобы граница бюджета была ровной: при двух запросах в
    // полёте четвёртый успевает стартовать до того, как применился третий.
    const engine = harness.engine({ budgetBytes: boundaryBytes, concurrency: 1 });

    await engine.update(idsOf(25, 1, 10));
    await engine.drain();

    const snapshot = engine.getSnapshot();
    const rows = await harness.database.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM yjs_snapshot',
    );

    expect(snapshot.stoppedReason).toBe('budget');
    expect(harness.transport.requests).toHaveLength(3);

    console.log(
      `[S2.5-budget] ${JSON.stringify({
        budgetBytes: boundaryBytes,
        requests: harness.transport.requests.length,
        spentBytes: harness.diagnostics.getSnapshot().downloadedBytes,
        stoppedReason: snapshot.stoppedReason,
      })}`,
    );

    // Скачанное остаётся и читается: бюджет останавливает очередь, а не чистит базу.
    expect(rows[0]?.total).toBe(3);
    expect(harness.diagnostics.getSnapshot().downloadedBytes).toBe(boundaryBytes);
    expect(CONTENT_SESSION_BUDGET_BYTES).toBeGreaterThan(boundaryBytes);
  });
});

describe('engine: бюджет устройства и вытеснение (E2-S6, AC2, AC5, AC6)', () => {
  it('stops starting requests when the content budget is exhausted (AC6)', async () => {
    const harness = await setup({
      notes: 2,
      steps: [...okSteps(idsOf(2, 1, 2)), ...okSteps(idsOf(2, 1, 2))],
    });
    // Предел меньше, чем весит окно: вытеснять некого — обе строки в окне.
    const engine = harness.engine({ contentBudgetBytes: 1, concurrency: 1 });

    await engine.update(idsOf(2, 1, 2));
    await engine.drain();

    const diagnostics = harness.diagnostics.getSnapshot();

    expect(diagnostics.budgetExhausted).toBe(true);
    // Обе строки защищены окном: ни одна не удалена (AC6).
    expect(diagnostics.snapshotRows).toBe(2);

    const requestsAfterFirstPass = harness.transport.requests.length;

    // Новая область (как после перезапуска): для неё заметки не «завершены», и
    // единственное, что мешает запросам, — исчерпанный бюджет (AC6).
    const second = harness.engine({ contentBudgetBytes: 1, concurrency: 1 });
    await second.update(idsOf(2, 1, 2));
    await second.drain();

    expect(harness.transport.requests).toHaveLength(requestsAfterFirstPass);
    expect(second.getSnapshot().stoppedReason).toBe('budget');
  });

  it('clears the exhausted flag on foreground and allows requests again (AC6)', async () => {
    const listeners = new Set<(state: string) => void>();
    let current = 'active';
    const appState: AppStateLike = {
      get currentState(): string | null {
        return current;
      },
      addEventListener(_type, listener) {
        listeners.add(listener);

        return {
          remove: () => {
            listeners.delete(listener);
          },
        };
      },
    };
    const emit = (state: string): void => {
      current = state;

      for (const listener of Array.from(listeners)) {
        listener(state);
      }
    };

    const harness = await setup({
      notes: 2,
      steps: [...okSteps(idsOf(2, 1, 2)), ...okSteps(idsOf(2, 1, 2))],
    });
    const engine = harness.engine({ contentBudgetBytes: 1, concurrency: 1, appState });

    await engine.update(idsOf(2, 1, 2));
    await engine.drain();

    expect(harness.diagnostics.getSnapshot().budgetExhausted).toBe(true);

    emit('background');
    emit('active');
    await flush();

    expect(harness.diagnostics.getSnapshot().budgetExhausted).toBe(false);

    // Флаг снят — новая область снова ходит в сеть: запрет был «до foreground»,
    // а не «навсегда» (AC6).
    const second = harness.engine({ contentBudgetBytes: 1, concurrency: 1 });
    await second.update(idsOf(2, 1, 2));
    await second.drain();

    expect(harness.transport.requests.length).toBeGreaterThan(2);
  });

  it('re-downloads an evicted note and restores its title (AC5)', async () => {
    const harness = await setup({
      notes: 2,
      steps: [...okSteps(idsOf(2, 1, 2)), ...okSteps(idsOf(2, 1, 2))],
    });

    const first = harness.engine({ concurrency: 1 });
    await first.update(idsOf(2, 1, 2));
    await first.drain();
    first.dispose();

    const downloaded = await harness.database.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM yjs_snapshot',
    );

    expect(downloaded[0]?.total).toBe(2);

    // Бюджет 1 байт: обе строки вытеснены, состояние — `unavailable`.
    await enforceContentBudget(harness.database.driver, { budgetBytes: 1 });

    expect(
      await harness.database.driver.getAll<{ total: number }>(
        'SELECT COUNT(*) AS total FROM yjs_snapshot',
      ),
    ).toEqual([{ total: 0 }]);

    // Повторный префетч окна возвращает снапшот и заголовок (AD-55, AC5):
    // `EVICTED` не терминален, поэтому заметка снова попадает в окно.
    const second = harness.engine({ concurrency: 1 });
    await second.update(idsOf(2, 1, 2));
    await second.drain();

    expect(harness.writer.titles.get('note-01')).toBe(titleFor('note-01'));

    const rows = await harness.database.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM yjs_snapshot',
    );

    expect(rows[0]?.total).toBe(2);
  });
});
