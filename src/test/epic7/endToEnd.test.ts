/**
 * Сквозной сценарий эпика E7 (E7-S8, AC1–AC3; AD-14, AD-20, AD-24, AD-30,
 * AD-34, AD-39, AD-49, AD-50).
 *
 * Что доказывается одним прогоном, а не семью отдельными тестами:
 * 1. **Команды расписания и occurrence** ставятся существующими движками
 *    (`putSchedule`, `deleteSchedule`, `setOccurrenceStatus`,
 *    `toggleOccurrenceItem`), а не собираются тестом.
 * 2. **Проекция не опережает подтверждение.** `schedules` появляется только после
 *    `SCHEDULE_UPSERT`/`NOTE_UPSERT.schedule`, `occurrences` — только после
 *    `OCCURRENCE_UPSERT`/окна; до этого строк нет.
 * 3. **Даты — серверные.** `localDate` сравнивается побайтово на каждом переходе;
 *    тест не вычисляет ни одной даты (AD-14, AD-40).
 * 4. **Порядок AD-30 один.** Трасса портов — `pull` (snapshot только без курсора)
 *    → `push` → `pull` → `tickets` → `yjs-exchange` → `compaction`, по одному
 *    push и одному pull за шаг.
 * 5. **Компакция — по DV этого прогона** (AD-34 + Q1): DS-строка остаётся
 *    `acked = 0`, повторный DV — `ALREADY_COMPACTED`.
 * 6. **Overlay не пишет в документ** (AD-20, AD-49): байты документа и строки
 *    `yjs_updates` не меняются от переключений пунктов.
 * 7. **Повтор и отказ честные.** `duplicate: true` — те же байты и не второй
 *    эффект; `REJECTED` одной команды не мешает `APPLIED` другой (AD-38).
 *
 * Числа печатаются одной строкой `[E7] {…}` (AD-39): только счётчики, типы, коды и
 * время. Ни текста пункта, ни `checklistState`, ни payload, ни base64.
 *
 * Пять повторов — не «на всякий случай»: геометрия прогона обязана совпасть, а
 * время — единственное число, которое гуляет (как в § `[E6]`). Медиана считается
 * по пяти прогонам внутри запуска.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { resetFenceForTests } from '@/shared/lib/content';
import {
  deleteSchedule,
  putSchedule,
  setOccurrenceStatus,
  SYNC_SESSION_PHASES,
  toggleOccurrenceItem,
  type SyncRunResult,
} from '@/shared/lib/sync';
import { noteUpsertChange } from '@/shared/lib/sync/__tests__/pullSupport';

import {
  appliedPush,
  CHECKLIST_NOTE_ID,
  CHECKLIST_OCCURRENCE_IDS,
  CHECKLIST_SCHEDULE_ID,
  CHECKLIST_SCHEDULE_VALUE,
  donePage,
  emptyPage,
  FIRST_ITEM_ID,
  FIRST_LOCAL_DATE,
  initialSnapshotChanges,
  mixedPush,
  noteScheduleField,
  occurrenceChange,
  occurrenceWindowItem,
  occurrenceWindowResponse,
  openEpicScenario,
  SECOND_ITEM_ID,
  SECOND_LOCAL_DATE,
  TEXT_NOTE_ID,
  TEXT_OCCURRENCE_ID,
  TEXT_SCHEDULE_ID,
  TEXT_SCHEDULE_VALUE,
  THIRD_ITEM_ID,
  checklistScheduleChange,
  textScheduleChange,
  type EpicScenario,
} from './support';

/** Задержка повтора push: сеть «моргнула», тот же батч ушёл второй раз. */
const NETWORK_BLIP = { fail: 'network' } as const;

/** Сколько раз сценарий повторяется для медианы времени (как § `[E6]`). */
const REPEATS = 5;

/** Числа прогона: только счётчики, типы и время (AD-39). */
interface ScenarioNumbers {
  readonly sessions: number;
  readonly snapshotPages: number;
  readonly pushBatches: number;
  readonly pushedCommands: number;
  readonly pullPages: number;
  readonly tickets: number;
  readonly compactions: number;
  readonly compacted: number;
  readonly duplicateResults: number;
  readonly conflictResults: number;
  readonly rejectedResults: number;
  readonly commands: Readonly<Record<string, number>>;
  readonly occurrences: number;
  readonly windowItems: number;
  readonly overlayKeys: number;
  readonly tailRows: number;
  readonly durationMs: number;
}

