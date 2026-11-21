/**
 * Сквозной сценарий эпика E8 (E8-S7, AC1–AC4, AC7; AD-10, AD-11, AD-13, AD-30,
 * AD-32, AD-36, AD-38, AD-39, AD-44, AD-48).
 *
 * Что доказывается одним прогоном, а не шестью отдельными тестами:
 * 1. **Сценарий проходит целиком** — создать область, пригласить двух человек,
 *    принять приглашение вторым пользователем, увидеть область в его списке,
 *    открыть её папку и прочитать её заметки, переименовать, удалить (`202`,
 *    `DELETING`), пережить сагу и восстановить (`TOMBSTONED` → `200`).
 * 2. **Ни одной строки в outbox и ни одного лишнего запроса.** Каждый запрос ушёл
 *    ровно один раз; смоделированы только «сеть упала → тот же ключ и то же тело»
 *    и `401 → один refresh + одна переигровка»; `409 IDEMPOTENCY_KEY_REUSED`
 *    показан кодом и не повторён (AD-48).
 * 3. **Порядок AD-30 не изменён** — две сессии подряд, ровно один push и один pull
 *    за шаг, и открытие другой папки не сбрасывает курсор.
 * 4. **Данные не пострадали** — `COUNT(*)` и дайджест всех таблиц сессии совпадают
 *    до/после сценария области, личные заметки те же, `outbox` пуст,
 *    `access_revocations` пуст, барьер не поднимался (AD-32).
 * 5. **Conformance исполняется** на клиентских путях: `duringDeleting` из
 *    `contracts/fixtures.yaml:95–109` (`CONFLICT`, `WORKSPACE_DELETION_IN_PROGRESS`,
 *    `ownerGetStatus: ALLOWED`) и `afterTombstoned.ownerRestore: ALLOWED`.
 *
 * Числа печатаются одной строкой `[E8] {…}` (AD-39): только счётчики, коды,
 * количества и время. Ни email, ни токена, ни имени области, ни текста заметки,
 * ни тел запросов.
 *
 * Пять повторов — не «на всякий случай»: геометрия прогона обязана совпасть, а
 * время — единственное число, которое гуляет (как в § `[E6]`/§ `[E7]`).
 */

import { afterEach, describe, expect, it } from 'vitest';

import { resetFenceForTests } from '@/shared/lib/content';
import { SYNC_SESSION_PHASES, selectPersonalWorkspace } from '@/shared/lib/sync';

import { createNotesList } from '@/entities/note/model/notesListState';
import { createAcceptInvitationController } from '@/entities/workspace/model/useAcceptInvitation';
import { createWorkspaceCreateController } from '@/entities/workspace/model/useCreateWorkspace';
import { createWorkspaceListController } from '@/entities/workspace/model/useWorkspaceList';
import { createWorkspaceInvitationsController } from '@/entities/workspace/model/useWorkspaceInvitations';
import { createWorkspaceSettingsController } from '@/entities/workspace/model/useWorkspaceSettings';
import { buildWorkspaceListState } from '@/entities/workspace/model/workspaceListState';
import {
  describeWorkspaceSettingsFailure,
  WORKSPACE_SETTINGS_REASONS,
} from '@/entities/workspace/model/workspaceSettingsState';
import {
  folderFromRouteParams,
  resolveNotesScopeId,
} from '@/pages/notes-list/model/folderRoute';
import { resolveNotesFolderBadge } from '@/pages/notes-list/model/screenState';

import {
  API_ORIGIN,
  CHECKLIST_NOTE_ID,
  EMAIL_B,
  EMAIL_PENDING,
  INVITATION_B_ID,
  INVITATION_PENDING_ID,
  INVITE_TOKEN_B,
  INVITE_TOKEN_PENDING,
  idSequence,
  invitationBody,
  jsonStep,
  KEY_CREATE,
  KEY_INVITE_B,
  KEY_INVITE_PENDING,
  KEY_REJECTED_INTENT,
  KEY_RESTORE,
  KEY_RESTORE_DURING_SAGA,
  noteUpsertChange,
  openEpic8Scenario,
  PERSONAL_ID,
  pageOf,
  problemStep,
  RENAMED_NAME,
  REJECTED_INTENT_ID,
  REJECTED_NAME,
  SECOND_NOTE_ID,
  SHARED_NOTE_ID,
  SHARED_WORKSPACE_ID,
  TEXT_NOTE_ID,
  TOKEN_A,
  TOKEN_B,
  workspaceBody,
  workspaceUpsertChange,
  type Epic8Scenario,
  type TableSnapshot,
} from './support';

/** Сколько раз сценарий повторяется для медианы времени (как § `[E6]`). */
const REPEATS = 5;

/** Снимок таблиц до/после: сравнение по строкам, а не «на глаз» (AC4). */
interface TableDelta {
  readonly added: number;
  readonly removed: number;
  readonly changed: number;
}

/** Числа прогона: только счётчики, коды и время (AD-39). */
interface ScenarioNumbers {
  readonly users: number;
  readonly sessions: number;
  readonly snapshotPages: number;
  readonly pushBatches: number;
  readonly pullPages: number;
  readonly tickets: number;
  readonly compactions: number;
  readonly compacted: number;
  readonly requests: Readonly<Record<string, number>>;
  readonly codes: Readonly<Record<string, number>>;
  readonly idempotencyKeys: number;
  readonly keyedRequests: number;
  readonly listPages: number;
  readonly workspaceReads: number;
  readonly refreshes: number;
  readonly purges: number;
  readonly rows: Readonly<Record<string, number>>;
  readonly durationMs: number;
}

let scenario: Epic8Scenario | undefined;

afterEach(async () => {
  await scenario?.close();
  scenario = undefined;
  resetFenceForTests();
});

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

/** Абсолютный URL сценария: путь сравнивается целиком, а не по кускам. */
function api(path: string): string {
  return `${API_ORIGIN}${path}`;
}

/** Разница двух снимков таблиц: сколько строк добавлено, убрано и изменено. */
function compareTables(
  before: readonly TableSnapshot[],
  after: readonly TableSnapshot[],
): Readonly<Record<string, TableDelta>> {
  const deltas: Record<string, TableDelta> = {};

  for (const [index, table] of before.entries()) {
    const next = after[index];

    deltas[table.table] = {
      added: Math.max(0, (next?.count ?? 0) - table.count),
      removed: Math.max(0, table.count - (next?.count ?? 0)),
      changed: table.digest === next?.digest ? 0 : 1,
    };
  }

  return deltas;
}

