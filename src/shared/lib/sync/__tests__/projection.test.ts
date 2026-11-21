import { afterEach, describe, expect, it, vi } from 'vitest';

import { createApiClient, type NoteMetadata, type Workspace } from '@/shared/api';
import type { Db } from '@/shared/lib/storage';
import {
  count,
  listByWorkspace,
  listWorkspaceDirectory,
  upsertMany,
} from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { FakeTransport, type FakeStep } from '@/shared/api/__tests__/fakeTransport';
import {
  createProjectionRefresher,
  INITIAL_PROJECTION_SNAPSHOT,
  resolvePersonalWorkspace,
  selectPersonalWorkspace,
  WorkspaceResolutionError,
  type AppStateLike,
  type ProjectionRefresher,
} from '../projection';

/**
 * Проекция заметок: резолв `PERSONAL`, страницы, транзакции, single-flight и
 * триггеры (AC1–AC4, AC6–AC8).
 *
 * Сети нет: транспорт объявляет ответы (`FakeTransport`), база — настоящий
 * SQLite в временном каталоге (`openTestDatabase`). Рендера нет: движок —
 * обычный объект, React к нему отношения не имеет.
 */

const WORKSPACE_ID = '01M75ZGGNQ9419TA45QD8SFEFF';
const SHARED_WORKSPACE_ID = '01M75ZGGNQ9419TA45QD8SFEFF-shared';
const USER_ID = '01M75ZGGNQ9419TA45QD8SFEFF-user';
const UPDATED_AT = '2026-11-11T12:00:00.000Z';
const MINUTE_MS = 60_000;

function workspace(overrides: Partial<Workspace> & { id: string }): Workspace {
  return {
    kind: 'PERSONAL',
    lifecycle: 'READY',
    name: 'Личное',
    role: 'OWNER',
    ownerId: USER_ID,
    version: 1,
    createdAt: UPDATED_AT,
    updatedAt: UPDATED_AT,
    ...overrides,
  };
}

function note(index: number, overrides: Partial<NoteMetadata> = {}): NoteMetadata {
  return {
    id: `note-${String(index).padStart(3, '0')}`,
    workspaceId: WORKSPACE_ID,
    type: 'TEXT',
    lifecycle: 'READY',
    noteGeneration: 1,
    contentSchemaVersion: 1,
    version: 1,
    createdBy: USER_ID,
    createdAt: UPDATED_AT,
    // Порядок списка — `updated_at DESC, id DESC`: заметка с меньшим номером
    // «свежее», поэтому страницы сервера идут от старших номеров к младшим.
    updatedAt: new Date(Date.parse(UPDATED_AT) - index * MINUTE_MS).toISOString(),
    ...overrides,
  };
}

function pageStep(items: readonly unknown[], nextCursor: string | null): FakeStep {
  return { status: 200, body: JSON.stringify({ items, nextCursor }) };
}

interface Harness {
  readonly transport: FakeTransport;
  readonly refresher: ProjectionRefresher;
  readonly db: Db;
  readonly appState: FakeAppState;
}

const openedDatabases: Db[] = [];

afterEach(async () => {
  while (openedDatabases.length > 0) {
    const db = openedDatabases.pop();
    await db?.close();
  }
});

async function openDatabaseForTest(): Promise<Db> {
  const db = await openTestDatabase();
  openedDatabases.push(db);

  return db;
}

/** Фейковое `AppState`: тест сам решает, когда придёт `active` (AC6). */
interface FakeAppState extends AppStateLike {
  emit(state: string): void;
}

function createFakeAppState(): FakeAppState {
  const listeners = new Set<(state: string) => void>();

  return {
    currentState: 'active',
    addEventListener(_type, listener) {
      listeners.add(listener);

      return {
        remove: () => {
          listeners.delete(listener);
        },
      };
    },
    emit(state: string) {
      for (const listener of Array.from(listeners)) {
        listener(state);
      }
    },
  };
}