let scenario: EpicScenario | undefined;

afterEach(async () => {
  await scenario?.close();
  scenario = undefined;
  resetFenceForTests();
});

/** Счётчики по типам строк outbox: ни payload, ни значения (AD-39). */
function countByType(rows: readonly { readonly type: string }[]): Record<string, number> {
  const counts: Record<string, number> = {};

  for (const row of rows) {
    counts[row.type] = (counts[row.type] ?? 0) + 1;
  }

  return counts;
}

/** Ключи карты overlay: число, а не содержимое (AD-39). */
function overlayKeyCount(checklistState: string | null): number {
  if (checklistState === null) return 0;

  const parsed: unknown = JSON.parse(checklistState);

  return typeof parsed === 'object' && parsed !== null ? Object.keys(parsed).length : 0;
}

/** Один прогон сценария: все шаги AC1 и утверждение на каждом шаге. */
async function runScenarioOnce(): Promise<ScenarioNumbers> {
  const startedAt = performance.now();
  const s = await openEpicScenario();

  scenario = s;

  /** Последний прогон: числа складываются по сессиям, а не берутся «на глаз». */
  const totals = {
    sessions: 0,
    snapshotPages: 0,
    pushBatches: 0,
    pushedCommands: 0,
    pullPages: 0,
    tickets: 0,
    compactions: 0,
    duplicateResults: 0,
    conflictResults: 0,
    rejectedResults: 0,
  };

  /**
   * Один прогон с проверкой формы его результата.
   *
   * Проверка общая на все восемь шагов: порядок AD-30, единственность push и
   * «все шаги есть» не должны доказываться в одном месте и надеяться на себя в
   * другом. `initial` — единственный прогон без курсора: только он несёт шаг
   * `pull-initial-snapshot` (AD-30).
   */
  async function runPhase(initial = false): Promise<SyncRunResult> {
    const traceBefore = s.trace.length;
    const result = await s.run();
    const expectedPhases = initial ? [...SYNC_SESSION_PHASES] : SYNC_SESSION_PHASES.slice(1);

    totals.sessions += 1;
    totals.snapshotPages += result.snapshotPages;
    totals.pushBatches += result.pushBatches;
    totals.pushedCommands += result.pushedCommands;
    totals.pullPages += result.pullPages;
    totals.tickets += result.tickets;
    totals.compactions += result.compactions;
    totals.duplicateResults += result.duplicateResults;
    totals.conflictResults += result.conflictResults;
    totals.rejectedResults += result.rejectedResults;

    expect(result.outcome).toBe('completed');
    // Шаги идут в единственном допустимом порядке и все присутствуют: даже
    // пустые `tickets`/`yjs-exchange`/`compaction` — шаги, а не пропуски.
    expect(result.phases).toEqual(expectedPhases);

    // Не больше одного push за прогон и столько pull, сколько шагов: порядок
    // доказывается трассой портов, а не обещанием (AD-30).
    const trace = s.trace.slice(traceBefore);
    expect(trace.filter((entry) => entry === 'push')).toHaveLength(1);
    expect(trace[0]).toBe(initial ? 'pull' : 'push');
    expect(trace.at(-1)).toBe('compaction');

    // Ни одного невостребованного шага транспорта: сценарий не «переобещал».
    expect(s.transport.remaining).toBe(0);

    return result;
  }

  // --- Сессия 1: initial snapshot, пустой push, pull по курсору, компакция по DV
  s.script(
    donePage({ cursor: 'cursor-1', changes: initialSnapshotChanges(), snapshot: true }),
    emptyPage('cursor-2'),
  );

  const initial = await runPhase(true);

  expect(initial.phases[0]).toBe('pull-initial-snapshot');
  expect(initial.snapshotPages).toBe(1);
  expect(initial.pullPages).toBe(2);
  expect(initial.pushBatches).toBe(0);
  expect(initial.tickets).toBe(2);
  expect(initial.compactions).toBe(1);

  // Курсор спрашивается только у второй страницы: initial snapshot — без него.
  expect(s.transport.requests[0]?.url).not.toContain('cursor=');
  expect(s.transport.requests[1]?.url).toContain('cursor=cursor-1');

  // Проекция: две заметки; расписаний и occurrence до подтверждения нет.
  expect(await s.countRows('notes')).toBe(2);
  expect(await s.countRows('schedules')).toBe(0);
  expect(await s.countRows('occurrences')).toBe(0);

  // Компакция — по DV этого прогона и только по нему: структуры ушли в снапшот,
  // строка с чистым delete set осталась неподтверждённой (AD-34 + Q1).
  expect(s.compactions).toHaveLength(1);
  const compaction = s.compactions[0]!;

  expect(compaction.compacted).toBe(true);
  expect(compaction.coveredUpdates).toBe(1);
  expect(compaction.deleteSetRowSeq).toBe(s.seed.deleteSetSeq);

  const tailAfterCompaction = await s.readChecklistTail();

  expect(tailAfterCompaction).toHaveLength(1);
  expect(tailAfterCompaction[0]?.seq).toBe(s.seed.deleteSetSeq);
  expect(tailAfterCompaction[0]?.acked).toBe(0);

  const documentBytes = (await s.readChecklistDocument()).stateBase64;

  expect((await s.readChecklistDocument()).itemIds).toEqual([
    '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
    '01K8E9J6DGNQ4X2ZH4T7W3C5YN',
    '01K8E9J6DGNQ4X2ZH4T7W3C5YP',
  ]);

  // --- Шаг 1: `putSchedule` для `TEXT`-заметки — база и версия из проекции
  expect(await s.readNoteVersion(TEXT_NOTE_ID)).toBe(1);

  const firstPut = await putSchedule(
    s.db.driver,
    { noteId: TEXT_NOTE_ID, schedule: TEXT_SCHEDULE_VALUE },
    { createCommandId: s.nextCommandId },
  );

  expect(firstPut.command).not.toBeNull();

  const firstPayload = JSON.parse(firstPut.command?.payloadJson ?? '{}') as {
    readonly type: string;
    readonly noteBaseVersion: number;
    readonly baseSchedule: unknown;
    readonly schedule: unknown;
  };

  expect(firstPayload.type).toBe('PUT_SCHEDULE');
  expect(firstPayload.noteBaseVersion).toBe(1);
  expect(firstPayload.baseSchedule).toBeNull();
  expect(firstPayload.schedule).toEqual({
    id: TEXT_SCHEDULE_ID,
    startDate: FIRST_LOCAL_DATE,
    timezone: TEXT_SCHEDULE_VALUE.timezone,
    recurrence: null,
  });

  // До подтверждения строки `schedules` нет: проекция — подтверждённое (AD-24).
  expect(await s.countRows('schedules')).toBe(0);

  // --- Сессия 2: push (APPLIED) → pull приносит SCHEDULE_UPSERT и заметку v2
  s.script(
    appliedPush(firstPut.command?.commandId ?? '', TEXT_NOTE_ID, 2),
    donePage({
      cursor: 'cursor-3',
      changes: [
        noteUpsertChange({
          changeId: 'ch-e7-text-2',
          noteId: TEXT_NOTE_ID,
          version: 2,
          extra: { schedule: noteScheduleField(TEXT_SCHEDULE_VALUE, TEXT_NOTE_ID, 1) },
        }),
        textScheduleChange({ changeId: 'ch-e7-text-schedule-1', generation: 1 }),
      ],
    }),
  );

  const pushedSchedule = await runPhase();

  expect(pushedSchedule.pushBatches).toBe(1);
  expect(pushedSchedule.pushedCommands).toBe(1);

  const outboxAfterFirstPush = await s.readOutbox();

  expect(outboxAfterFirstPush).toHaveLength(1);
  expect(outboxAfterFirstPush[0]?.state).toBe('APPLIED');
  expect(outboxAfterFirstPush[0]?.bytes).toBe(firstPut.command?.payloadJson.length);

  const confirmedSchedule = await s.readSchedule(TEXT_NOTE_ID);

  expect(confirmedSchedule?.id).toBe(TEXT_SCHEDULE_ID);
  expect(confirmedSchedule?.generation).toBe(1);
  expect(confirmedSchedule?.start_date).toBe(FIRST_LOCAL_DATE);
  expect(await s.readNoteVersion(TEXT_NOTE_ID)).toBe(2);
  expect(await s.countRows('occurrences')).toBe(0);

  // --- Шаг 4: повторный `putSchedule` — замена с базой подтверждённого
  const secondPut = await putSchedule(
    s.db.driver,
    {
      noteId: TEXT_NOTE_ID,
      schedule: { ...TEXT_SCHEDULE_VALUE, recurrence: { frequency: 'DAILY', interval: 2 } },
    },
    { createCommandId: s.nextCommandId },
  );

  const secondPayload = JSON.parse(secondPut.command?.payloadJson ?? '{}') as {
    readonly type: string;
    readonly noteBaseVersion: number;
    readonly baseSchedule: unknown;
  };

  expect(secondPayload.type).toBe('PUT_SCHEDULE');
  expect(secondPayload.noteBaseVersion).toBe(2);
  expect(secondPayload.baseSchedule).toEqual({
    id: TEXT_SCHEDULE_ID,
    startDate: FIRST_LOCAL_DATE,
    timezone: TEXT_SCHEDULE_VALUE.timezone,
    recurrence: null,
  });
  // Замена — другая команда, а не тот же байт: иначе сервер увидел бы дубль.
  expect(secondPut.command?.payloadJson).not.toBe(firstPut.command?.payloadJson);

  // --- Сессия 3: push (APPLIED) → pull поднимает generation расписания
  s.script(
    appliedPush(secondPut.command?.commandId ?? '', TEXT_NOTE_ID, 3),
    donePage({
      cursor: 'cursor-4',
      changes: [
        noteUpsertChange({
          changeId: 'ch-e7-text-3',
          noteId: TEXT_NOTE_ID,
          version: 3,
          extra: { schedule: noteScheduleField(TEXT_SCHEDULE_VALUE, TEXT_NOTE_ID, 2) },
        }),
        textScheduleChange({
          changeId: 'ch-e7-text-schedule-2',
          generation: 2,
          recurrence: { frequency: 'DAILY', interval: 2 },
        }),
      ],
    }),
  );

  const replaced = await runPhase();

  expect(replaced.pushBatches).toBe(1);
  expect(replaced.pushedCommands).toBe(1);

  const replacedSchedule = await s.readSchedule(TEXT_NOTE_ID);

  expect(replacedSchedule?.generation).toBe(2);
  expect(await s.readNoteVersion(TEXT_NOTE_ID)).toBe(3);

  // --- Сессия 4: pull приносит расписание `CHECKLIST` и occurrence `TEXT`
  s.script(
    donePage({
      cursor: 'cursor-5',
      changes: [
        checklistScheduleChange('ch-e7-checklist-schedule-1'),
        noteUpsertChange({
          changeId: 'ch-e7-checklist-2',
          noteId: CHECKLIST_NOTE_ID,
          version: 2,
          extra: {
            type: 'CHECKLIST',
            schedule: noteScheduleField(CHECKLIST_SCHEDULE_VALUE, CHECKLIST_NOTE_ID, 1),
          },
        }),
        occurrenceChange({
          changeId: 'ch-e7-occurrence-text-1',
          occurrenceId: TEXT_OCCURRENCE_ID,
          noteId: TEXT_NOTE_ID,
          scheduleId: TEXT_SCHEDULE_ID,
          localDate: FIRST_LOCAL_DATE,
          noteType: 'TEXT',
          scheduleKind: 'RECURRING',
          version: 1,
        }),
      ],
    }),
  );

  const pulledOccurrence = await runPhase();

  expect(pulledOccurrence.pushBatches).toBe(0);
  expect(await s.countRows('schedules')).toBe(2);
  expect(await s.countRows('occurrences')).toBe(1);

  const textOccurrence = await s.readOccurrence(TEXT_OCCURRENCE_ID);

  expect(textOccurrence?.id).toBe(TEXT_OCCURRENCE_ID);
  expect(textOccurrence?.local_date).toBe(FIRST_LOCAL_DATE);
  expect(textOccurrence?.status).toBe('ACTIVE');
  expect(textOccurrence?.version).toBe(1);

  // --- Шаг 5: окно `GET /notes/{id}/occurrences?from&to` — две даты как данные
  const cursorBeforeWindow = await s.readSyncPosition();
  const windowStartRequest = s.transport.requests.length;

  s.script(
    occurrenceWindowResponse([
      occurrenceWindowItem({
        occurrenceId: CHECKLIST_OCCURRENCE_IDS[0],
        localDate: FIRST_LOCAL_DATE,
      }),
      occurrenceWindowItem({
        occurrenceId: CHECKLIST_OCCURRENCE_IDS[1],
        localDate: SECOND_LOCAL_DATE,
      }),
    ]),
  );

  const window = await s.loadOccurrencesWindow(CHECKLIST_NOTE_ID, FIRST_LOCAL_DATE, SECOND_LOCAL_DATE);

  expect(window).toEqual({ applied: 2, ignored: 0, fenced: 0 });
  expect(await s.countRows('occurrences')).toBe(3);

  const windowRequest = s.transport.requests[windowStartRequest];

  expect(windowRequest?.method).toBe('GET');
  expect(windowRequest?.url).toContain(`/notes/${CHECKLIST_NOTE_ID}/occurrences`);
  expect(windowRequest?.url).toContain(`from=${FIRST_LOCAL_DATE}`);
  expect(windowRequest?.url).toContain(`to=${SECOND_LOCAL_DATE}`);

  // Окно — чтение, а не шаг сессии: курсор не сдвинулся (AD-30).
  expect(await s.readSyncPosition()).toEqual(cursorBeforeWindow);

  const occurrencesAfterWindow = await s.readOccurrences();

  expect(occurrencesAfterWindow.map((row) => row.id)).toEqual([
    TEXT_OCCURRENCE_ID,
    CHECKLIST_OCCURRENCE_IDS[0],
    CHECKLIST_OCCURRENCE_IDS[1],
  ]);
  expect(occurrencesAfterWindow.map((row) => row.local_date)).toEqual([
    FIRST_LOCAL_DATE,
    FIRST_LOCAL_DATE,
    SECOND_LOCAL_DATE,
  ]);
  expect(occurrencesAfterWindow.filter((row) => row.note_type === 'CHECKLIST')).toHaveLength(2);

  // --- Шаг 6: `setOccurrenceStatus('SKIPPED')` — версия из projection
  const skip = await setOccurrenceStatus(
    s.db.driver,
    { occurrenceId: TEXT_OCCURRENCE_ID, status: 'SKIPPED' },
    { createCommandId: s.nextCommandId },
  );

  const skipPayload = JSON.parse(skip?.payloadJson ?? '{}') as {
    readonly type: string;
    readonly baseVersion: number;
    readonly base: unknown;
    readonly changes: unknown;
  };

  expect(skipPayload.type).toBe('PATCH_OCCURRENCE');
  expect(skipPayload.baseVersion).toBe(1);
  expect(skipPayload.base).toEqual({ status: 'ACTIVE' });
  expect(skipPayload.changes).toEqual({ status: 'SKIPPED' });
  // Проекция ещё не знает о намерении (AD-24).
  expect((await s.readOccurrence(TEXT_OCCURRENCE_ID))?.status).toBe('ACTIVE');

  // --- Сессия 5: push (APPLIED) → pull применяет SKIPPED, дата та же
  s.script(
    appliedPush(skip?.commandId ?? '', TEXT_OCCURRENCE_ID, 2),
    donePage({
      cursor: 'cursor-6',
      changes: [
        occurrenceChange({
          changeId: 'ch-e7-occurrence-text-2',
          occurrenceId: TEXT_OCCURRENCE_ID,
          noteId: TEXT_NOTE_ID,
          scheduleId: TEXT_SCHEDULE_ID,
          localDate: FIRST_LOCAL_DATE,
          noteType: 'TEXT',
          scheduleKind: 'RECURRING',
          status: 'SKIPPED',
          version: 2,
        }),
      ],
    }),
  );

  const skipped = await runPhase();

  expect(skipped.pushBatches).toBe(1);
  expect(skipped.pushedCommands).toBe(1);

  const skippedRow = await s.readOccurrence(TEXT_OCCURRENCE_ID);

  expect(skippedRow?.status).toBe('SKIPPED');
  expect(skippedRow?.version).toBe(2);
  expect(skippedRow?.local_date).toBe(FIRST_LOCAL_DATE);

  // --- Шаг 8: overlay `CHECKLIST` + `RECURRING` — только карта, не документ
  const toggle = await toggleOccurrenceItem(
    s.db.driver,
    {
      occurrenceId: CHECKLIST_OCCURRENCE_IDS[1],
      itemId: FIRST_ITEM_ID,
      checked: true,
      itemIds: [FIRST_ITEM_ID, SECOND_ITEM_ID, THIRD_ITEM_ID],
    },
    { createCommandId: s.nextCommandId },
  );

  const togglePayload = JSON.parse(toggle?.payloadJson ?? '{}') as {
    readonly type: string;
    readonly baseVersion: number;
    readonly changes: { readonly checklistState?: Readonly<Record<string, boolean>> };
  };

  expect(togglePayload.type).toBe('PATCH_OCCURRENCE');
  expect(togglePayload.baseVersion).toBe(1);
  expect(Object.keys(togglePayload.changes.checklistState ?? {})).toEqual([FIRST_ITEM_ID]);

  s.script(
    appliedPush(toggle?.commandId ?? '', CHECKLIST_OCCURRENCE_IDS[1], 2),
    donePage({
      cursor: 'cursor-7',
      changes: [
        occurrenceChange({
          changeId: 'ch-e7-occurrence-checklist-2',
          occurrenceId: CHECKLIST_OCCURRENCE_IDS[1],
          noteId: CHECKLIST_NOTE_ID,
          scheduleId: CHECKLIST_SCHEDULE_ID,
          localDate: SECOND_LOCAL_DATE,
          noteType: 'CHECKLIST',
          scheduleKind: 'RECURRING',
          version: 2,
          checklistState: { [FIRST_ITEM_ID]: true },
        }),
      ],
    }),
  );

  const overlaid = await runPhase();

  expect(overlaid.pushBatches).toBe(1);
  expect(overlaid.pushedCommands).toBe(1);

  const overlayRow = await s.readOccurrence(CHECKLIST_OCCURRENCE_IDS[1]);

  expect(overlayRow?.version).toBe(2);
  expect(overlayRow?.status).toBe('ACTIVE');
  expect(overlayRow?.local_date).toBe(SECOND_LOCAL_DATE);
  expect(overlayKeyCount(overlayRow?.checklist_state ?? null)).toBe(1);

  // Документ и хвост не тронуты: путь overlay вообще не пишет в контент (AD-20).
  expect((await s.readChecklistDocument()).stateBase64).toBe(documentBytes);
  expect(await s.readChecklistTail()).toHaveLength(1);
  expect(await s.countRows('yjs_updates')).toBe(1);

  // --- Шаг 9: повтор с `duplicate: true` — те же байты и не второй эффект
  const duplicateToggle = await toggleOccurrenceItem(
    s.db.driver,
    {
      occurrenceId: CHECKLIST_OCCURRENCE_IDS[1],
      itemId: SECOND_ITEM_ID,
      checked: true,
      itemIds: [FIRST_ITEM_ID, SECOND_ITEM_ID, THIRD_ITEM_ID],
    },
    { createCommandId: s.nextCommandId },
  );

  const outboxBeforeRetry = await s.readOutbox();
  const requestsBeforeRetry = s.transport.requests.length;

  // Вторая отметка не стирает первую: карта команды — полная (AD-20, AD-49).
  const duplicatePayload = JSON.parse(duplicateToggle?.payloadJson ?? '{}') as {
    readonly changes: { readonly checklistState?: Readonly<Record<string, boolean>> };
  };

  expect(Object.keys(duplicatePayload.changes.checklistState ?? {})).toEqual([
    FIRST_ITEM_ID,
    SECOND_ITEM_ID,
  ]);

  s.script(
    NETWORK_BLIP,
    appliedPush(duplicateToggle?.commandId ?? '', CHECKLIST_OCCURRENCE_IDS[1], 3, true),
    donePage({
      cursor: 'cursor-8',
      changes: [
        occurrenceChange({
          changeId: 'ch-e7-occurrence-checklist-3',
          occurrenceId: CHECKLIST_OCCURRENCE_IDS[1],
          noteId: CHECKLIST_NOTE_ID,
          scheduleId: CHECKLIST_SCHEDULE_ID,
          localDate: SECOND_LOCAL_DATE,
          noteType: 'CHECKLIST',
          scheduleKind: 'RECURRING',
          version: 3,
          checklistState: { [FIRST_ITEM_ID]: true, [SECOND_ITEM_ID]: true },
        }),
      ],
    }),
  );

  const retried = await runPhase();

  expect(retried.duplicateResults).toBe(1);
  expect(retried.pushBatches).toBe(1);
  expect(retried.pushedCommands).toBe(1);
  expect(retried.conflictResults).toBe(0);

  // Повтор — тот же батч: байты двух запросов совпадают, `commandId` один.
  const pushRequests = s.transport.requests
    .slice(requestsBeforeRetry)
    .filter((request) => request.url.endsWith('/sync/push'));

  expect(pushRequests).toHaveLength(2);
  expect(pushRequests[0]?.body).toBe(pushRequests[1]?.body);

  // Второй строки в очереди не появилось: повтор не создаёт вторую команду.
  expect(await s.readOutbox()).toHaveLength(outboxBeforeRetry.length);

  // И версия выросла ровно на одну доставку: `duplicate` не применён дважды.
  const retriedRow = await s.readOccurrence(CHECKLIST_OCCURRENCE_IDS[1]);

  expect(retriedRow?.version).toBe(3);
  expect(retriedRow?.local_date).toBe(SECOND_LOCAL_DATE);
  expect(overlayKeyCount(retriedRow?.checklist_state ?? null)).toBe(2);

  // --- Шаг 10: `REJECTED` одной команды не мешает `APPLIED` другой
  const thirdToggle = await toggleOccurrenceItem(
    s.db.driver,
    {
      occurrenceId: CHECKLIST_OCCURRENCE_IDS[0],
      itemId: THIRD_ITEM_ID,
      checked: true,
      itemIds: [FIRST_ITEM_ID, SECOND_ITEM_ID, THIRD_ITEM_ID],
    },
    { createCommandId: s.nextCommandId },
  );
  const removeChecklistSchedule = await deleteSchedule(
    s.db.driver,
    { noteId: CHECKLIST_NOTE_ID },
    { createCommandId: s.nextCommandId },
  );

  expect(removeChecklistSchedule?.type).toBe('DELETE_SCHEDULE');

  s.script(
    mixedPush(
      thirdToggle?.commandId ?? '',
      CHECKLIST_OCCURRENCE_IDS[0],
      2,
      removeChecklistSchedule?.commandId ?? '',
      'VALIDATION_FAILED',
    ),
    donePage({
      cursor: 'cursor-9',
      changes: [
        occurrenceChange({
          changeId: 'ch-e7-occurrence-checklist-3',
          occurrenceId: CHECKLIST_OCCURRENCE_IDS[0],
          noteId: CHECKLIST_NOTE_ID,
          scheduleId: CHECKLIST_SCHEDULE_ID,
          localDate: FIRST_LOCAL_DATE,
          noteType: 'CHECKLIST',
          scheduleKind: 'RECURRING',
          version: 2,
          checklistState: { [THIRD_ITEM_ID]: true },
        }),
      ],
    }),
  );

  const mixed = await runPhase();

  expect(mixed.pushBatches).toBe(1);
  expect(mixed.pushedCommands).toBe(2);
  expect(mixed.rejectedResults).toBe(1);
  expect(mixed.conflictResults).toBe(0);
  expect(mixed.rejectedCodes.get(removeChecklistSchedule?.commandId ?? '')).toBe(
    'VALIDATION_FAILED',
  );

  // Отказ терминален для своей строки и ничего не откатывает в проекции.
  const outboxFinal = await s.readOutbox();
  const rejectedRow = outboxFinal.find(
    (row) => row.type === 'DELETE_SCHEDULE' && row.state === 'REJECTED',
  );

  expect(rejectedRow).toBeDefined();
  expect((await s.readSchedule(CHECKLIST_NOTE_ID))?.id).toBe(CHECKLIST_SCHEDULE_ID);
  expect((await s.readOccurrence(CHECKLIST_OCCURRENCE_IDS[0]))?.version).toBe(2);
  expect(overlayKeyCount((await s.readOccurrence(CHECKLIST_OCCURRENCE_IDS[0]))?.checklist_state ?? null)).toBe(1);

  // --- Итог прогона: даты — те же байты, что прислал сервер (AD-14)
  const finalOccurrences = await s.readOccurrences();

  expect(finalOccurrences).toHaveLength(3);
  expect(finalOccurrences.map((row) => row.local_date)).toEqual([
    FIRST_LOCAL_DATE,
    FIRST_LOCAL_DATE,
    SECOND_LOCAL_DATE,
  ]);

  // Документ тот же, что до первой команды: ни одна команда не писала в Yjs.
  expect((await s.readChecklistDocument()).stateBase64).toBe(documentBytes);

  // Хвост — одна DS-строка, `acked = 0`: компакция её не подтверждала (AD-34).
  const finalTail = await s.readChecklistTail();

  expect(finalTail).toHaveLength(1);
  expect(finalTail[0]?.acked).toBe(0);
  expect(s.compactions.slice(1).every((result) => result.compacted === false)).toBe(true);

  // Один push и один pull за шаг: `pushBatches` не больше числа сессий с командой.
  expect(totals.pushBatches).toBe(6);
  expect(totals.pushedCommands).toBe(7);
  expect(totals.conflictResults).toBe(0);

  const commands = countByType(outboxFinal);
  const overlayKeys =
    overlayKeyCount(finalOccurrences[1]?.checklist_state ?? null) +
    overlayKeyCount(finalOccurrences[2]?.checklist_state ?? null);

  return {
    sessions: totals.sessions,
    snapshotPages: totals.snapshotPages,
    pushBatches: totals.pushBatches,
    pushedCommands: totals.pushedCommands,
    pullPages: totals.pullPages,
    tickets: totals.tickets,
    compactions: totals.compactions,
    compacted: s.compactions.filter((result) => result.compacted).length,
    duplicateResults: totals.duplicateResults,
    conflictResults: totals.conflictResults,
    rejectedResults: totals.rejectedResults,
    commands,
    occurrences: finalOccurrences.length,
    windowItems: 2,
    overlayKeys,
    tailRows: finalTail.length,
    durationMs: performance.now() - startedAt,
  };
}