/** Число строк таблицы по имени из константы (не из пользовательских данных). */
async function readRows(
  s: Epic8Scenario,
  sql: string,
  params: readonly (string | number)[] = [],
): Promise<readonly Readonly<Record<string, unknown>>[]> {
  return s.db.driver.getAll<Readonly<Record<string, unknown>>>(sql, params);
}

/** Один прогон сценария: все шаги AC1 и утверждение на каждом шаге. */
async function runScenarioOnce(): Promise<ScenarioNumbers> {
  const startedAt = performance.now();
  const s = await openEpic8Scenario();

  scenario = s;

  const calls = s.recorder.calls;

  /** Сколько сессий AD-30 прошло: счётчик, а не догадка. */
  const totals = { sessions: 0, snapshotPages: 0, pushBatches: 0, pullPages: 0, tickets: 0, compactions: 0 };

  /**
   * Один прогон сессии с проверкой формы результата.
   *
   * `initial` — единственный прогон без курсора: только он несёт шаг
   * `pull-initial-snapshot` (AD-30).
   */
  async function runPhase(initial = false): Promise<void> {
    const traceBefore = s.trace.length;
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

    // Порядок и единственность: ровно один push и ни одного перекрытия шагов.
    expect(trace.filter((entry) => entry === 'push')).toHaveLength(1);
    expect(trace[0]).toBe(initial ? 'pull' : 'push');
    expect(trace.at(-1)).toBe('compaction');
    expect(result.pushedCommands).toBe(0);
  }

  // --- Сессия 1: initial snapshot личной области, пустой push, компакция по DV
  s.script(
    pageOf({
      cursor: 'cursor-e8-1',
      snapshot: true,
      changes: [
        workspaceUpsertChange({ changeId: 'ch-e8-ws-personal', workspaceId: PERSONAL_ID }),
        noteUpsertChange({
          changeId: 'ch-e8-note-text-1',
          noteId: TEXT_NOTE_ID,
          version: 1,
          workspaceId: PERSONAL_ID,
        }),
        noteUpsertChange({
          changeId: 'ch-e8-note-second-1',
          noteId: SECOND_NOTE_ID,
          version: 1,
          workspaceId: PERSONAL_ID,
        }),
        noteUpsertChange({
          changeId: 'ch-e8-note-checklist-1',
          noteId: CHECKLIST_NOTE_ID,
          version: 1,
          workspaceId: PERSONAL_ID,
          extra: { type: 'CHECKLIST' },
        }),
      ],
    }),
    pageOf({ cursor: 'cursor-e8-2', changes: [] }),
  );

  await runPhase(true);

  // Проекция: три личные заметки; расписаний и occurrence нет (это не E7).
  expect(await s.countPersonalNotes()).toBe(3);
  expect(await s.countOutbox()).toBe(0);
  expect(await s.countAccessRevocations()).toBe(0);

  // Компакция — по DV этого прогона: структуры ушли, носитель delete set остался.
  expect(s.compactions).toHaveLength(1);
  const firstCompaction = s.compactions[0]!;

  expect(firstCompaction.compacted).toBe(true);
  expect(firstCompaction.coveredUpdates).toBe(1);
  expect(firstCompaction.deleteSetRowSeq).toBe(s.seed.deleteSetSeq);

  const tailAfterCompaction = await readRows(
    s,
    'SELECT seq, acked FROM yjs_updates WHERE note_id = ? ORDER BY seq ASC',
    [CHECKLIST_NOTE_ID],
  );

  expect(tailAfterCompaction).toHaveLength(1);
  expect(tailAfterCompaction[0]?.acked).toBe(0);

  const cursorBeforeSwitch = await s.readCursor();

  expect(cursorBeforeSwitch.cursor).toBe('cursor-e8-2');

  // Снимок «до сценария области»: с него считается «данные не пострадали» (AC4).
  const beforeTables = await s.snapshot();
  const personalDigestBefore = await s.digestPersonalNotes();

  // --- Шаг 1: создание области. Сначала сервер отвечает 409 на повтор ключа
  const createController = createWorkspaceCreateController({
    create: (input) => s.a.operations.createWorkspace(input),
    ulid: idSequence([REJECTED_INTENT_ID, KEY_REJECTED_INTENT, SHARED_WORKSPACE_ID, KEY_CREATE]),
  });

  createController.setName(REJECTED_NAME);
  s.script(problemStep(409, 'IDEMPOTENCY_KEY_REUSED'));

  const requestsBeforeRejected = calls.length;
  await createController.submit(true);

  const rejectedView = createController.getView();

  expect(rejectedView.phase).toBe('failed');
  expect(rejectedView.errorCode).toBe('IDEMPOTENCY_KEY_REUSED');
  expect(rejectedView.repeatable).toBe(false);
  expect(rejectedView.createdRevision).toBe(0);
  // Второго запроса не последовало: код показан, а не обойдён (AC2, AD-38).
  expect(calls).toHaveLength(requestsBeforeRejected + 1);

  const rejectedCreate = calls[requestsBeforeRejected]!;

  expect(rejectedCreate.method).toBe('POST');
  expect(rejectedCreate.url).toBe(api('/workspaces'));
  expect(rejectedCreate.headers['Idempotency-Key']).toBe(KEY_REJECTED_INTENT);
  expect(JSON.parse(rejectedCreate.body ?? '{}')).toEqual({
    id: REJECTED_INTENT_ID,
    name: REJECTED_NAME,
  });

  // Новое имя — новое намерение; сеть «моргнула», повтор идёт тем же ключом и телом.
  createController.setName(RENAMED_NAME);
  s.script({ fail: 'network' });

  const requestsBeforeBlip = calls.length;
  await createController.submit(true);

  expect(createController.getView().errorCode).toBe('NETWORK');
  expect(createController.getView().repeatable).toBe(true);

  s.script(jsonStep(201, workspaceBody({ lifecycle: 'READY', version: 1, name: RENAMED_NAME })));
  await createController.submit(true);

  expect(createController.getView().phase).toBe('created');
  expect(createController.getView().createdRevision).toBe(1);

  const [blipAttempt, retryAttempt] = calls.slice(requestsBeforeBlip);

  expect(blipAttempt?.status).toBe(0);
  expect(retryAttempt?.status).toBe(201);
  // Повтор — тот же ключ и те же байты; второй строки в очереди не появляется.
  expect(retryAttempt?.body).toBe(blipAttempt?.body);
  expect(retryAttempt?.headers['Idempotency-Key']).toBe(blipAttempt?.headers['Idempotency-Key']);
  expect(retryAttempt?.headers['Idempotency-Key']).toBe(KEY_CREATE);
  expect(await s.countOutbox()).toBe(0);

  // --- Шаги 2–3: приглашения. Второе создание проходит через 401 → refresh → replay
  const invitations = createWorkspaceInvitationsController(SHARED_WORKSPACE_ID, {
    load: (workspaceId) => s.a.invitations.listInvitations(workspaceId),
    create: (input) => s.a.invitations.createInvitation(input),
    revoke: (input) => s.a.invitations.revokeInvitation(input),
    ulid: idSequence([KEY_INVITE_B, KEY_INVITE_PENDING]),
  });

  invitations.setEmail(EMAIL_B);
  s.script(
    jsonStep(201, invitationBody({ id: INVITATION_B_ID, email: EMAIL_B })),
    jsonStep(200, { items: [invitationBody({ id: INVITATION_B_ID, email: EMAIL_B })] }),
  );

  const requestsBeforeInvite = calls.length;
  await invitations.submit(true);

  expect(invitations.getView().rows).toHaveLength(1);
  expect(invitations.getView().rows[0]?.revocable).toBe(true);

  const createInvitation = calls[requestsBeforeInvite]!;

  expect(createInvitation.method).toBe('POST');
  expect(createInvitation.url).toBe(api(`/workspaces/${SHARED_WORKSPACE_ID}/invitations`));
  expect(createInvitation.headers['Idempotency-Key']).toBe(KEY_INVITE_B);
  // Тело — ровно `{email}`: ни токена, ни роли, ни области.
  expect(JSON.parse(createInvitation.body ?? '{}')).toEqual({ email: EMAIL_B });
  // И email не уехал ни в URL, ни в заголовки (AD-39).
  expect(createInvitation.url).not.toContain(EMAIL_B);
  expect(JSON.stringify(createInvitation.headers)).not.toContain(EMAIL_B);

  invitations.setEmail(EMAIL_PENDING);
  s.script(
    problemStep(401, 'UNAUTHORIZED'),
    jsonStep(201, invitationBody({ id: INVITATION_PENDING_ID, email: EMAIL_PENDING })),
    jsonStep(200, {
      items: [
        invitationBody({ id: INVITATION_B_ID, email: EMAIL_B }),
        invitationBody({ id: INVITATION_PENDING_ID, email: EMAIL_PENDING }),
      ],
    }),
  );

  const requestsBeforeRefresh = calls.length;
  await invitations.submit(true);

  expect(s.a.refreshCalls()).toBe(1);

  const [unauthorized, replay] = calls.slice(requestsBeforeRefresh);

  expect(unauthorized?.status).toBe(401);
  expect(replay?.status).toBe(201);
  // Одна переигровка с тем же ключом и тем же телом (AD-36).
  expect(replay?.body).toBe(unauthorized?.body);
  expect(replay?.headers['Idempotency-Key']).toBe(unauthorized?.headers['Idempotency-Key']);
  expect(invitations.getView().rows).toHaveLength(2);
  expect(invitations.getView().deletionInProgress).toBe(false);

  // --- Шаг 4: приём приглашения пользователем B (`200`, тело `{token}`)
  const accept = createAcceptInvitationController(
    { accept: (input) => s.b.accept.acceptInvitation(input) },
    INVITE_TOKEN_B,
  );

  s.script(
    jsonStep(
      200,
      workspaceBody({ lifecycle: 'READY', version: 1, name: RENAMED_NAME, role: 'MEMBER' }),
    ),
  );

  const requestsBeforeAccept = calls.length;
  await accept.submit(true);

  const acceptView = accept.getView();

  expect(acceptView.phase).toBe('accepted');
  expect(acceptView.accepted?.workspaceId).toBe(SHARED_WORKSPACE_ID);
  expect(acceptView.accepted?.role).toBe('MEMBER');
  expect(acceptView.accepted?.roleSupported).toBe(true);
  // Секрет израсходован: после ответа токена в состоянии нет (AD-13).
  expect(acceptView.token).toBe('');

  const acceptCall = calls[requestsBeforeAccept]!;

  expect(acceptCall.method).toBe('POST');
  expect(acceptCall.url).toBe(api('/invitations/accept'));
  expect(acceptCall.headers['Idempotency-Key']).toBeUndefined();
  expect(JSON.parse(acceptCall.body ?? '{}')).toEqual({ token: INVITE_TOKEN_B });
  // Токен ушёл только телом: ни в URL, ни в заголовках его нет.
  expect(acceptCall.url).not.toContain(INVITE_TOKEN_B);
  expect(JSON.stringify(acceptCall.headers)).not.toContain(INVITE_TOKEN_B);
  expect(JSON.stringify(acceptView)).not.toContain(INVITE_TOKEN_B);

  // --- Шаг 5: `GET /workspaces` пользователя B содержит созданную область
  const listController = createWorkspaceListController({
    load: () => s.b.operations.listWorkspaces(),
  });

  s.script(
    jsonStep(200, {
      items: [
        workspaceBody({
          id: PERSONAL_ID,
          kind: 'PERSONAL',
          name: 'Мои заметки',
          role: 'OWNER',
          version: 1,
        }),
        workspaceBody({ lifecycle: 'READY', version: 1, name: RENAMED_NAME, role: 'MEMBER' }),
      ],
      nextCursor: null,
    }),
  );

  const requestsBeforeList = calls.length;
  await listController.open();

  const listView = listController.getView();

  expect(listView.phase).toBe('ready');
  expect(listView.count).toBe(2);
  expect(listView.shared).toHaveLength(1);
  expect(listView.rows.map((row) => row.id)).toEqual([PERSONAL_ID, SHARED_WORKSPACE_ID]);
  // Роль — из `Workspace`, а не додумана: B здесь `MEMBER`, и прав владельца нет.
  expect(listView.rows[1]?.role).toBe('member');
  expect(listView.rows[1]?.capabilities.canInvite).toBe(false);
  expect(listView.rows[0]?.capabilities.canRename).toBe(false);

  const listCall = calls[requestsBeforeList]!;

  expect(listCall.method).toBe('GET');
  expect(listCall.url).toBe(api('/workspaces?limit=100'));
  // Токен B — только заголовком, и запрос ушёл один раз: `nextCursor: null`.
  expect(listCall.headers['Authorization']).toBe(`Bearer ${TOKEN_B}`);
  expect(calls.slice(requestsBeforeList)).toHaveLength(1);

  // --- Шаги 6–7: папка открывается маршрутом, а не выбором области
  // (E8-S7): скоуп приходит из пути `/workspace/<id>/notes`, поэтому «первой
  // подходящей» области не существует по построению. Папка строится из уже
  // проверенной строки списка теми же чистыми функциями, что и на экране, а не
  // собирается руками.
  const sharedRow = listView.rows.find((row) => row.id === SHARED_WORKSPACE_ID);

  expect(sharedRow).toBeDefined();

  const folder = folderFromRouteParams({
    pathname: `/workspace/${sharedRow?.id ?? ''}/notes`,
    name: sharedRow?.name,
    kind: sharedRow?.kind === 'personal' ? 'PERSONAL' : 'SHARED',
  });

  expect(folder?.id).toBe(SHARED_WORKSPACE_ID);
  expect(folder?.kind).toBe('SHARED');

  const folderScopeId = resolveNotesScopeId({
    folderId: folder?.id ?? null,
    personalWorkspaceId: PERSONAL_ID,
    mode: 'list',
  });

  expect(folderScopeId).toBe(SHARED_WORKSPACE_ID);

  // Подпись шапки — имя строки списка, а не выдуманное значение.
  const folderBadge = resolveNotesFolderBadge({
    directoryName: null,
    routeName: folder?.name ?? null,
    kind: folder?.kind ?? null,
  });

  expect(folderBadge.visible).toBe(true);
  expect(folderBadge.label).toBe(sharedRow?.name);

  const notesInShared = createNotesList(
    { workspaceId: folderScopeId ?? '', mode: 'list' },
    async () => s.db,
  );

  try {
    await notesInShared.loadFirst();

    // Новая область пока пуста на устройстве: заметок её нет до следующего pull.
    expect(notesInShared.getState().rows).toHaveLength(0);
  } finally {
    notesInShared.dispose();
  }

  // Смена папки — фильтр чтения: курсор, очередь и строки не тронуты (AD-24, AD-36).
  expect(await s.readCursor()).toEqual(cursorBeforeSwitch);
  expect(await s.countOutbox()).toBe(0);
  expect(await s.countPersonalNotes()).toBe(3);

  // --- Сессия 2: следующий pull идёт с того же курсора, что и до открытия папки
  s.script(
    pageOf({
      cursor: 'cursor-e8-3',
      changes: [
        noteUpsertChange({
          changeId: 'ch-e8-note-shared-1',
          noteId: SHARED_NOTE_ID,
          version: 1,
          workspaceId: SHARED_WORKSPACE_ID,
        }),
      ],
    }),
  );

  const requestsBeforeSecondSession = calls.length;
  await runPhase();

  const secondSessionPull = calls[requestsBeforeSecondSession]!;

  expect(secondSessionPull.url).toContain('/sync/pull');
  expect(secondSessionPull.url).toContain(`cursor=${cursorBeforeSwitch.cursor ?? ''}`);
  expect(s.compactions).toHaveLength(2);
  expect(s.compactions[1]?.compacted).toBe(false);

  // Теперь заметка общей области видна её фильтром, а личные строки не тронуты.
  const notesAfterPull = createNotesList(
    { workspaceId: SHARED_WORKSPACE_ID, mode: 'list' },
    async () => s.db,
  );

  try {
    await notesAfterPull.loadFirst();

    expect(notesAfterPull.getState().rows.map((row) => row.id)).toEqual([SHARED_NOTE_ID]);
  } finally {
    notesAfterPull.dispose();
  }

  expect(await s.countPersonalNotes()).toBe(3);

  // Снимок «после pull, до жизненного цикла области»: база сравнения AC4.
  const midTables = await s.snapshot();
  const personalDigestMid = await s.digestPersonalNotes();
  const cursorMid = await s.readCursor();

  // Pull добавил ровно одну строку `notes` и ничего больше — это не E8-операция.
  const pullDelta = compareTables(beforeTables, midTables);

  // Pull двигает ровно две вещи: добавляет пришедшую заметку и сохраняет новый
  // курсор. Всё остальное он не трогает — и это проверяется по таблицам, а не по
  // обещанию (AD-30, AD-32).
  expect(pullDelta['notes']).toEqual({ added: 1, removed: 0, changed: 1 });
  expect(pullDelta['sync_state']).toEqual({ added: 0, removed: 0, changed: 1 });
  for (const [table, delta] of Object.entries(pullDelta)) {
    if (table === 'notes' || table === 'sync_state') continue;
    expect(delta, `${table} не должен меняться от pull'а заметки`).toEqual({
      added: 0,
      removed: 0,
      changed: 0,
    });
  }

  // --- Шаг 8: переименование (`PATCH`, merge-patch, `version` из ответа)
  const settings = createWorkspaceSettingsController(SHARED_WORKSPACE_ID, {
    load: (workspaceId) => s.a.lifecycle.getWorkspace(workspaceId),
    rename: (input) => s.a.lifecycle.renameWorkspace(input),
    remove: (input) => s.a.lifecycle.deleteWorkspace(input),
    restore: (input) => s.a.lifecycle.restoreWorkspace(input),
    ulid: idSequence([KEY_RESTORE]),
  });

  s.script(jsonStep(200, workspaceBody({ lifecycle: 'READY', version: 1, name: RENAMED_NAME })));
  await settings.open();

  expect(settings.getView().phase).toBe('ready');
  expect(settings.getView().version).toBe(1);
  expect(settings.getView().actions.canRename).toBe(true);
  expect(settings.getView().actions.canDelete).toBe(true);
  expect(settings.getView().actions.canRestore).toBe(false);
  expect(settings.getView().actions.restoreBlockedReason).toBe(
    WORKSPACE_SETTINGS_REASONS.notTombstoned,
  );

  s.script(jsonStep(200, workspaceBody({ lifecycle: 'READY', version: 2, name: RENAMED_NAME })));

  const requestsBeforeRename = calls.length;
  await settings.rename(RENAMED_NAME, true);

  expect(settings.getView().version).toBe(2);
  expect(settings.getView().workspace?.name).toBe(RENAMED_NAME);

  const renameCall = calls[requestsBeforeRename]!;

  expect(renameCall.method).toBe('PATCH');
  expect(renameCall.url).toBe(api(`/workspaces/${SHARED_WORKSPACE_ID}`));
  expect(renameCall.headers['Content-Type']).toBe('application/merge-patch+json');
  // Ключа идемпотентности у `PATCH` нет: контракт его не объявляет.
  expect(renameCall.headers['Idempotency-Key']).toBeUndefined();
  expect(JSON.parse(renameCall.body ?? '{}')).toEqual({ name: RENAMED_NAME, version: 1 });

  // --- Шаг 9: удаление — сага `202`, `lifecycle` из тела ответа
  s.script(jsonStep(202, workspaceBody({ lifecycle: 'DELETING', version: 3, name: RENAMED_NAME })));

  const requestsBeforeDelete = calls.length;
  await settings.remove(true);

  const deletingView = settings.getView();

  expect(deletingView.phase).toBe('deleting');
  expect(deletingView.lifecycle).toBe('DELETING');
  expect(deletingView.actions.canRename).toBe(false);
  expect(deletingView.actions.canDelete).toBe(false);
  expect(deletingView.actions.canRestore).toBe(false);
  expect(deletingView.actions.restoreBlockedReason).toBe(
    WORKSPACE_SETTINGS_REASONS.deletingRestore,
  );

  const deleteCall = calls[requestsBeforeDelete]!;

  expect(deleteCall.method).toBe('DELETE');
  expect(deleteCall.url).toBe(
    api(`/workspaces/${SHARED_WORKSPACE_ID}?version=2`),
  );
  expect(deleteCall.body).toBeUndefined();
  expect(deleteCall.headers['Idempotency-Key']).toBeUndefined();

  // --- Шаг 10: `GET` во время саги (`ownerGetStatus: ALLOWED`)
  s.script(jsonStep(200, workspaceBody({ lifecycle: 'DELETING', version: 3, name: RENAMED_NAME })));

  const duringSaga = await s.a.lifecycle.getWorkspace(SHARED_WORKSPACE_ID);

  expect(duringSaga.applied).toBe(true);
  if (duringSaga.applied) {
    expect(duringSaga.workspace.lifecycle).toBe('DELETING');
    expect(duringSaga.workspace.version).toBe(3);
  }

  // --- Шаг 11: второй клиент со старой версией получает `409 CONFLICT`
  const staleSettings = createWorkspaceSettingsController(SHARED_WORKSPACE_ID, {
    load: (workspaceId) => s.a.lifecycle.getWorkspace(workspaceId),
    rename: (input) => s.a.lifecycle.renameWorkspace(input),
    remove: (input) => s.a.lifecycle.deleteWorkspace(input),
    restore: (input) => s.a.lifecycle.restoreWorkspace(input),
    ulid: idSequence([KEY_RESTORE]),
  });

  s.script(jsonStep(200, workspaceBody({ lifecycle: 'READY', version: 2, name: RENAMED_NAME })));
  await staleSettings.open();

  expect(staleSettings.getView().version).toBe(2);

  // Конфликт версии: ответ 409, затем перечитывание — второго `PATCH` нет.
  s.script(
    problemStep(409, 'CONFLICT'),
    jsonStep(200, workspaceBody({ lifecycle: 'DELETING', version: 3, name: RENAMED_NAME })),
  );

  const requestsBeforeConflict = calls.length;
  await staleSettings.rename(RENAMED_NAME, true);

  expect(staleSettings.getView().conflict).toBe(true);
  expect(staleSettings.getView().phase).toBe('deleting');
  expect(staleSettings.getView().version).toBe(3);
  expect(
    calls.slice(requestsBeforeConflict).filter((call) => call.method === 'PATCH'),
  ).toHaveLength(1);

  // --- Шаг 12: во время саги приглашения заморожены — код дословно (fixtures.yaml)
  const sagaInvitations = createWorkspaceInvitationsController(SHARED_WORKSPACE_ID, {
    load: (workspaceId) => s.a.invitations.listInvitations(workspaceId),
    create: (input) => s.a.invitations.createInvitation(input),
    revoke: (input) => s.a.invitations.revokeInvitation(input),
    ulid: idSequence([KEY_INVITE_PENDING]),
  });

  s.script(
    jsonStep(200, {
      items: [
        invitationBody({ id: INVITATION_B_ID, email: EMAIL_B, status: 'ACCEPTED' }),
        invitationBody({ id: INVITATION_PENDING_ID, email: EMAIL_PENDING }),
      ],
    }),
  );
  await sagaInvitations.open();

  expect(sagaInvitations.getView().rows).toHaveLength(2);

  sagaInvitations.setEmail(EMAIL_PENDING);
  s.script(problemStep(409, 'WORKSPACE_DELETION_IN_PROGRESS'));

  const requestsBeforeBlockedInvite = calls.length;
  await sagaInvitations.submit(true);

  const blockedCreate = sagaInvitations.getView();

  // Код сервера дословно: клиент его не маппит (AD-38).
  expect(blockedCreate.failure?.code).toBe('WORKSPACE_DELETION_IN_PROGRESS');
  expect(blockedCreate.deletionInProgress).toBe(true);
  expect(calls).toHaveLength(requestsBeforeBlockedInvite + 1);
  // Узнав про сагу, экран больше не предлагает приглашение — и не отправляет.
  expect(blockedCreate.rows.every((row) => !row.revocable)).toBe(true);
  expect(blockedCreate.canSubmit).toBe(false);

  const requestsBeforeSecondInvite = calls.length;
  await sagaInvitations.submit(true);

  expect(sagaInvitations.getView().failure?.code).toBe('BLOCKED');
  expect(calls).toHaveLength(requestsBeforeSecondInvite);

  // Второй экран открыт уже во время саги: он ещё не знает про `409` и отзывает
  // приглашение — сервер отвечает тем же кодом, и теперь знает и он (AC7).
  const sagaRevoke = createWorkspaceInvitationsController(SHARED_WORKSPACE_ID, {
    load: (workspaceId) => s.a.invitations.listInvitations(workspaceId),
    create: (input) => s.a.invitations.createInvitation(input),
    revoke: (input) => s.a.invitations.revokeInvitation(input),
    ulid: idSequence([KEY_INVITE_PENDING]),
  });

  s.script(
    jsonStep(200, {
      items: [
        invitationBody({ id: INVITATION_B_ID, email: EMAIL_B, status: 'ACCEPTED' }),
        invitationBody({ id: INVITATION_PENDING_ID, email: EMAIL_PENDING }),
      ],
    }),
  );
  await sagaRevoke.open();

  expect(sagaRevoke.getView().rows.find((row) => row.invitationId === INVITATION_PENDING_ID)?.revocable).toBe(true);

  s.script(problemStep(409, 'WORKSPACE_DELETION_IN_PROGRESS'));

  const requestsBeforeBlockedRevoke = calls.length;
  await sagaRevoke.revoke(INVITATION_PENDING_ID, true);

  expect(sagaRevoke.getView().failure?.code).toBe('WORKSPACE_DELETION_IN_PROGRESS');
  expect(sagaRevoke.getView().deletionInProgress).toBe(true);
  expect(calls).toHaveLength(requestsBeforeBlockedRevoke + 1);

  const blockedRevoke = calls[requestsBeforeBlockedRevoke]!;

  expect(blockedRevoke.method).toBe('DELETE');
  expect(blockedRevoke.url).toBe(
    api(`/workspaces/${SHARED_WORKSPACE_ID}/invitations/${INVITATION_PENDING_ID}`),
  );
  expect(blockedRevoke.body).toBeUndefined();
  expect(blockedRevoke.headers['Idempotency-Key']).toBeUndefined();

  // --- Шаг 13: B пробует принять приглашение во время саги — `409`
  const sagaAccept = createAcceptInvitationController(
    { accept: (input) => s.b.accept.acceptInvitation(input) },
    INVITE_TOKEN_PENDING,
  );

  s.script(problemStep(409, 'WORKSPACE_DELETION_IN_PROGRESS'));
  await sagaAccept.submit(true);

  const sagaAcceptView = sagaAccept.getView();

  expect(sagaAcceptView.phase).toBe('conflict');
  expect(sagaAcceptView.failure?.code).toBe('WORKSPACE_DELETION_IN_PROGRESS');
  expect(sagaAcceptView.token).toBe('');

  // --- Шаг 14: восстановление во время саги — `409`, классифицированный как сага.
  // Экран настроек такую попытку не отправит вовсе (`canRestore` ложно), поэтому
  // строка фикстуры исполняется клиентом: серверный код доходит дословно, а модель
  // классифицирует его как идущую сагу (AC7, AD-38).
  s.script(problemStep(409, 'WORKSPACE_DELETION_IN_PROGRESS'));

  const restoreDuringSaga = await s.a.lifecycle
    .restoreWorkspace({
      workspaceId: SHARED_WORKSPACE_ID,
      version: 3,
      idempotencyKey: KEY_RESTORE_DURING_SAGA,
    })
    .catch((error: unknown) => error);

  expect(describeWorkspaceSettingsFailure(restoreDuringSaga).kind).toBe('deletion-in-progress');
  expect(describeWorkspaceSettingsFailure(restoreDuringSaga).code).toBe(
    'WORKSPACE_DELETION_IN_PROGRESS',
  );

  // --- Шаг 15: `GET` после саги отдаёт `TOMBSTONED` — только он даёт восстановление
  s.script(jsonStep(200, workspaceBody({ lifecycle: 'TOMBSTONED', version: 4, name: RENAMED_NAME })));
  await staleSettings.refresh();

  const tombstonedView = staleSettings.getView();

  expect(tombstonedView.phase).toBe('tombstoned');
  expect(tombstonedView.lifecycle).toBe('TOMBSTONED');
  expect(tombstonedView.actions.canRestore).toBe(true);
  expect(tombstonedView.actions.canRename).toBe(false);
  expect(tombstonedView.actions.deleteBlockedReason).toBe(
    WORKSPACE_SETTINGS_REASONS.tombstonedDelete,
  );

  // --- Шаг 16: восстановление `200 READY` с ключом намерения и версией из `GET`
  s.script(jsonStep(200, workspaceBody({ lifecycle: 'READY', version: 5, name: RENAMED_NAME })));

  const requestsBeforeRestore = calls.length;
  await staleSettings.restore(true);

  const restoredView = staleSettings.getView();

  expect(restoredView.phase).toBe('ready');
  expect(restoredView.lifecycle).toBe('READY');
  expect(restoredView.version).toBe(5);
  expect(restoredView.workspace?.id).toBe(SHARED_WORKSPACE_ID);

  const restoreCall = calls[requestsBeforeRestore]!;

  expect(restoreCall.method).toBe('POST');
  expect(restoreCall.url).toBe(
    api(`/workspaces/${SHARED_WORKSPACE_ID}/restore`),
  );
  expect(restoreCall.headers['Idempotency-Key']).toBe(KEY_RESTORE);
  expect(JSON.parse(restoreCall.body ?? '{}')).toEqual({ version: 4 });

  // --- Шаг 17: неиспользованное приглашение отзывается после восстановления — `204`
  const cleanupInvitations = createWorkspaceInvitationsController(SHARED_WORKSPACE_ID, {
    load: (workspaceId) => s.a.invitations.listInvitations(workspaceId),
    create: (input) => s.a.invitations.createInvitation(input),
    revoke: (input) => s.a.invitations.revokeInvitation(input),
    ulid: idSequence([KEY_INVITE_PENDING]),
  });

  s.script(
    jsonStep(200, {
      items: [
        invitationBody({ id: INVITATION_B_ID, email: EMAIL_B, status: 'ACCEPTED' }),
        invitationBody({ id: INVITATION_PENDING_ID, email: EMAIL_PENDING }),
      ],
    }),
  );
  await cleanupInvitations.open();

  s.script(
    { status: 204, headers: {} },
    jsonStep(200, {
      items: [
        invitationBody({ id: INVITATION_B_ID, email: EMAIL_B, status: 'ACCEPTED' }),
        invitationBody({ id: INVITATION_PENDING_ID, email: EMAIL_PENDING, status: 'REVOKED' }),
      ],
    }),
  );

  const requestsBeforeRevoke = calls.length;
  await cleanupInvitations.revoke(INVITATION_PENDING_ID, true);

  const revokeCall = calls[requestsBeforeRevoke]!;

  expect(revokeCall.method).toBe('DELETE');
  expect(revokeCall.status).toBe(204);
  expect(revokeCall.body).toBeUndefined();
  expect(revokeCall.headers['Idempotency-Key']).toBeUndefined();
  // `204` без тела: список перечитывается запросом, а не патчится локально (AD-51).
  expect(calls.slice(requestsBeforeRevoke).filter((call) => call.method === 'GET')).toHaveLength(1);
  expect(cleanupInvitations.getView().rows.find((row) => row.invitationId === INVITATION_PENDING_ID)?.status).toBe('REVOKED');

  // --- Шаг 18: восстановленная область снова видна в списке с тем же `id`
  s.script(
    jsonStep(200, {
      items: [
        workspaceBody({
          id: PERSONAL_ID,
          kind: 'PERSONAL',
          name: 'Мои заметки',
          role: 'OWNER',
          version: 1,
        }),
        workspaceBody({ lifecycle: 'READY', version: 5, name: RENAMED_NAME, role: 'OWNER' }),
      ],
      nextCursor: null,
    }),
  );

  const finalList = await s.a.operations.listWorkspaces();

  expect(finalList.applied).toBe(true);
  if (!finalList.applied) throw new Error('final list must be applied');

  expect(finalList.list.pages).toBe(1);
  expect(finalList.list.items.map((workspace) => workspace.id)).toEqual([
    PERSONAL_ID,
    SHARED_WORKSPACE_ID,
  ]);

  // PERSONAL-инвариант: тот же резолв, тот же id, ни `MISSING`, ни `AMBIGUOUS`.
  const personal = selectPersonalWorkspace(finalList.list.items);

  expect(personal.id).toBe(PERSONAL_ID);
  expect(personal.kind).toBe('PERSONAL');

  const restoredRow = finalList.list.items.find(
    (workspace) => workspace.id === SHARED_WORKSPACE_ID,
  );

  expect(restoredRow?.lifecycle).toBe('READY');
  expect(restoredRow?.version).toBe(5);

  const finalListState = buildWorkspaceListState({
    loading: false,
    failure: null,
    items: finalList.list.items,
  });

  expect(finalListState.phase).toBe('ready');
  expect(finalListState.rows).toHaveLength(2);

  // --- Итог по данным: ни одна строка не изменилась от операций над областью
  const afterTables = await s.snapshot();

  expect(compareTables(midTables, afterTables)).toEqual(
    Object.fromEntries(
      midTables.map((table) => [table.table, { added: 0, removed: 0, changed: 0 }]),
    ),
  );
  expect(await s.digestPersonalNotes()).toBe(personalDigestMid);
  expect(personalDigestMid).toBe(personalDigestBefore);
  expect(await s.readCursor()).toEqual(cursorMid);
  expect(await s.countOutbox()).toBe(0);
  expect(await s.countAccessRevocations()).toBe(0);
  expect(s.purges()).toBe(0);
  expect(s.fenced()).toBe(0);
  expect(s.isFenced()).toBe(false);

  // Ни одной команды, ни одного push: workspace — не outbox (AD-18, AD-48).
  expect(calls.filter((call) => call.url.endsWith('/sync/push'))).toHaveLength(0);

  // AC2: «каждый запрос ушёл ровно один раз». Для мутаций это проверяется
  // буквально: тройка (метод, URL, тело) повторяется **только** там, где повтор
  // смоделирован, — обрыв сети на создании области и переигровка после `401`.
  // Ни один `PATCH`, `DELETE` или приём приглашения не ушёл вторым разом.
  const mutationTriples = new Map<string, number>();

  for (const call of calls.filter((entry) => entry.method !== 'GET')) {
    const key = `${call.method} ${call.url} ${call.body ?? ''}`;
    mutationTriples.set(key, (mutationTriples.get(key) ?? 0) + 1);
  }

  const repeatedMutations = [...mutationTriples.entries()].filter(([, count]) => count > 1);

  // Три повтора, и все три — объявленные: создание области (сеть упала → тот же
  // ключ и тело), приглашение (`401` → одна переигровка) и отзыв того же
  // приглашения после саги (жест пользователя по той же строке, без тела).
  expect(repeatedMutations).toHaveLength(3);
  expect(repeatedMutations.map(([key]) => key.split(' ')[0]).sort()).toEqual([
    'DELETE',
    'POST',
    'POST',
  ]);
  expect(repeatedMutations.every(([key]) => key.includes('/workspaces'))).toBe(true);

  expect(s.recorder.remaining).toBe(0);

  const observedCodes = tally(
    calls.map((call) => (call.status === 0 ? 'network' : String(call.status))),
  );
  // `410` печатается нулём, а не умалчивается: окно retention серверное, и этот
  // сценарий кончается успешным восстановлением, а не закрытым окном.
  const codes = { ...observedCodes, '410': observedCodes['410'] ?? 0 };
  const idempotencyKeys = new Set(
    calls
      .map((call) => call.headers['Idempotency-Key'])
      .filter((key): key is string => key !== undefined),
  );

  return {
    users: 2,
    sessions: totals.sessions,
    snapshotPages: totals.snapshotPages,
    pushBatches: totals.pushBatches,
    pullPages: totals.pullPages,
    tickets: totals.tickets,
    compactions: totals.compactions,
    compacted: s.compactions.filter((result) => result.compacted).length,
    requests: tally(calls.map((call) => call.method)),
    codes,
    idempotencyKeys: idempotencyKeys.size,
    keyedRequests: calls.filter((call) => call.headers['Idempotency-Key'] !== undefined).length,
    listPages: calls.filter(
      (call) => call.method === 'GET' && call.url.startsWith(api('/workspaces?')),
    ).length,
    workspaceReads: calls.filter(
      (call) =>
        call.method === 'GET' &&
        call.url === api(`/workspaces/${SHARED_WORKSPACE_ID}`),
    ).length,
    refreshes: s.a.refreshCalls() + s.b.refreshCalls(),
    purges: s.purges(),
    rows: Object.fromEntries(afterTables.map((table) => [table.table, table.count])),
    durationMs: performance.now() - startedAt,
  };
}