async function makeHarness(
  steps: readonly FakeStep[],
  options: { readonly db?: Db; readonly appState?: FakeAppState } = {},
): Promise<Harness> {
  const db = options.db ?? (await openDatabaseForTest());
  const transport = new FakeTransport(steps);
  const appState = options.appState ?? createFakeAppState();

  const client = createApiClient({
    transport,
    apiOrigin: 'https://api.test/v1',
    // Одна попытка на запрос: тесты проверяют проекцию, а не политику
    // повторов клиента (она покрыта в `client.test.ts`).
    maxAttempts: 1,
    sleep: async () => {},
  });

  const refresher = createProjectionRefresher({
    client,
    openDatabase: async () => db,
    appState,
    pageSize: 100,
  });

  return { transport, refresher, db, appState };
}

/** Ждёт, пока условие станет истинным: триггеры `AppState` асинхронны. */
async function waitFor(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  throw new Error('Condition was not met in time');
}

describe('selectPersonalWorkspace (AC1)', () => {
  it('picks exactly one PERSONAL READY workspace and ignores the rest', () => {
    const personal = workspace({ id: WORKSPACE_ID });
    const selected = selectPersonalWorkspace([
      workspace({ id: SHARED_WORKSPACE_ID, kind: 'SHARED' }),
      workspace({ id: 'deleting', lifecycle: 'DELETING' }),
      workspace({ id: 'tombstoned', lifecycle: 'TOMBSTONED' }),
      personal,
    ]);

    expect(selected.id).toBe(personal.id);
  });

  it('fails with WORKSPACE_MISSING when there is no personal READY workspace', () => {
    expect(() => selectPersonalWorkspace([])).toThrow(WorkspaceResolutionError);
    expect(() =>
      selectPersonalWorkspace([
        workspace({ id: SHARED_WORKSPACE_ID, kind: 'SHARED' }),
        workspace({ id: 'deleting', lifecycle: 'DELETING' }),
      ]),
    ).toThrow(/WORKSPACE_MISSING/);
  });

  it('fails with WORKSPACE_AMBIGUOUS instead of taking the first (AC1)', () => {
    expect(() =>
      selectPersonalWorkspace([
        workspace({ id: 'personal-1' }),
        workspace({ id: 'personal-2' }),
      ]),
    ).toThrow(/WORKSPACE_AMBIGUOUS/);

    try {
      selectPersonalWorkspace([workspace({ id: 'a' }), workspace({ id: 'b' })]);
    } catch (error) {
      expect(error).toBeInstanceOf(WorkspaceResolutionError);
      expect((error as WorkspaceResolutionError).code).toBe('WORKSPACE_AMBIGUOUS');
    }
  });
});

describe('resolvePersonalWorkspace (AC1)', () => {
  it('walks every page of GET /workspaces with limit=100 until nextCursor is null', async () => {
    const transport = new FakeTransport([
      pageStep([workspace({ id: SHARED_WORKSPACE_ID, kind: 'SHARED' })], 'cursor-2'),
      pageStep([workspace({ id: WORKSPACE_ID })], null),
    ]);
    const client = createApiClient({ transport, apiOrigin: 'https://api.test/v1' });

    const resolved = await resolvePersonalWorkspace(client);

    expect(resolved.id).toBe(WORKSPACE_ID);
    expect(transport.requests.map((request) => request.url)).toEqual([
      'https://api.test/v1/workspaces?limit=100',
      'https://api.test/v1/workspaces?limit=100&cursor=cursor-2',
    ]);
  });

  it('does not finish the walk early when the personal workspace is on the first page', async () => {
    const transport = new FakeTransport([
      pageStep([workspace({ id: WORKSPACE_ID })], 'cursor-2'),
      pageStep([workspace({ id: 'personal-2' })], null),
    ]);
    const client = createApiClient({ transport, apiOrigin: 'https://api.test/v1' });

    // Вторая страница открывает второй личный workspace: «взять первый» нельзя.
    await expect(resolvePersonalWorkspace(client)).rejects.toThrow(/WORKSPACE_AMBIGUOUS/);
  });
});