/** Медиана пяти чисел: чётное число здесь невозможно (REPEATS = 5). */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);

  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

describe('E7-S8 — расписание и occurrence одним прогоном (AD-14, AD-24, AD-30, AD-34)', () => {
  it('проводит команды, pull, окно и overlay, и печатает числа [E7]', async () => {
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
      sessions: first.sessions,
      snapshotPages: first.snapshotPages,
      pushBatches: first.pushBatches,
      pushedCommands: first.pushedCommands,
      pullPages: first.pullPages,
      tickets: first.tickets,
      compactions: first.compactions,
      compacted: first.compacted,
      duplicateResults: first.duplicateResults,
      conflictResults: first.conflictResults,
      rejectedResults: first.rejectedResults,
      commands: first.commands,
      occurrences: first.occurrences,
      windowItems: first.windowItems,
      overlayKeys: first.overlayKeys,
      tailRows: first.tailRows,
      medianRunMs: Number(medianMs.toFixed(2)),
    };
    const text = JSON.stringify(line);

    // Строка замера не содержит контента: ни даты, ни текста пункта, ни base64
    // (AD-39). Проверяется по запрещённым подстрокам, а не на глаз.
    for (const forbidden of [FIRST_LOCAL_DATE, SECOND_LOCAL_DATE, 'occ:v1:', CHECKLIST_SCHEDULE_ID]) {
      expect(text).not.toContain(forbidden);
    }

    expect(first.commands).toEqual({ PUT_SCHEDULE: 2, DELETE_SCHEDULE: 1, PATCH_OCCURRENCE: 4 });
    expect(first.occurrences).toBe(3);
    expect(first.tailRows).toBe(1);

    process.stdout.write(`\n[E7] ${text}\n`);
  }, 120_000);
});