/** Медиана пяти чисел: чётное число здесь невозможно (`REPEATS = 5`). */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);

  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

describe('E8-S7 — workspace, приглашение и сага одним прогоном (AD-11, AD-30, AD-32)', () => {
  it('проходит путь «создал → пригласил → принял → переименовал → удалил → восстановил»', async () => {
    const numbers: ScenarioNumbers[] = [];

    for (let repeat = 0; repeat < REPEATS; repeat += 1) {
      numbers.push(await runScenarioOnce());
      // База повтора закрывается сразу: пять прогонов не держат пять соединений.
      await scenario?.close();
      scenario = undefined;
    }

    const first = numbers[0]!;
    const medianMs = median(numbers.map((entry) => entry.durationMs));

    // Геометрия прогона совпала во всех повторах: гуляет только время.
    for (const entry of numbers.slice(1)) {
      expect({ ...entry, durationMs: 0 }).toEqual({ ...first, durationMs: 0 });
    }

    const line = {
      users: first.users,
      sessions: first.sessions,
      snapshotPages: first.snapshotPages,
      pushBatches: first.pushBatches,
      pullPages: first.pullPages,
      tickets: first.tickets,
      compactions: first.compactions,
      compacted: first.compacted,
      requests: first.requests,
      codes: first.codes,
      idempotencyKeys: first.idempotencyKeys,
      keyedRequests: first.keyedRequests,
      listPages: first.listPages,
      workspaceReads: first.workspaceReads,
      refreshes: first.refreshes,
      purges: first.purges,
      rows: first.rows,
      medianRunMs: Number(medianMs.toFixed(2)),
    };
    const text = JSON.stringify(line);

    // Строка замера не содержит ни почты, ни токена, ни имени области, ни тела
    // заметки (AD-39). Проверяется по запрещённым подстрокам, а не на глаз.
    for (const forbidden of [
      EMAIL_B,
      EMAIL_PENDING,
      INVITE_TOKEN_B,
      INVITE_TOKEN_PENDING,
      TOKEN_A,
      TOKEN_B,
      REJECTED_NAME,
      RENAMED_NAME,
      'Bearer',
    ]) {
      expect(text).not.toContain(forbidden);
    }

    // Числа-контракты: одна область, два приглашения, одна сага, один отзыв.
    expect(first.codes['201']).toBe(3);
    expect(first.codes['202']).toBe(1);
    expect(first.codes['204']).toBe(1);
    expect(first.codes['401']).toBe(1);
    expect(first.codes['409']).toBe(6);
    expect(first.codes['200']).toBe(19);
    expect(first.codes['410']).toBe(0);
    expect(first.codes['network']).toBe(1);
    expect(first.requests).toEqual({ DELETE: 3, GET: 16, PATCH: 2, POST: 11 });
    expect(first.idempotencyKeys).toBe(6);
    expect(first.keyedRequests).toBe(9);
    expect(first.listPages).toBe(2);
    expect(first.workspaceReads).toBe(5);
    expect(first.refreshes).toBe(1);
    expect(first.purges).toBe(0);
    expect(first.rows['outbox']).toBe(0);
    expect(first.rows['access_revocations']).toBe(0);
    expect(first.rows['notes']).toBe(4);

    process.stdout.write(`\n[E8] ${text}\n`);
  }, 120_000);
});