describe('projection refresh (AC2, AC3, AC4)', () => {
  it('applies three pages of 100/100/50 as 250 rows without duplicates (AC2)', async () => {
    // Порядок сервера — `updated_at DESC, id DESC`; `note(index)` делает
    // меньший номер более свежим, поэтому страницы идут по возрастанию.
    const first = Array.from({ length: 100 }, (_, index) => note(1 + index));
    const second = Array.from({ length: 100 }, (_, index) => note(101 + index));
    const third = Array.from({ length: 50 }, (_, index) => note(201 + index));

    const { transport, refresher, db } = await makeHarness([
      pageStep([workspace({ id: WORKSPACE_ID })], null),
      pageStep(first, 'notes-cursor-2'),
      pageStep(second, 'notes-cursor-3'),
      pageStep(third, null),
    ]);

    await refresher.refresh({ enabled: true });

    const state = refresher.getSnapshot();
    expect(state.phase).toBe('ready');
    expect(state.workspaceId).toBe(WORKSPACE_ID);
    expect(state.appliedRows).toBe(250);
    expect(state.revision).toBe(1);
    expect(state.error).toBeNull();

    expect(await count(db.driver, WORKSPACE_ID)).toBe(250);

    // Полный проход по локальной проекции: 250 строк, ни одного дубля, порядок
    // `updated_at DESC, id DESC` тот же, что на сервере.
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await listByWorkspace(db.driver, WORKSPACE_ID, { limit: 50, cursor });
      ids.push(...page.rows.map((row) => row.id));
      cursor = page.nextCursor;
    } while (cursor !== null);

    const expected = [...first, ...second, ...third].map((item) => item.id);
    expect(ids).toHaveLength(250);
    expect(new Set(ids).size).toBe(250);
    expect(ids).toEqual(expected);

    // Каждая страница — один запрос метаданных: три страницы, не больше.
    expect(
      transport.requests.filter((request) => request.url.includes('/notes')).length,
    ).toBe(3);
  });

  it('keeps the first page applied and the second untouched when the transport fails (AC2)', async () => {
    const first = Array.from({ length: 100 }, (_, index) => note(100 - index));

    const { refresher, db } = await makeHarness([
      pageStep([workspace({ id: WORKSPACE_ID })], null),
      pageStep(first, 'notes-cursor-2'),
      { fail: 'network' },
    ]);

    await refresher.refresh({ enabled: true });

    const state = refresher.getSnapshot();
    expect(state.appliedRows).toBe(100);
    expect(state.error).not.toBeNull();
    // Workspace уже известен — список остаётся читаемым (AC7).
    expect(state.phase).toBe('ready');
    expect(state.workspaceId).toBe(WORKSPACE_ID);

    // Первая страница закоммичена, второй нет: частично применённой страницы не
    // бывает, потому что на страницу ровно одна эксклюзивная транзакция (AD-25).
    expect(await count(db.driver, WORKSPACE_ID)).toBe(100);
  });

  it('stores the whole Note answer, unknown enums included (AC4, AD-38)', async () => {
    // Сервер будущей версии: тип и жизненный цикл, которых эта сборка не
    // знает, плюс поля вне контракта (AD-38). Приведение типа здесь честнее
    // подмены значений: фикстура намеренно нарушает enum контракта.
    const serverNote = {
      ...note(1),
      type: 'AUDIO',
      lifecycle: 'ZOMBIE',
      schedule: { id: 'schedule-1', timezone: 'Europe/Minsk' },
      serverOnlyField: 'сохранить',
    } as unknown as NoteMetadata;

    const { refresher, db } = await makeHarness([
      pageStep([workspace({ id: WORKSPACE_ID })], null),
      pageStep([serverNote], null),
    ]);

    await refresher.refresh({ enabled: true });

    const rows = await db.driver.getAll<{ raw_json: string; type: string; lifecycle: string }>(
      'SELECT raw_json, type, lifecycle FROM notes WHERE id = ?',
      [serverNote.id],
    );

    expect(rows[0]?.type).toBe('AUDIO');
    expect(rows[0]?.lifecycle).toBe('ZOMBIE');
    expect(JSON.parse(rows[0]?.raw_json ?? '')).toMatchObject({
      contentSchemaVersion: 1,
      createdBy: USER_ID,
      schedule: { id: 'schedule-1', timezone: 'Europe/Minsk' },
      serverOnlyField: 'сохранить',
    });
  });
});

