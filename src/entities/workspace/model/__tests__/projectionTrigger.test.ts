import { afterEach, describe, expect, it } from 'vitest';

import {
  createApiClient,
  type HttpRequest,
  type HttpResponse,
  type HttpTransport,
  type NoteMetadata,
  type Workspace,
} from '@/shared/api';
import type { Db } from '@/shared/lib/storage';
import { count, listByWorkspace, upsertMany } from '@/shared/lib/storage';
import { wipeSessionData } from '@/shared/lib/session';
import { createProjectionRefresher, type ProjectionRefresher } from '@/shared/lib/sync';
import { openTestDatabase } from '@/test/database';

import { isProjectionEnabled, shouldResetProjection } from '../personalWorkspaceState';

/**
 * Триггеры обновления проекции на переходах сессии (E2-S3, AC6; дефекты E2-S5 и
 * приёмки эпика 2).
 *
 * Зачем отдельный файл. На устройстве после `pm clear` вход оставлял список
 * пустым: движок выгружал 25 строк, а список их не читал. Причина оказалась не в
 * движке, а в том, кто и когда его запускает, поэтому переходы
 * `LOGGED_OUT → AUTHENTICATED` и смена `epoch` проверяются здесь как отдельный
 * контракт — без React, без сети и без рендера.
 *
 * Второй дефект — смена аккаунта в одном процессе (404 `NOT_FOUND` по чужому
 * workspace и «Всего: 0» до перезапуска). Его причина: сброс состояния жил в
 * эффекте экрана, а на `LOGGED_OUT`/`REJECTED` экран размонтирован gate'ом.
 * Поэтому ниже проверяются два слоя защиты:
 * 1. `shouldResetProjection(state)` → `reset()` — наблюдатель уровня приложения
 *    (`app/_layout.tsx`, `ProjectionSessionScope`); он смонтирован всегда;
 * 2. смена `getEpoch()` забывает состояние внутри `refresh()` — страховка на
 *    случай, когда сброс снаружи не случился (экран размонтирован).
 *
 * База — настоящий SQLite во временном каталоге, транспорт — объявленный
 * сценарием: сеть в тестах запрещена, рендера нет (AC10).
 */

const WORKSPACE_ID = '01M75ZGGNQ9419TA45QD8SFEFF';
/** Личный workspace второго аккаунта: другой пользователь — другой id. */
const WORKSPACE_B_ID = '01M77B2Z4Q6Y8K3N5P7R9S1T2V';
const USER_ID = '01M75ZGGNQ9419TA45QD8SFEFF-user';
const UPDATED_AT = '2026-11-11T12:00:00.000Z';
const API_ORIGIN = 'https://api.test/v1';
const API_V2_ORIGIN = 'https://api.test/v2';

const workspacesUrl = `${API_ORIGIN}/workspaces?limit=100`;
const notesUrl = `${API_V2_ORIGIN}/workspaces/${WORKSPACE_ID}/notes?limit=100`;
const notesBUrl = `${API_V2_ORIGIN}/workspaces/${WORKSPACE_B_ID}/notes?limit=100`;

function personalWorkspace(): Workspace {
  return {
    id: WORKSPACE_ID,
    kind: 'PERSONAL',
    lifecycle: 'READY',
    name: 'Личное',
    role: 'OWNER',
    ownerId: USER_ID,
    version: 1,
    createdAt: UPDATED_AT,
    updatedAt: UPDATED_AT,
  };
}

/** Личный workspace второго аккаунта: тот же контракт, другой пользователь. */
function personalWorkspaceB(): Workspace {
  return {
    ...personalWorkspace(),
    id: WORKSPACE_B_ID,
    name: 'Личное (B)',
    ownerId: `${WORKSPACE_B_ID}-user`,
  };
}

/**
 * Заметка указанного workspace (AC4: `workspaceId` — часть строки проекции).
 *
 * `id` включает workspace: строки двух аккаунтов не должны совпадать, иначе
 * тест «строки B на месте» прошёл бы и на данных A.
 */