describe('E8-S7 — типизированные отказы вне саги (AD-11, AD-38)', () => {
  it('403, 422 и 404 приходят кодом, без автоматического повтора', async () => {
    const s = await openEpic8Scenario();

    scenario = s;

    const calls = s.recorder.calls;

    // --- 403: участник не приглашает. Роль — UX, авторитет — сервер (AD-11).
    const memberInvites = createWorkspaceInvitationsController(SHARED_WORKSPACE_ID, {
      load: (workspaceId) => s.b.invitations.listInvitations(workspaceId),
      create: (input) => s.b.invitations.createInvitation(input),
      revoke: (input) => s.b.invitations.revokeInvitation(input),
      ulid: idSequence([KEY_INVITE_B]),
    });

    memberInvites.setEmail(EMAIL_B);
    s.script(problemStep(403, 'FORBIDDEN'));

    await memberInvites.submit(true);

    const forbidden = memberInvites.getView();

    expect(forbidden.failure?.kind).toBe('forbidden');
    expect(forbidden.failure?.code).toBe('FORBIDDEN');
    expect(forbidden.failure?.repeatable).toBe(false);
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);

    // --- 422: адрес не принят сервером — код показан, а не «повторим» (AD-38).
    memberInvites.setEmail(EMAIL_PENDING);
    s.script(problemStep(422, 'VALIDATION_FAILED'));
    await memberInvites.submit(true);

    expect(memberInvites.getView().failure?.kind).toBe('validation');
    expect(memberInvites.getView().failure?.code).toBe('VALIDATION_FAILED');
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(2);

    // --- 404: приглашение отозвали с другого устройства. Список перечитывается
    // до показа отказа, иначе свежее чтение стёрло бы код (AC6).
    const staleRevoke = createWorkspaceInvitationsController(SHARED_WORKSPACE_ID, {
      load: (workspaceId) => s.a.invitations.listInvitations(workspaceId),
      create: (input) => s.a.invitations.createInvitation(input),
      revoke: (input) => s.a.invitations.revokeInvitation(input),
      ulid: idSequence([KEY_INVITE_PENDING]),
    });

    s.script(
      jsonStep(200, {
        items: [invitationBody({ id: INVITATION_PENDING_ID, email: EMAIL_PENDING })],
      }),
      problemStep(404, 'NOT_FOUND'),
      jsonStep(200, { items: [] }),
    );

    const beforeRevoke = calls.length;

    await staleRevoke.open();
    await staleRevoke.revoke(INVITATION_PENDING_ID, true);

    expect(
      calls.slice(beforeRevoke).map((call) => `${call.method} ${call.status}`),
    ).toEqual(['GET 200', 'DELETE 404', 'GET 200']);
    expect(staleRevoke.getView().failure?.kind).toBe('not-found');
    expect(staleRevoke.getView().failure?.code).toBe('NOT_FOUND');
    expect(staleRevoke.getView().rows).toHaveLength(0);
    expect(s.recorder.remaining).toBe(0);
  }, 60_000);
});