describe('offline workspace restore from the local projection (AD-24, AC7)', () => {
  it('restores the workspace from the cached projection and makes no network call (DEGRADED + 25 rows)', async () => {
    const db = await openDatabaseForTest();
    // Проекция уже заполнена прошлым сеансом: так выглядит холодный старт в
    // авиарежиме после успешного входа.
    await upsertMany(
      db.driver,
      Array.from({ length: 25 }, (_, index) => note(1 + index)),
    );

    const { transport, refresher } = await makeHarness([], { db });
    await refresher.refresh({ enabled: false });

    const state = refresher.getSnapshot();
    expect(state.workspaceId).toBe(WORKSPACE_ID);
    expect(state.workspaceSource).toBe('local');
    expect(state.phase).toBe('ready');
    // Ни одного запроса: `FakeTransport` пуст, а сеть в тестах и так запрещена.
    expect(transport.requests).toHaveLength(0);
    // Строки читаются из той же базы: `count` по восстановленному workspace.
    expect(await count(db.driver, WORKSPACE_ID)).toBe(25);
  });

  it('reports nothing to restore when the projection is empty (DEGRADED + empty database)', async () => {
    const { transport, refresher } = await makeHarness([]);

    await refresher.refresh({ enabled: false });

    const state = refresher.getSnapshot();
    expect(state.workspaceId).toBeNull();
    expect(state.workspaceSource).toBeNull();
    expect(transport.requests).toHaveLength(0);
  });

  it('does not guess when the projection holds two workspaces', async () => {
    const db = await openDatabaseForTest();
    await upsertMany(db.driver, [
      note(1),
      note(2, { workspaceId: SHARED_WORKSPACE_ID }),
    ]);

    const { refresher } = await makeHarness([], { db });
    await refresher.refresh({ enabled: false });

    // «Взять первый из двух» показал бы смешанные или чужие строки (AC1).
    expect(refresher.getSnapshot().workspaceId).toBeNull();
  });

  it('falls back to the cached projection when the network resolution fails', async () => {
    const db = await openDatabaseForTest();
    await upsertMany(db.driver, [note(1), note(2)]);

    const { refresher, transport } = await makeHarness([{ fail: 'network' }], { db });
    await refresher.refresh({ enabled: true });

    const state = refresher.getSnapshot();
    expect(state.workspaceId).toBe(WORKSPACE_ID);
    expect(state.workspaceSource).toBe('local');
    // Отказ показан баннером, но список читается из базы (AC7).
    expect(state.error).not.toBeNull();
    expect(await count(db.driver, WORKSPACE_ID)).toBe(2);
    expect(transport.requests.length).toBeGreaterThan(0);
  });
});