function noteOf(workspaceId: string, index: number): NoteMetadata {
  const suffix = workspaceId === WORKSPACE_ID ? 'a' : 'b';

  return {
    ...note(index),
    id: `note-${suffix}-${String(index).padStart(3, '0')}`,
    workspaceId,
  };
}

function workspacesPageFor(workspace: Workspace): HttpResponse {
  return page([workspace]);
}

function notesPageFor(workspaceId: string, rows: number): HttpResponse {
  return page(Array.from({ length: rows }, (_, index) => noteOf(workspaceId, index + 1)));
}

function note(index: number): NoteMetadata {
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
    updatedAt: new Date(Date.parse(UPDATED_AT) + index * 60_000).toISOString(),
  };
}

function page(items: readonly unknown[], nextCursor: string | null = null): HttpResponse {
  return { status: 200, headers: {}, text: JSON.stringify({ items, nextCursor }) };
}

function workspacesPage(): HttpResponse {
  return page([personalWorkspace()]);
}

function notesPage(rows: number): HttpResponse {
  return page(Array.from({ length: rows }, (_, index) => note(index + 1)));
}

/** Состояние сессии, которое меняет тест: ровно то, что видит хук. */
interface Session {
  state: string;
  epoch: number;
}

/**
 * Модель двух владельцев триггера.
 *
 * `notify` повторяет то, что делает приложение при смене сессии:
 * 1. наблюдатель уровня приложения (`ProjectionSessionScope`) сбрасывает
 *    состояние, когда сессия переходит в `LOGGED_OUT`/`REJECTED`;
 * 2. эффект `usePersonalWorkspace` запускает проход по состоянию и поколению.
 *
 * Сами тесты на смену аккаунта ниже вызывают `refresh` без сброса: это более
 * строгий случай («сброс снаружи не случился»), и он обязан работать благодаря
 * проверке поколения внутри движка.
 */
function createSessionTrigger(refresher: ProjectionRefresher) {
  return {
    notify(session: Session): Promise<void> {
      if (shouldResetProjection(session.state)) {
        refresher.reset();
      }

      return refresher.refresh({
        enabled: isProjectionEnabled(session.state),
        getEpoch: () => session.epoch,
      });
    },
  };
}

/** Отложенный ответ транспорта: тест сам решает, когда страница «придёт». */
interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });

  return { promise, resolve };
}