describe('projection writes the workspace directory (v8, AD-24)', () => {
  it('stores every workspace name from GET /workspaces and does not duplicate on a repeat pass', async () => {
    const { refresher, db } = await makeHarness([
      pageStep(
        [
          workspace({ id: WORKSPACE_ID, name: 'Личное' }),
          workspace({ id: SHARED_WORKSPACE_ID, kind: 'SHARED', name: 'Команда' }),
        ],
        null,
      ),
      pageStep([note(1)], null),
      // Второй проход: `GET /workspaces` не повторяется (список уже записан),
      // поэтому следующая страница — снова заметки.
      pageStep([note(1)], null),
    ]);

    await refresher.refresh({ enabled: true });

    // В справочнике — области из ответа `GET /workspaces`, а не только личная:
    // корзина подписывает строки всех папок. Сверяется вся строка, а не только
    // имя: бейдж гейтится по `lifecycle`, а `kind` отличает личную папку от общей.
    const afterFirst = await listWorkspaceDirectory(db.driver);

    expect(afterFirst.map(({ id, name, kind, lifecycle }) => ({ id, name, kind, lifecycle }))).toEqual([
      { id: WORKSPACE_ID, name: 'Личное', kind: 'PERSONAL', lifecycle: 'READY' },
      { id: SHARED_WORKSPACE_ID, name: 'Команда', kind: 'SHARED', lifecycle: 'READY' },
    ]);

    await refresher.refresh({ enabled: true });

    // Повторный проход обновляет строки, а не создаёт вторые (ON CONFLICT).
    const afterSecond = await listWorkspaceDirectory(db.driver);
    expect(afterSecond).toHaveLength(2);
    expect(afterSecond.map(({ id }) => id)).toEqual([WORKSPACE_ID, SHARED_WORKSPACE_ID]);
  });

  it('removes folders that the authoritative list no longer contains (pass owns pruning)', async () => {
    // Первый проход: сервер отдаёт личную папку и общую.
    const first = await makeHarness([
      pageStep(
        [
          workspace({ id: WORKSPACE_ID, name: 'Личное' }),
          workspace({ id: SHARED_WORKSPACE_ID, kind: 'SHARED', name: 'Команда' }),
        ],
        null,
      ),
      pageStep([note(1)], null),
    ]);

    await first.refresher.refresh({ enabled: true });

    expect(await listWorkspaceDirectory(first.db.driver)).toHaveLength(2);

    // Второй проход в новой сессии: пользователь вышел из общей папки на другом
    // устройстве, и полный ответ её больше не содержит — строка обязана уйти,
    // иначе бейдж обещал бы `Restore` в папку, которой нет.
    const second = await makeHarness(
      [
        pageStep([workspace({ id: WORKSPACE_ID, name: 'Личное' })], null),
        pageStep([note(1)], null),
      ],
      { db: first.db },
    );

    await second.refresher.refresh({ enabled: true });

    const afterSecond = await listWorkspaceDirectory(first.db.driver);

    expect(afterSecond.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: WORKSPACE_ID, name: 'Личное' },
    ]);
  });

  it('fills the directory on the first enabled pass when the workspace came from the local projection', async () => {
    const db = await openDatabaseForTest();
    await upsertMany(db.driver, [note(1)]);

    const { refresher } = await makeHarness(
      [
        pageStep([workspace({ id: WORKSPACE_ID, name: 'Личное' })], null),
        pageStep([note(1)], null),
      ],
      { db },
    );

    // Офлайн-старт: workspace восстановлен из локальной проекции, справочник пуст.
    await refresher.refresh({ enabled: false });
    expect(await listWorkspaceDirectory(db.driver)).toEqual([]);

    // Первый включённый проход дособирает список областей, не перерезолвя личную.
    await refresher.refresh({ enabled: true });

    const directory = await listWorkspaceDirectory(db.driver);
    expect(directory.map(({ id, name, kind, lifecycle }) => ({ id, name, kind, lifecycle }))).toEqual([
      { id: WORKSPACE_ID, name: 'Личное', kind: 'PERSONAL', lifecycle: 'READY' },
    ]);
    expect(refresher.getSnapshot().workspaceId).toBe(WORKSPACE_ID);
  });
});

describe('projection triggers (AC6, AC7)', () => {
  it('runs one refresh for two triggers in a row (single-flight)', async () => {
    const { transport, refresher } = await makeHarness([
      pageStep([workspace({ id: WORKSPACE_ID })], null),
      pageStep([note(1)], null),
    ]);

    const first = refresher.refresh({ enabled: true });
    const second = refresher.refresh({ enabled: true });

    expect(second).toBe(first);

    await Promise.all([first, second]);

    expect(transport.requests).toHaveLength(2);
    expect(refresher.getSnapshot().appliedRows).toBe(1);
  });

  it('does not start a refresh when the session is not AUTHENTICATED (AC6)', async () => {
    const { transport, refresher } = await makeHarness([]);

    await refresher.refresh({ enabled: false });

    expect(transport.requests).toHaveLength(0);
    expect(refresher.getSnapshot()).toEqual(INITIAL_PROJECTION_SNAPSHOT);
  });

  it('refreshes on AppState active and ignores background (AC6)', async () => {
    const { transport, refresher, appState } = await makeHarness([
      pageStep([workspace({ id: WORKSPACE_ID })], null),
      pageStep([note(1)], null),
      pageStep([note(1), note(2)], null),
    ]);

    refresher.start(() => ({ enabled: true }));
    await refresher.refresh({ enabled: true });
    const requestsAfterSignIn = transport.requests.length;

    appState.emit('background');
    expect(transport.requests).toHaveLength(requestsAfterSignIn);

    appState.emit('active');
    await waitFor(() => refresher.getSnapshot().appliedRows === 2);

    expect(transport.requests.length).toBeGreaterThan(requestsAfterSignIn);
    // Workspace уже известен: второй триггер не переспрашивает `GET /workspaces`.
    expect(
      transport.requests.filter((request) => request.url.includes('/workspaces?')).length,
    ).toBe(1);
  });

  it('keeps the local list readable when the next refresh fails (AC7)', async () => {
    const { refresher, db, transport } = await makeHarness([
      pageStep([workspace({ id: WORKSPACE_ID })], null),
      pageStep([note(1), note(2)], null),
    ]);

    await refresher.refresh({ enabled: true });
    expect(await count(db.driver, WORKSPACE_ID)).toBe(2);

    transport.push({ fail: 'network' });
    await refresher.refresh({ enabled: true });

    const state = refresher.getSnapshot();
    expect(state.error).not.toBeNull();
    expect(state.workspaceId).toBe(WORKSPACE_ID);
    // Ни wipe, ни очистки: строки и `count` остаются локальными (AC7, AD-24).
    expect(await count(db.driver, WORKSPACE_ID)).toBe(2);
  });

  it('keeps a note that the server no longer returns (AC8, ограничение эпика 2)', async () => {
    const first = note(1);
    const second = note(2);

    const { refresher, db, transport } = await makeHarness([
      pageStep([workspace({ id: WORKSPACE_ID })], null),
      pageStep([first, second], null),
    ]);

    await refresher.refresh({ enabled: true });
    expect(await count(db.driver, WORKSPACE_ID)).toBe(2);

    // Сервер «удалил» вторую: в списке её больше нет (tombstone и change feed
    // в эпике 2 отсутствуют).
    transport.push(pageStep([first], null));
    await refresher.refresh({ enabled: true });

    // Локальная строка остаётся — это зафиксированное поведение, а не дефект:
    // удаление придёт с `sync/pull` в следующем эпике.
    expect(await count(db.driver, WORKSPACE_ID)).toBe(2);
  });
});