/** Транспорт по сценарию: обработчик на запрос, запись всех запросов. */
function createTransport(
  handlers: readonly ((request: HttpRequest) => Promise<HttpResponse> | HttpResponse)[],
): HttpTransport & { readonly requests: readonly HttpRequest[] } {
  const requests: HttpRequest[] = [];

  return {
    requests,
    async request(request: HttpRequest): Promise<HttpResponse> {
      const handler = handlers[requests.length];
      requests.push(request);

      if (handler === undefined) {
        throw new Error(`unexpected request ${request.url}`);
      }

      return handler(request);
    },
  };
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

async function makeRefresher(
  transport: HttpTransport,
  db: Db,
): Promise<ProjectionRefresher> {
  const client = createApiClient({
    transport,
    apiOrigin: API_ORIGIN,
    apiV2Origin: API_V2_ORIGIN,
    // Один проход без повторов: проверяется триггер, а не политика retry.
    maxAttempts: 1,
    sleep: async () => {},
  });

  return createProjectionRefresher({
    client,
    openDatabase: async () => db,
    pageSize: 100,
  });
}

/** Ждёт выполнения условия: ответы транспорта приходят асинхронно. */
async function waitFor(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (check()) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  throw new Error('Condition was not met in time');
}

describe('вход на пустой базе (AC6, дефект E2-S5)', () => {
  it('LOGGED_OUT → AUTHENTICATED: один сетевой проход и 25 строк, которые читает список', async () => {
    const db = await openDatabaseForTest();
    const transport = createTransport([workspacesPage, () => notesPage(25)]);
    const refresher = await makeRefresher(transport, db);
    const trigger = createSessionTrigger(refresher);
    const session: Session = { state: 'LOGGED_OUT', epoch: 0 };

    // Выход: сети нет, до входа список пуст.
    await trigger.notify(session);
    expect(transport.requests).toHaveLength(0);
    expect(await count(db.driver, WORKSPACE_ID)).toBe(0);

    // Вход: сессия стала `AUTHENTICATED` — проход обязан начаться сразу, без
    // `AppState` и без перезапуска приложения.
    session.state = 'AUTHENTICATED';
    await trigger.notify(session);

    // Ровно один проход: `GET /workspaces` плюс одна страница заметок.
    expect(transport.requests.map((request) => request.url)).toEqual([
      workspacesUrl,
      notesUrl,
    ]);

    const snapshot = refresher.getSnapshot();
    expect(snapshot.phase).toBe('ready');
    expect(snapshot.workspaceId).toBe(WORKSPACE_ID);
    expect(snapshot.appliedRows).toBe(25);
    expect(snapshot.revision).toBe(1);
    expect(snapshot.error).toBeNull();

    // 25 строк в проекции — и их же отдаёт чтение списка (AD-51).
    expect(await count(db.driver, WORKSPACE_ID)).toBe(25);
    const firstPage = await listByWorkspace(db.driver, WORKSPACE_ID, { limit: 50 });
    expect(firstPage.rows).toHaveLength(25);
    expect(new Set(firstPage.rows.map((row) => row.id)).size).toBe(25);
  });

  it('повторный AUTHENTICATED без смены epoch не запускает второй проход (single-flight)', async () => {
    const db = await openDatabaseForTest();
    const notes = deferred<HttpResponse>();
    const transport = createTransport([
      workspacesPage,
      () => notes.promise,
    ]);
    const refresher = await makeRefresher(transport, db);
    const trigger = createSessionTrigger(refresher);
    const session: Session = { state: 'AUTHENTICATED', epoch: 0 };

    const first = trigger.notify(session);
    await waitFor(() => transport.requests.length === 2);

    // Второй триггер с теми же входами (повторный рендер, ещё одно событие).
    const second = trigger.notify(session);
    expect(second).toBe(first);
    expect(transport.requests).toHaveLength(2);

    notes.resolve(notesPage(25));
    await Promise.all([first, second]);

    // Один проход на два триггера: страницы не удвоились.
    expect(transport.requests).toHaveLength(2);
    expect(await count(db.driver, WORKSPACE_ID)).toBe(25);
  });

  it('logout (epoch++) посреди прохода отбрасывает пришедшую страницу', async () => {
    const db = await openDatabaseForTest();
    const notes = deferred<HttpResponse>();
    const transport = createTransport([
      workspacesPage,
      () => notes.promise,
    ]);
    const refresher = await makeRefresher(transport, db);
    const trigger = createSessionTrigger(refresher);
    const session: Session = { state: 'AUTHENTICATED', epoch: 0 };

    const pending = trigger.notify(session);
    await waitFor(() => transport.requests.length === 2);

    // Явный выход: поколение растёт до того, как страница пришла. Триггер не
    // ждём: движок single-flight отдаёт текущий проход, а ждать его до ответа
    // транспорта значило бы ждать сам себя — так же ведёт себя и хук (`void`).
    session.state = 'LOGGED_OUT';
    session.epoch = 1;
    const logout = trigger.notify(session);

    notes.resolve(notesPage(25));
    await Promise.all([pending, logout]);

    // Ответ прошлой сессии не воскрешает строки в очищенной базе (AD-36, AD-37).
    expect(await count(db.driver, WORKSPACE_ID)).toBe(0);
    expect(refresher.getSnapshot().error).toBeNull();
  });

  it('холодный старт DEGRADED с проекцией читает 25 строк из кэша и не идёт в сеть', async () => {
    const db = await openDatabaseForTest();
    await upsertMany(
      db.driver,
      Array.from({ length: 25 }, (_, index) => note(index + 1)),
    );

    const transport = createTransport([]);
    const refresher = await makeRefresher(transport, db);
    const trigger = createSessionTrigger(refresher);
    const session: Session = { state: 'DEGRADED', epoch: 0 };

    await trigger.notify(session);

    const snapshot = refresher.getSnapshot();
    expect(snapshot.workspaceId).toBe(WORKSPACE_ID);
    expect(snapshot.workspaceSource).toBe('local');
    expect(snapshot.phase).toBe('ready');
    expect(transport.requests).toHaveLength(0);

    expect(await count(db.driver, WORKSPACE_ID)).toBe(25);
    expect((await listByWorkspace(db.driver, WORKSPACE_ID, { limit: 50 })).rows).toHaveLength(25);
  });

  it('возврат сессии из DEGRADED в AUTHENTICATED выгружает проекцию заново', async () => {
    const db = await openDatabaseForTest();
    await upsertMany(db.driver, [note(1)]);

    const transport = createTransport([
      () => workspacesPageFor(personalWorkspace()),
      () => notesPage(25),
      () => notesPage(25),
    ]);
    const refresher = await makeRefresher(transport, db);
    const trigger = createSessionTrigger(refresher);
    const session: Session = { state: 'DEGRADED', epoch: 0 };

    await trigger.notify(session);
    expect(transport.requests).toHaveLength(0);
    // Восстановление из кэша уже подняло версию: список обязан перечитать строки.
    const revisionBeforeRefresh = refresher.getSnapshot().revision;
    expect(revisionBeforeRefresh).toBeGreaterThan(0);

    session.state = 'AUTHENTICATED';
    await trigger.notify(session);

    // Workspace уже известен из кэша, поэтому личный workspace заново не
    // резолвится; `GET /workspaces` здесь один раз и ради имён папок: офлайн-старт
    // не мог их собрать, а без справочника корзина не подпишет строки (v8).
    expect(transport.requests.map((request) => request.url)).toEqual([workspacesUrl, notesUrl]);
    expect(await count(db.driver, WORKSPACE_ID)).toBe(25);

    const snapshot = refresher.getSnapshot();
    expect(snapshot.workspaceId).toBe(WORKSPACE_ID);
    expect(snapshot.appliedRows).toBe(25);
    // Новая версия — новый повод перечитать список.
    expect(snapshot.revision).toBeGreaterThan(revisionBeforeRefresh);

    // Второй включённый проход имена уже не запрашивает: справочник собран в этой сессии.
    await trigger.notify(session);
    expect(
      transport.requests.map((request) => request.url).filter((url) => url === workspacesUrl),
    ).toHaveLength(1);
  });
});

describe('смена аккаунта в одном процессе (AD-37, дефект приёмки E2)', () => {
  it('A(25) → logout → B(25): проекция B и ни одного запроса по workspace A', async () => {
    const db = await openDatabaseForTest();
    const transport = createTransport([
      () => workspacesPageFor(personalWorkspace()),
      () => notesPageFor(WORKSPACE_ID, 25),
      () => workspacesPageFor(personalWorkspaceB()),
      () => notesPageFor(WORKSPACE_B_ID, 25),
    ]);
    const refresher = await makeRefresher(transport, db);
    const session: Session = { state: 'AUTHENTICATED', epoch: 0 };

    // Вход аккаунтом A: 25 строк в проекции.
    await refresher.refresh({ enabled: true, getEpoch: () => session.epoch });
    expect(await count(db.driver, WORKSPACE_ID)).toBe(25);

    // Явный выход: поколение растёт, база чистится (`signOut` в E2-S2).
    // Сброс снаружи намеренно НЕ вызывается: экран списка на `LOGGED_OUT` уже
    // размонтирован gate'ом, и это ровно те условия, в которых жил дефект.
    session.state = 'LOGGED_OUT';
    session.epoch += 1;
    await wipeSessionData(db);
    expect(await count(db.driver, WORKSPACE_ID)).toBe(0);

    // Вход аккаунтом B в том же процессе, без перезапуска приложения.
    session.state = 'AUTHENTICATED';
    await refresher.refresh({ enabled: true, getEpoch: () => session.epoch });

    const urls = transport.requests.map((request) => request.url);
    expect(urls).toHaveLength(4);
    // Второй вход начинается с резолва своего workspace, а не с заметок чужого.
    expect(urls[2]).toBe(workspacesUrl);
    expect(urls[3]).toBe(notesBUrl);
    expect(urls.slice(2).some((url) => url.includes(WORKSPACE_ID))).toBe(false);

    const snapshot = refresher.getSnapshot();
    expect(snapshot.workspaceId).toBe(WORKSPACE_B_ID);
    expect(snapshot.phase).toBe('ready');
    expect(snapshot.error).toBeNull();
    expect(snapshot.appliedRows).toBe(25);

    // Список B читается тем же путём, что у экрана.
    expect(await count(db.driver, WORKSPACE_ID)).toBe(0);
    const firstPage = await listByWorkspace(db.driver, WORKSPACE_B_ID, { limit: 50 });
    expect(firstPage.rows).toHaveLength(25);
    expect(firstPage.rows.every((row) => row.workspaceId === WORKSPACE_B_ID)).toBe(true);
  });

  it('страница, пришедшая после logout, отбрасывается и workspace не воскресает', async () => {
    const db = await openDatabaseForTest();
    const lateNotes = deferred<HttpResponse>();
    const transport = createTransport([
      () => workspacesPageFor(personalWorkspace()),
      () => lateNotes.promise,
    ]);
    const refresher = await makeRefresher(transport, db);
    const session: Session = { state: 'AUTHENTICATED', epoch: 0 };

    const pending = refresher.refresh({ enabled: true, getEpoch: () => session.epoch });
    await waitFor(() => transport.requests.length === 2);

    // Logout до ответа транспорта: поколение сменилось, база очищена.
    session.state = 'LOGGED_OUT';
    session.epoch += 1;
    await wipeSessionData(db);

    lateNotes.resolve(notesPageFor(WORKSPACE_ID, 25));
    await pending;

    // Строки прошлой сессии не воскресли в очищенной базе (AD-36, AD-37).
    expect(await count(db.driver, WORKSPACE_ID)).toBe(0);

    // И сам workspace забыт: иначе следующий вход ушёл бы в чужой (дефект 404).
    const snapshot = refresher.getSnapshot();
    expect(snapshot.workspaceId).toBeNull();
    expect(snapshot.appliedRows).toBe(0);
    expect(snapshot.error).toBeNull();
  });

  it('после REJECTED (epoch не меняется) сброс снаружи перерезолвит workspace при входе', async () => {
    const db = await openDatabaseForTest();
    const transport = createTransport([
      () => workspacesPageFor(personalWorkspace()),
      () => notesPageFor(WORKSPACE_ID, 25),
      () => workspacesPageFor(personalWorkspaceB()),
      () => notesPageFor(WORKSPACE_B_ID, 25),
    ]);
    const refresher = await makeRefresher(transport, db);
    const session: Session = { state: 'AUTHENTICATED', epoch: 0 };

    await refresher.refresh({ enabled: true, getEpoch: () => session.epoch });
    expect(await count(db.driver, WORKSPACE_ID)).toBe(25);

    // Отзыв сессии сервером: `REJECTED` поколение не меняет (машина сессии),
    // поэтому единственный сброс здесь — наблюдатель уровня приложения.
    // `REJECTED` данные не чистит (AD-37): строки A остаются, но workspace
    // обязан быть перерезолвлен при следующем входе.
    session.state = 'REJECTED';
    expect(shouldResetProjection(session.state)).toBe(true);
    refresher.reset();

    session.state = 'AUTHENTICATED';
    await refresher.refresh({ enabled: true, getEpoch: () => session.epoch });

    expect(transport.requests.map((request) => request.url)).toEqual([
      workspacesUrl,
      notesUrl,
      workspacesUrl,
      notesBUrl,
    ]);
    expect(refresher.getSnapshot().workspaceId).toBe(WORKSPACE_B_ID);
    expect(await count(db.driver, WORKSPACE_B_ID)).toBe(25);
  });
});