describe('projection epoch guard (AD-36, AD-37)', () => {
  it('drops pages that arrive after the session epoch changed', async () => {
    const first = Array.from({ length: 100 }, (_, index) => note(100 - index));
    const second = Array.from({ length: 100 }, (_, index) => note(100 - index, { id: `late-${index}` }));

    // Генерация читается на старте, после резолва, перед записью справочника,
    // перед первой страницей и перед второй. На пятом чтении «пользователь
    // вышел»: справочник и первая страница успели лечь, вторая — нет.
    const epochSequence = [7, 7, 7, 7, 8, 8];
    let epochCalls = 0;
    const getEpoch = (): number => epochSequence[Math.min(epochCalls++, epochSequence.length - 1)] ?? 8;

    const db = await openDatabaseForTest();
    const transport = new FakeTransport([
      pageStep([workspace({ id: WORKSPACE_ID })], null),
      pageStep(first, 'notes-cursor-2'),
      pageStep(second, null),
    ]);
    const client = createApiClient({
      transport,
      apiOrigin: 'https://api.test/v1',
      maxAttempts: 1,
      sleep: async () => {},
    });
    const refresher = createProjectionRefresher({ client, openDatabase: async () => db });

    await refresher.refresh({ enabled: true, getEpoch });

    // Первая страница успела лечь до смены поколения, вторая — нет.
    expect(await count(db.driver, WORKSPACE_ID)).toBe(100);
    // Ошибки пользователю нет: он сам вышел, показывать нечего (AC7).
    expect(refresher.getSnapshot().error).toBeNull();
  });
});

describe('projection refresher lifecycle', () => {
  it('does not notify subscribers when nothing changed', async () => {
    const { refresher } = await makeHarness([]);
    const listener = vi.fn();
    refresher.subscribe(listener);

    await refresher.refresh({ enabled: false });

    expect(listener).not.toHaveBeenCalled();
    expect(refresher.getSnapshot()).toBe(INITIAL_PROJECTION_SNAPSHOT);
  });

  it('remembers that a network failure is not a reason to call the endpoint again', async () => {
    const { refresher, transport } = await makeHarness([{ fail: 'network' }]);

    await refresher.refresh({ enabled: true });
    await refresher.refresh({ enabled: true });

    // Два прохода — два запроса: обновление не пропускается навсегда после
    // отказа, но и не повторяется само по себе.
    expect(transport.requests).toHaveLength(2);
    expect(refresher.getSnapshot().phase).toBe('error');
    expect(refresher.getSnapshot().workspaceId).toBeNull();
  });
});
