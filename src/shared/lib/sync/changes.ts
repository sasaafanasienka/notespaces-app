/**
 * Применение страницы change feed: классификация, дедупликация и запись
 * (E6-S4, E6-S5, E7-S2; AD-7, AD-25, AD-30, AD-32, AD-38, AD-40).
 *
 * Модуль отвечает ровно за три вещи:
 * - **классификация** изменения по `kind` без `default`-ветки: неизвестный вид
 *   становится типизированным `Unsupported`, а не пропускается молча (AC6 S4);
 * - **барьер авторизации**: `ACCESS_REVOKED` исполняется строгим порядком AD-32
 *   (`sync/purge.ts`), меняя ровно одну точку S4 — раньше он страницу
 *   останавливал, теперь обрабатывается целиком;
 * - **применение страницы одной эксклюзивной транзакцией**: изменения в порядке
 *   массива, затем `nextCursor`, `watermark` и `authorization_generation` — той
 *   же транзакцией (AC3 S4, AD-25). Падение на любом шаге откатывает всё.
 *
 * Чего здесь нет и почему:
 * - **своего цикла по страницам и сетевого вызова.** `pull.ts` решает, когда
 *   звать; здесь нет ни клиента, ни `fetch`, ни ретраев.
 * - **второго пути применения страницы.** Окно `GET /notes/{noteId}/occurrences`
 *   (E7-S6) зовёт ту же функцию применения, а не свою: иначе проекция получила бы
 *   две дороги с разными guard'ами (AR8).
 * - **таблицы `change_id`.** Идемпотентность держится на монотонности
 *   `generation`/`version`/`lifecycle` и порядке страницы (AC5 S4); отдельного
 *   носителя идентификаторов доставки нет.
 * - **оптимистичной записи.** `schedules`/`occurrences` пишутся только
 *   подтверждением сервера (AD-24); команда расписания появится в E7-S3 и в
 *   проекцию не пишет.
 *
 * С E7-S2 потребляются три вида, которые E6-S4 считал и выбрасывал:
 * `SCHEDULE_UPSERT`, `OCCURRENCE_UPSERT` и `TOMBSTONE` с `entityType`
 * `SCHEDULE`/`OCCURRENCE`. Guard у них свой — `generation` расписания и `version`
 * occurrence, — а не версия заметки: у расписания нет своей версии (AD-21), у
 * occurrence свой агрегат (AD-49). `WORKSPACE_*` и `MEMBERSHIP_UPSERT` остаются
 * `classified`: их таблиц в схеме нет, и пустых таблиц «на будущее» не
 * создаётся (AD-50).
 */

import type { Occurrence, Schedule, SyncChange, SyncChangeKind } from '../../api';
import {
  applyTombstone,
  deleteOccurrence,
  deleteOccurrencesBySchedule,
  deleteScheduleById,
  deleteScheduleByNote,
  readScheduleByNote,
  readScheduleById,
  upsertOccurrence,
  upsertProjectionNote,
  upsertSchedule,
  writeNoteScheduleFieldInTransaction,
  type NoteInput,
  type ProjectionWriteOutcome,
  type SqlDriver,
} from '../storage';
import { fenceWorkspace, isWorkspaceFenced, unfenceWorkspace } from '../content';
import {
  applyAccessRevokedInTransaction,
  deleteAccessRevocationsInTransaction,
  prepareAccessRevoked,
  readAccessRevocations,
  type AccessRevokedOutcome,
  type PreparedAccessRevoked,
} from './purge';
import { purgeNoteInTransaction } from './notes';
import { writeSyncStateInTransaction } from './state';

/**
 * Жизненные циклы workspace, после которых pull прекращает его изменения
 * (AD-32, AC7).
 *
 * `DELETING` и `TOMBSTONED` — «остановлен»: изменения этого workspace в этом
 * процессе не применяются, тикеты для его заметок не запрашиваются (S7).
 * Данные при этом **не** чистятся: чистка — следствие `ACCESS_REVOKED` (S5), а
 * не `WORKSPACE_LIFECYCLE`.
 */
const STOPPED_WORKSPACE_LIFECYCLES: readonly string[] = ['DELETING', 'TOMBSTONED'];

/**
 * Коды типизированных отказов применения страницы (AC6 S4; AD-38).
 *
 * `AUTHORIZATION_BARRIER` здесь больше нет: с E6-S5 барьер не отказ применения,
 * а полноценный шаг страницы, и код, который всегда приводил бы к повтору
 * страницы, был бы ложью о состоянии.
 */
export const CHANGES_ERROR_CODES = ['UNSUPPORTED_CHANGE_KIND'] as const;

/** Код отказа применения страницы. */
export type ChangesErrorCode = (typeof CHANGES_ERROR_CODES)[number];

/**
 * Страница не может быть применена (AC6 S4).
 *
 * Отдельный класс, а не общий `Error`: вызывающий обязан различать «неизвестный
 * вид» и «база отказала», не разбирая сообщение. В сообщении — только вид
 * изменения и длина `changeId`: ни `data`, ни текста заметки (AD-39).
 */
export class ChangesError extends Error {
  /** Машинночитаемый код отказа. */
  readonly code: ChangesErrorCode;

  constructor(code: ChangesErrorCode, message: string) {
    super(message);
    this.name = 'ChangesError';
    this.code = code;
  }
}

/**
 * Разобранное изменение: то, что действительно применяется.
 *
 * `classified` — вид, у которого нет локальной таблицы; он посчитан и назван, но
 * строк не создаёт. `workspaceId` у него есть только там, где контракт его
 * называет (`WORKSPACE_UPSERT`, `MEMBERSHIP_UPSERT`): по нему решается, пришла
 * ли страница с новым доступом к отозванному workspace (AC6 S5).
 *
 * У `schedule-upsert`/`occurrence-upsert` workspace не назван самим изменением:
 * он выводится из `notes` по `noteId` уже внутри транзакции. Это единственный
 * способ не выдумывать `workspace_id` из `payload` и не заводить колонку-дубль,
 * которой у `Schedule`/`Occurrence` в контракте нет.
 */
export type ChangeClass =
  | {
      readonly kind: 'note-upsert';
      readonly changeId: string;
      readonly workspaceId: string;
      readonly note: NoteInput;
      /**
       * Подтверждённое расписание из `Note.schedule`.
       *
       * `null` означает «расписания нет» и для `null`, и для отсутствующего поля:
       * контракт объявляет `schedule?: Schedule | null`, и два написания одного
       * смысла не должны давать два поведения (AC4).
       */
      readonly schedule: Schedule | null;
    }
  | {
      readonly kind: 'tombstone';
      readonly changeId: string;
      readonly noteId: string;
      readonly workspaceId: string;
      readonly deletedAt: string;
      readonly purgeAfter: string;
      readonly updatedAt: string;
    }
  | {
      readonly kind: 'schedule-upsert';
      readonly changeId: string;
      readonly schedule: Schedule;
    }
  | {
      readonly kind: 'occurrence-upsert';
      readonly changeId: string;
      readonly occurrence: Occurrence;
    }
  | {
      readonly kind: 'schedule-tombstone';
      readonly changeId: string;
      readonly workspaceId: string;
      readonly scheduleId: string;
    }
  | {
      readonly kind: 'occurrence-tombstone';
      readonly changeId: string;
      readonly workspaceId: string;
      readonly occurrenceId: string;
    }
  | {
      readonly kind: 'workspace-stopped';
      readonly changeId: string;
      readonly workspaceId: string;
    }
  | {
      readonly kind: 'classified';
      readonly changeId: string;
      readonly changeKind: SyncChangeKind;
      readonly workspaceId?: string;
    }
  | {
      readonly kind: 'barrier';
      readonly changeId: string;
      readonly workspaceId: string;
      readonly authorizationGeneration: number;
      readonly invalidates: readonly string[];
    }
  | {
      readonly kind: 'unsupported';
      readonly changeId: string;
      readonly changeKind: string;
    };

/**
 * Изменения, у которых есть строка проекции (E7-S2, AC1–AC4).
 *
 * Выделены отдельным типом, потому что исход применения у них один и тот же
 * (`written` → `applied`, иначе `ignored`), а у остальных видов исхода нет:
 * `classified` считается, `workspace-stopped` останавливает workspace,
 * `barrier` исполняется, `unsupported` отказывает странице.
 */
type ProjectionChange = Extract<
  ChangeClass,
  {
    readonly kind:
      | 'note-upsert'
      | 'tombstone'
      | 'schedule-upsert'
      | 'occurrence-upsert'
      | 'schedule-tombstone'
      | 'occurrence-tombstone';
  }
>;

/**
 * План страницы: что применять, что считать и на чём остановиться (AC5, AC6).
 */
export interface PagePlan {
  /** Уникальные изменения в порядке массива (первое вхождение `changeId`). */
  readonly entries: readonly ChangeClass[];
  /** Сколько изменений отброшено как повтор `changeId` в этой же странице. */
  readonly duplicates: number;
  /** Сколько изменений каждого вида пришло (уникальных). */
  readonly countsByKind: Readonly<Record<string, number>>;
  /**
   * Барьеры авторизации страницы, по одному на workspace (AC1 S5).
   *
   * Массив, а не один элемент: страница может отозвать доступ к двум
   * workspace, и потерять второй значило бы оставить его данные на устройстве.
   */
  readonly barriers: readonly Extract<ChangeClass, { readonly kind: 'barrier' }>[];
  /** Неизвестный вид: страница не применяется вовсе (AC6). */
  readonly unsupported: Extract<ChangeClass, { readonly kind: 'unsupported' }> | null;
}

/** Итог применения страницы — только счётчики, ни контента (AD-39). */
export interface PageApplyResult {
  /** Строк проекции записано (вставка или обновление). */
  readonly applied: number;
  /** Изменений применено без записи: версия не выше, tombstone уже был. */
  readonly ignored: number;
  /** Изменений классифицировано без локальной таблицы. */
  readonly classified: number;
  /** Изменений пропущено: workspace остановлен (AC6 S4). */
  readonly skipped: number;
  /** Изменений пропущено: доступ к workspace отозван (AC8 S5). */
  readonly fenced: number;
  /** Набор остановленных workspace после страницы. */
  readonly stoppedWorkspaces: readonly string[];
  /** Что вычищено барьерами страницы, в порядке страницы (AC1 S5). */
  readonly purges: readonly AccessRevokedOutcome[];
  /** Workspace, с которых страница сняла маркер (AC6 S5). */
  readonly unfenced: readonly string[];
}

/** Вход применения страницы: изменения и состояние, которое пишется с ними (AC3). */
export interface PageApplyInput {
  /** Пользователь текущей сессии — ключ `sync_state` (AD-37). */
  readonly userId: string;
  /** План страницы; неизвестный вид останавливает применение. */
  readonly plan: PagePlan;
  /** `nextCursor` применённой страницы. */
  readonly nextCursor: string;
  /** `watermark` применённой страницы. */
  readonly watermark: string;
  /** `authorizationGeneration` страницы; только растёт (AC7 S4). */
  readonly authorizationGeneration: number;
  /** Уже остановленные workspace: их изменения не применяются (AC6 S4). */
  readonly stoppedWorkspaces?: ReadonlySet<string>;
  /** Момент маркера барьера; инъектируется тестом (AC6 S5). */
  readonly now?: () => number;
}

/**
 * Строковое значение неизвестного поля; не строка — пустая строка.
 *
 * Помощник, а не `typeof` по месту: сужение `unknown`-поля объекта в тернарном
 * выражении TS 7 не выводит, а параметр функции сужается как положено.
 */
function asText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Объект ответа как запись; массив, `null` и примитив — не форма контракта. */
function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }

  return value as Readonly<Record<string, unknown>>;
}

/** Целое ≥ 1: `generation` расписания, `version` occurrence и версия изменения. */
function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/** Непустая строка: идентификатор, дата `YYYY-MM-DD`, `timezone`. */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** Значения `Note.type` и `Occurrence.noteType` контракта 1.1.0. */
const NOTE_TYPES: readonly string[] = ['TEXT', 'CHECKLIST'];

/** Значения `Occurrence.scheduleKind`. */
const SCHEDULE_KINDS: readonly string[] = ['ONE_TIME', 'RECURRING'];

/** Значения `Occurrence.status`. */
const OCCURRENCE_STATUSES: readonly string[] = ['ACTIVE', 'SKIPPED'];

/**
 * Приводит `recurrence` к контрактной форме `Recurrence | null` без нормализации.
 *
 * `null` и отсутствие ключа — одно и то же («одноразовое расписание»): контракт
 * допускает `null`, а колонка `schedules.recurrence` всё равно `NULL`. Внутрь
 * правила клиент не заходит: `interval`, `weekdays` и `end` — серверная
 * семантика (AD-14), и «привести» её значило бы посчитать даты на клиенте.
 */
function readRecurrence(value: unknown): Schedule['recurrence'] | undefined {
  if (value === undefined || value === null) {
    return null;
  }

  if (asRecord(value) === null) {
    return undefined;
  }

  return value as Schedule['recurrence'];
}

/**
 * Разбирает `data` формы `Schedule` (AC1; AD-14, AD-21, AD-40).
 *
 * Проверяется ровно то, что будет записано: идентификаторы, `generation`,
 * `startDate`, `timezone` и `recurrence`. Ни `startDate`, ни `recurrence` не
 * разбираются в даты: календарный день серии хранится строкой (AD-40), а правило
 * повторения — данные, а не алгоритм (AD-14). Несовпадение формы с контрактом —
 * `null`, который вызывающий превращает в типизированный `Unsupported`: писать
 * строку с выдуманными полями запрещено (AD-38).
 */
function readScheduleData(value: unknown): Schedule | null {
  const data = asRecord(value);

  if (data === null) {
    return null;
  }

  const recurrence = readRecurrence(data['recurrence']);

  if (
    !isNonEmptyString(data['id']) ||
    !isNonEmptyString(data['noteId']) ||
    !isPositiveInteger(data['generation']) ||
    !isNonEmptyString(data['startDate']) ||
    !isNonEmptyString(data['timezone']) ||
    recurrence === undefined
  ) {
    return null;
  }

  // Поля собираются поимённо, а не копией: `id` и `noteId` берутся из ответа, а
  // не из `entityId` изменения, — иначе одна доставка могла бы записать
  // расписание чужой заметке.
  return {
    id: data['id'],
    noteId: data['noteId'],
    generation: data['generation'],
    startDate: data['startDate'],
    timezone: data['timezone'],
    recurrence,
  };
}

/**
 * Карта `checklistState` контракта: объект `ULID → boolean` (AC2; AD-20, AD-49).
 *
 * Значения проверяются на `boolean`, потому что карта пишется в колонку как
 * есть: строка `{"item":"true"}` неотличима от `false` при чтении и стала бы
 * тихой подменой. Пустая карта `{}` — валидное значение («ни один пункт не
 * отмечен»); `null` контракт для поля не объявляет, поэтому отсутствие ключа —
 * единственная форма «поля нет».
 */
function readChecklistState(value: unknown): Record<string, boolean> | undefined {
  if (value === undefined) {
    return undefined;
  }

  const record = asRecord(value);

  if (record === null) {
    return undefined;
  }

  for (const checked of Object.values(record)) {
    if (typeof checked !== 'boolean') {
      return undefined;
    }
  }

  return record as Record<string, boolean>;
}

/**
 * Разбирает `data` формы `Occurrence` (AC2; AD-14, AD-20, AD-38, AD-40, AD-49).
 *
 * Неизвестное значение `noteType`/`scheduleKind`/`status` — не повод подставить
 * известное (AD-38), поэтому функция отвечает `null`, а страница не применяется.
 * `localDate` остаётся строкой: это календарный день в таймзоне серии, и
 * разбирать его в `Date` запрещено (AD-40).
 *
 * `checklistState` разрешён только для `CHECKLIST` + `RECURRING`: контракт
 * объявляет поле обязательным ровно в этом случае и запрещённым во всех
 * остальных. Поле «на всякий случай» у `TEXT`/`ONE_TIME` — `null`, то есть
 * `Unsupported`, а не «проигнорируем лишнее»: иначе карта overlay легла бы в
 * строку, где контракт её не допускает (AD-20, AD-49).
 */
function readOccurrenceData(value: unknown): Occurrence | null {
  const data = asRecord(value);

  if (data === null) {
    return null;
  }

  const noteType = data['noteType'];
  const scheduleKind = data['scheduleKind'];
  const status = data['status'];
  const checklistState = readChecklistState(data['checklistState']);

  if (
    !isNonEmptyString(data['id']) ||
    !isNonEmptyString(data['noteId']) ||
    !isNonEmptyString(data['scheduleId']) ||
    typeof noteType !== 'string' ||
    !NOTE_TYPES.includes(noteType) ||
    typeof scheduleKind !== 'string' ||
    !SCHEDULE_KINDS.includes(scheduleKind) ||
    !isNonEmptyString(data['localDate']) ||
    typeof status !== 'string' ||
    !OCCURRENCE_STATUSES.includes(status) ||
    !isPositiveInteger(data['version'])
  ) {
    return null;
  }

  const overlayAllowed = noteType === 'CHECKLIST' && scheduleKind === 'RECURRING';

  if (checklistState !== undefined && !overlayAllowed) {
    return null;
  }

  if (data['checklistState'] !== undefined && checklistState === undefined) {
    return null;
  }

  return {
    id: data['id'],
    noteId: data['noteId'],
    scheduleId: data['scheduleId'],
    noteType,
    scheduleKind,
    localDate: data['localDate'],
    status,
    version: data['version'],
    ...(checklistState === undefined ? {} : { checklistState }),
  } as Occurrence;
}

/**
 * Классифицирует одно изменение по `kind` (AC4, AC6; AD-38).
 *
 * `switch` без `default`: перечислены все восемь видов контракта 1.1.0, а всё,
 * что не совпало ни с одним, выходит из `switch` и становится `unsupported`.
 * Именно поэтому здесь нет ветки, которая «молча пропускает изменение»: сама
 * возможность такого пропуска отсутствует.
 *
 * Форма `data` проверяется здесь же, до транзакции: страница, в которой одно
 * изменение не соответствует контракту, не применяется вовсе — ни одним
 * изменением (AC6). Это касается и `NOTE_UPSERT` с `schedule`: расхождение
 * вложенного расписания с самой заметкой (`schedule.noteId !== data.id`) —
 * `Unsupported`, а не «поверим одному из двух».
 *
 * `ACCESS_REVOKED` проверяется по форме: контракт объявляет `workspaceId` и
 * поколение ≥ 1, но валидатор клиента проверяет только `data`-объект. Барьер с
 * пустым workspace или нечисловым поколением не может быть исполнен честно
 * (неизвестно, что чистить), поэтому он становится `Unsupported` и страница не
 * применяется вовсе — это безопаснее, чем вычистить не то.
 */
export function classifyChange(change: SyncChange): ChangeClass {
  switch (change.kind) {
    case 'NOTE_UPSERT': {
      // Копия ответа целиком: `raw_json` строки — это `Note` со всеми полями,
      // включая те, которых эта сборка не знает (AD-38).
      const note: NoteInput = { ...change.data };
      const rawSchedule = (change.data as unknown as Readonly<Record<string, unknown>>)[
        'schedule'
      ];
      const schedule = rawSchedule === undefined || rawSchedule === null
        ? null
        : readScheduleData(rawSchedule);

      if (
        (rawSchedule !== undefined && rawSchedule !== null && schedule === null) ||
        (schedule !== null && schedule.noteId !== note.id)
      ) {
        return { kind: 'unsupported', changeId: change.changeId, changeKind: change.kind };
      }

      return {
        kind: 'note-upsert',
        changeId: change.changeId,
        workspaceId: change.data.workspaceId,
        note,
        schedule,
      };
    }
    case 'TOMBSTONE': {
      const data = change.data as unknown as Readonly<Record<string, unknown>>;
      const entityType = data['entityType'];
      const workspaceId = data['workspaceId'];

      // Заметке нужен `workspaceId` и точные метки: по ним пишется корзина и
      // `purgeAfter`, который показывается, а не вычисляется (AD-46).
      if (entityType === 'NOTE') {
        return {
          kind: 'tombstone',
          changeId: change.changeId,
          noteId: change.entityId,
          workspaceId: change.data.workspaceId,
          deletedAt: change.data.deletedAt,
          purgeAfter: change.data.purgeAfter,
          updatedAt: change.changedAt,
        };
      }

      if (
        (entityType === 'SCHEDULE' || entityType === 'OCCURRENCE') &&
        isNonEmptyString(workspaceId) &&
        isNonEmptyString(change.entityId)
      ) {
        return entityType === 'SCHEDULE'
          ? {
              kind: 'schedule-tombstone',
              changeId: change.changeId,
              workspaceId,
              scheduleId: change.entityId,
            }
          : {
              kind: 'occurrence-tombstone',
              changeId: change.changeId,
              workspaceId,
              occurrenceId: change.entityId,
            };
      }

      // Неизвестный `entityType` — не «вид без таблицы», а значение вне
      // контракта: удалять нечего, но и делать вид, что изменение понято,
      // нельзя (AD-38).
      return { kind: 'unsupported', changeId: change.changeId, changeKind: change.kind };
    }
    case 'WORKSPACE_LIFECYCLE': {
      if (STOPPED_WORKSPACE_LIFECYCLES.includes(change.data.lifecycle)) {
        return {
          kind: 'workspace-stopped',
          changeId: change.changeId,
          workspaceId: change.data.id,
        };
      }

      return {
        kind: 'classified',
        changeId: change.changeId,
        changeKind: change.kind,
        workspaceId: change.data.id,
      };
    }
    case 'WORKSPACE_UPSERT':
      return {
        kind: 'classified',
        changeId: change.changeId,
        changeKind: change.kind,
        workspaceId: change.data.id,
      };
    case 'MEMBERSHIP_UPSERT':
      return {
        kind: 'classified',
        changeId: change.changeId,
        changeKind: change.kind,
        workspaceId: change.data.workspaceId,
      };
    case 'SCHEDULE_UPSERT': {
      const schedule = readScheduleData(change.data);

      // `note_id` берётся из `data.noteId`, но `entityId` изменения обязан
      // называть ту же заметку: серверная команда расписания адресует заметку
      // (AD-21, E7-S3), и расхождение означает, что ответ противоречит себе.
      if (schedule === null || schedule.noteId !== change.entityId) {
        return { kind: 'unsupported', changeId: change.changeId, changeKind: change.kind };
      }

      return { kind: 'schedule-upsert', changeId: change.changeId, schedule };
    }
    case 'OCCURRENCE_UPSERT': {
      const occurrence = readOccurrenceData(change.data);

      // У occurrence свой агрегат (AD-49): `entityId` — серверный id строки.
      if (occurrence === null || occurrence.id !== change.entityId) {
        return { kind: 'unsupported', changeId: change.changeId, changeKind: change.kind };
      }

      return { kind: 'occurrence-upsert', changeId: change.changeId, occurrence };
    }
    case 'ACCESS_REVOKED': {
      const data = change.data as unknown as Readonly<Record<string, unknown>>;
      const workspaceId = data['workspaceId'];
      const generation = data['authorizationGeneration'];

      if (
        typeof workspaceId !== 'string' ||
        workspaceId.length === 0 ||
        typeof generation !== 'number' ||
        !Number.isInteger(generation) ||
        generation < 1
      ) {
        return {
          kind: 'unsupported',
          changeId: change.changeId,
          changeKind: change.kind,
        };
      }

      // `invalidates` необязателен для клиента: его отсутствие — fail-safe «весь
      // workspace» (AC4), а не повод не исполнять барьер.
      const rawInvalidates = data['invalidates'];
      const invalidates = Array.isArray(rawInvalidates)
        ? rawInvalidates.filter((scope): scope is string => typeof scope === 'string')
        : [];

      return {
        kind: 'barrier',
        changeId: change.changeId,
        workspaceId,
        authorizationGeneration: generation,
        invalidates,
      };
    }
  }

  // Сюда доходит только вид вне контракта 1.1.0: приведение сужено до строки,
  // потому что объединение контракта уже исчерпано выше.
  const unknown = change as { readonly kind?: unknown; readonly changeId?: unknown };

  return {
    kind: 'unsupported',
    changeId: asText(unknown.changeId),
    changeKind: asText(unknown.kind),
  };
}

/**
 * Строит план страницы: дедупликация по `changeId`, классификация, поиск
 * барьеров и неизвестного вида (AC5, AC6).
 *
 * Дедупликация — в пределах страницы и по первому вхождению: повторная доставка
 * того же `changeId` не ошибка контракта, а нормальный повтор, и второй эффект ей
 * не положен (AC5). Барьеры ищутся по всей странице до применения: `ACCESS_REVOKED`
 * в середине массива обязан вычистить workspace целиком, а не оставить
 * применёнными изменения до себя (AC1 S5). Барьеры одного workspace схлопываются
 * в один: второй прогон purge того же workspace ничего не добавил бы.
 */
export function classifyPage(changes: readonly SyncChange[]): PagePlan {
  const seen = new Set<string>();
  const entries: ChangeClass[] = [];
  const countsByKind: Record<string, number> = {};
  const barriers: Extract<ChangeClass, { readonly kind: 'barrier' }>[] = [];
  const barrierWorkspaces = new Set<string>();

  let duplicates = 0;
  let unsupported: PagePlan['unsupported'] = null;

  for (const change of changes) {
    if (seen.has(change.changeId)) {
      duplicates += 1;
      continue;
    }

    seen.add(change.changeId);

    const entry = classifyChange(change);
    entries.push(entry);

    const changeKind = typeof change.kind === 'string' ? change.kind : '';
    countsByKind[changeKind] = (countsByKind[changeKind] ?? 0) + 1;

    if (entry.kind === 'barrier' && !barrierWorkspaces.has(entry.workspaceId)) {
      barrierWorkspaces.add(entry.workspaceId);
      barriers.push(entry);
    }

    if (entry.kind === 'unsupported' && unsupported === null) {
      unsupported = entry;
    }
  }

  return { entries, duplicates, countsByKind, barriers, unsupported };
}

/**
 * Применяет `NOTE_UPSERT` внутри открытой транзакции страницы (AC4; E7-S2, AC4).
 *
 * Порядок внутри изменения — часть AC: сначала строка заметки (guard по
 * `version`), затем приведение `schedules` к `Note.schedule` той же транзакцией.
 * Приведение выполняется **только если строка записана**: старая доставка
 * `NOTE_UPSERT` не имеет права снести более новое расписание, а `schedules` и
 * `raw_json.schedule` у неё уже согласованы.
 *
 * При `schedule: null` строка расписания удаляется вместе с occurrence этой пары:
 * «расписания нет» — состояние, а не отсутствие изменения (AC4).
 */
export async function applyNoteUpsert(
  tx: SqlDriver,
  entry: Extract<ChangeClass, { readonly kind: 'note-upsert' }>,
  options: { readonly now?: () => number } = {},
): Promise<{ readonly written: boolean; readonly existed: boolean }> {
  const outcome = await upsertProjectionNote(tx, entry.note);

  if (outcome.written) {
    await synchronizeScheduleProjection(tx, entry.note.id, entry.schedule);
  }
  // `PURGING` — серверный сигнал очистки (E6-S8, AC5; AD-46): заметка больше не
  // редактируется и не показывается, а её контент удаляется той же транзакцией
  // страницы. Своего таймера у клиента нет — сигнал и есть основание.
  if (entry.note.lifecycle === 'PURGING') {
    await purgeNoteInTransaction(tx, entry.note.id, options.now);
  }

  return outcome;
}

/**
 * Приводит `schedules` и `raw_json.schedule` заметки к одному подтверждённому
 * ответу (E7-S2, AC4).
 *
 * Две стороны одного факта пишутся вместе и в одной транзакции: строка
 * `schedules` (guard по `generation`) и поле `schedule` в `raw_json` заметки.
 * Если входящее правило проиграло guard'у, в проекции остаётся более новое — и
 * `raw_json` приводится именно к нему, иначе `SCHEDULE_UPSERT` сделал бы заметку
 * устаревшей, а «два ответа на один вопрос» — ровно то, что AC4 запрещает.
 *
 * `null` — «расписания нет»: строка удаляется вместе с occurrence этой пары
 * (расписание без дат — половина состояния, а даты без расписания не бывают).
 */
async function synchronizeScheduleProjection(
  tx: SqlDriver,
  noteId: string,
  schedule: Schedule | null,
): Promise<ProjectionWriteOutcome> {
  const current = await readScheduleByNote(tx, noteId);

  if (schedule === null) {
    if (current !== null) {
      await deleteOccurrencesBySchedule(tx, current.id);
      await deleteScheduleByNote(tx, noteId);
    }

    await writeNoteScheduleFieldInTransaction(tx, noteId, null);

    return { written: current !== null, existed: current !== null };
  }

  const outcome = await upsertSchedule(tx, schedule);

  // Смена `id` расписания (контракт её не разрешает, но проверить это должен
  // сервер) означает другое расписание: даты прежнего `id` не принадлежат
  // новому и остались бы occurrence без расписания, которого не бывает (AC3).
  if (outcome.written && current !== null && current.id !== schedule.id) {
    await deleteOccurrencesBySchedule(tx, current.id);
  }

  // Эффективное значение читается после записи: оно же ложится в `raw_json`,
  // поэтому инвариант «`schedules` = `raw_json.schedule`» держится и при
  // проигранном guard'е, и при смене `id`.
  const effective = await readScheduleByNote(tx, noteId);

  await writeNoteScheduleFieldInTransaction(tx, noteId, effective);

  return outcome;
}

/**
 * Применяет `TOMBSTONE` внутри открытой транзакции страницы (AC4).
 *
 * Имя отличается от `applyTombstone` репозитория намеренно: там — запись одной
 * строки по полям, здесь — шаг плана страницы. Две функции с одним именем и
 * разными обязанностями было бы легко перепутать при импорте.
 */
export async function applyTombstoneChange(
  tx: SqlDriver,
  entry: Extract<ChangeClass, { readonly kind: 'tombstone' }>,
): Promise<{ readonly written: boolean; readonly existed: boolean }> {
  return applyTombstone(tx, {
    noteId: entry.noteId,
    deletedAt: entry.deletedAt,
    purgeAfter: entry.purgeAfter,
    updatedAt: entry.updatedAt,
  });
}

/**
 * Применяет `SCHEDULE_UPSERT` внутри открытой транзакции страницы (E7-S2, AC1).
 *
 * Guard по `generation` — в репозитории; здесь же держится второй ответ:
 * `raw_json.schedule` заметки приводится к тому, что реально легло в `schedules`
 * (включая случай, когда доставка проиграла guard'у). Заметки может ещё не быть
 * локально — тогда проекция расписания создаётся, а `raw_json` не трогается:
 * выдумывать заметку из расписания запрещено (проекция — подтверждённое, AD-24).
 */
export async function applyScheduleUpsert(
  tx: SqlDriver,
  entry: Extract<ChangeClass, { readonly kind: 'schedule-upsert' }>,
): Promise<{ readonly written: boolean; readonly existed: boolean }> {
  return synchronizeScheduleProjection(tx, entry.schedule.noteId, entry.schedule);
}

/**
 * Запись одного подтверждённого occurrence — **общий** шаг страницы и окна (AR8).
 *
 * Одна и та же функция стоит на двух дорогах: `OCCURRENCE_UPSERT` страницы pull
 * (ниже) и элемент ответа `GET /notes/{noteId}/occurrences` (E7-S6). Guard по
 * `version` живёт в репозитории, поэтому окно не может перетереть более новый
 * агрегат, а повторная доставка того же элемента не даёт второго эффекта.
 *
 * Почему это функция, а не строка в двух местах. «Второй путь записи» начинается
 * ровно с копии вызова: копия переживает изменение guard'а и расходится с
 * оригиналом молча. Здесь копии нет — оба вызова идут через этот шаг.
 */
async function writeOccurrenceInTransaction(
  tx: SqlDriver,
  occurrence: Occurrence,
): Promise<ProjectionWriteOutcome> {
  return upsertOccurrence(tx, occurrence);
}

/** Применяет `OCCURRENCE_UPSERT` внутри открытой транзакции страницы (AC2). */
export async function applyOccurrenceUpsert(
  tx: SqlDriver,
  entry: Extract<ChangeClass, { readonly kind: 'occurrence-upsert' }>,
): Promise<{ readonly written: boolean; readonly existed: boolean }> {
  return writeOccurrenceInTransaction(tx, entry.occurrence);
}

/** Вход окна occurrence: заметка запроса и `items` ответа (E7-S6, AC2). */
export interface OccurrenceWindowApplyInput {
  /** `noteId` из пути запроса: строка чужой заметки в ответ не применяется. */
  readonly noteId: string;
  /**
   * `items` ответа как есть.
   *
   * Тип — `unknown`-элементы, а не `Occurrence`: форма проверяется здесь тем же
   * разбором (`readOccurrenceData`), что и у страницы. Клиент проверил только
   * наличие полей и типов, а известность enum — решение движка (AD-38).
   */
  readonly occurrences: readonly unknown[];
}

/** Итог применения окна — только счётчики, ни контента (AD-39). */
export interface OccurrenceWindowApplyResult {
  /** Строк проекции записано (вставка или обновление). */
  readonly applied: number;
  /** Элементов применено без записи: `version` не выше сохранённой. */
  readonly ignored: number;
  /** Элементов не применено: доступ к workspace отозван (AD-32). */
  readonly fenced: number;
}

/**
 * Применяет `items` окна `GET /notes/{noteId}/occurrences` (E7-S6, AC2; AR8).
 *
 * Три свойства, которые здесь держатся и проверяются тестом «окно и страница
 * дают одинаковую строку»:
 * - **та же форма, тот же отказ.** Каждый элемент проходит `readOccurrenceData` —
 *   тот же разбор, что у `OCCURRENCE_UPSERT`; неизвестное значение enum,
 *   расхождение `noteId` с путём запроса или поле `checklistState` там, где
 *   контракт его запрещает, — типизированный `Unsupported`, и тогда не пишется
 *   **ни один** элемент (ответ применяется целиком, AD-25);
 * - **та же запись.** Строки пишет `writeOccurrenceInTransaction`, то есть
 *   `upsertOccurrence` с guard'ом по `version`; второго SQL нет;
 * - **тот же fence.** Отозванный workspace не получает строк: workspace
 *   выводится из `notes` по `noteId`, как у страницы (у `occurrences` нет
 *   `workspace_id`). Заметки может не быть локально — тогда ограничивать нечего,
 *   и это ограничение названо, а не замаскировано (см. `workspaceOf`).
 *
 * Транзакция — ровно одна и эксклюзивная (AD-25): либо в проекции лежат все
 * элементы ответа, либо ни одного. Курсор окно не двигает — это чтение, а не шаг
 * сессии (AD-30).
 */
export async function applyOccurrenceUpsertsInTransaction(
  driver: SqlDriver,
  input: OccurrenceWindowApplyInput,
): Promise<OccurrenceWindowApplyResult> {
  const occurrences: Occurrence[] = [];

  for (const item of input.occurrences) {
    const occurrence = readOccurrenceData(item);

    if (occurrence === null || occurrence.noteId !== input.noteId) {
      // Сообщение без значений полей: дата и id — не контент для лога, но и
      // сообщение об ошибке не место для них (AD-39).
      throw new ChangesError(
        'UNSUPPORTED_CHANGE_KIND',
        'Occurrence window item does not match the Occurrence contract',
      );
    }

    occurrences.push(occurrence);
  }

  return driver.withExclusiveTransaction(async (tx) => {
    const workspaceId = await readNoteWorkspaceId(tx, input.noteId);

    if (workspaceId !== null && isWorkspaceFenced(workspaceId)) {
      return { applied: 0, ignored: 0, fenced: occurrences.length };
    }

    let applied = 0;
    let ignored = 0;

    for (const occurrence of occurrences) {
      const outcome = await writeOccurrenceInTransaction(tx, occurrence);

      if (outcome.written) applied += 1;
      else ignored += 1;
    }

    return { applied, ignored, fenced: 0 };
  });
}

/**
 * Применяет `TOMBSTONE` с `entityType = 'SCHEDULE'` (AC3).
 *
 * Удаление расписания уносит **все** его occurrence: расписание без дат — ещё
 * половина состояния, а дата без расписания не бывает. Строка `schedules`
 * читается до удаления, чтобы убрать её же из `raw_json` заметки: иначе
 * `schedules` и `raw_json.schedule` разошлись бы навсегда (AC4).
 *
 * Строка для незнакомого локально расписания не создаётся — удаление без upsert
 * существование не подтверждает. Повторное применение не меняет ни одной строки.
 */
export async function applyScheduleTombstone(
  tx: SqlDriver,
  entry: Extract<ChangeClass, { readonly kind: 'schedule-tombstone' }>,
): Promise<{ readonly written: boolean; readonly existed: boolean }> {
  const schedule = await readScheduleById(tx, entry.scheduleId);

  await deleteOccurrencesBySchedule(tx, entry.scheduleId);
  const removed = await deleteScheduleById(tx, entry.scheduleId);

  if (schedule !== null) {
    await writeNoteScheduleFieldInTransaction(tx, schedule.noteId, null);
  }

  return { written: removed > 0, existed: schedule !== null };
}

/** Применяет `TOMBSTONE` с `entityType = 'OCCURRENCE'` (AC3): одна строка по `id`. */
export async function applyOccurrenceTombstone(
  tx: SqlDriver,
  entry: Extract<ChangeClass, { readonly kind: 'occurrence-tombstone' }>,
): Promise<{ readonly written: boolean; readonly existed: boolean }> {
  const removed = await deleteOccurrence(tx, entry.occurrenceId);

  return { written: removed > 0, existed: removed > 0 };
}

/**
 * Workspace, к которому относится изменение; `null` — вид его не называет (AC8).
 *
 * У `SCHEDULE_UPSERT`/`OCCURRENCE_UPSERT` workspace в изменении не приходит
 * (контракт его не объявляет), и он выводится из `notes` по `noteId`. Заметки
 * может не быть — тогда workspace неизвестен, fence применить не к чему, и это
 * названо ограничением, а не замаскировано: барьер чистит обе таблицы по id
 * заметок, а строка расписания знакомой заметки всё равно попадает под fence.
 */
async function workspaceOf(
  tx: SqlDriver,
  entry: ChangeClass,
): Promise<string | null> {
  switch (entry.kind) {
    case 'note-upsert':
    case 'tombstone':
    case 'workspace-stopped':
    case 'barrier':
    case 'schedule-tombstone':
    case 'occurrence-tombstone':
      return entry.workspaceId;
    case 'classified':
      return entry.workspaceId ?? null;
    case 'schedule-upsert':
      return readNoteWorkspaceId(tx, entry.schedule.noteId);
    case 'occurrence-upsert':
      return readNoteWorkspaceId(tx, entry.occurrence.noteId);
    case 'unsupported':
      return null;
  }
}

const SELECT_NOTE_WORKSPACE_SQL = 'SELECT workspace_id FROM notes WHERE id = ?';

/** Workspace заметки из проекции; `null` — строки нет (AC8). */
async function readNoteWorkspaceId(tx: SqlDriver, noteId: string): Promise<string | null> {
  const rows = await tx.getAll<{ workspace_id: string }>(SELECT_NOTE_WORKSPACE_SQL, [noteId]);

  return rows[0]?.workspace_id ?? null;
}

/** Заметка, к которой относится изменение; `null` — вид её не называет (AC8). */
function noteIdOf(entry: ChangeClass): string | null {
  switch (entry.kind) {
    case 'note-upsert':
      return entry.note.id;
    case 'tombstone':
      return entry.noteId;
    case 'schedule-upsert':
      return entry.schedule.noteId;
    case 'occurrence-upsert':
      return entry.occurrence.noteId;
    case 'schedule-tombstone':
    case 'occurrence-tombstone':
    case 'workspace-stopped':
    case 'classified':
    case 'barrier':
    case 'unsupported':
      return null;
  }
}

/**
 * Применяет страницу одной эксклюзивной транзакцией (AC3 S4, AC1 S5; AD-25).
 *
 * Порядок — часть AC:
 * 1. fence и закрытие сокетов (шаги 1–2 барьера) — **до** транзакции;
 * 2. внутри транзакции: маркеры читаются первыми (после рестарта набор в памяти
 *    пуст, а durable-маркер знает, что доступ отозван); страница с поколением
 *    выше маркера снимает его и возвращает workspace;
 * 3. изменения применяются в порядке массива; изменения отозванного workspace
 *    не применяются и считаются `fenced` (AC8);
 * 4. на позиции барьера — контент → проекция → команды → маркер (шаги 3–6);
 * 5. `nextCursor`, `watermark` и `authorization_generation` — последней строкой
 *    той же транзакции.
 *
 * Шаги 3–6 барьера и запись курсора идут одной транзакцией: падение любого из
 * них откатывает все. Fence и закрытые сокеты не откатываются — они не в базе,
 * и это правильно: доступ уже отозван (AC1).
 */
export async function applyPageInTransaction(
  driver: SqlDriver,
  input: PageApplyInput,
): Promise<PageApplyResult> {
  const { plan } = input;

  if (plan.unsupported !== null) {
    throw new ChangesError(
      'UNSUPPORTED_CHANGE_KIND',
      `Page carries unsupported change kind ${plan.unsupported.changeKind}`,
    );
  }

  const barrierWorkspaces = new Set(plan.barriers.map((barrier) => barrier.workspaceId));

  // (1) fence и (2) сокеты — до транзакции: fence обязан стоять до первого
  // чтения данных workspace, сокет — закрыться до первого DELETE (AC1, AC3).
  const prepared = new Map<string, PreparedAccessRevoked>();
  for (const barrier of plan.barriers) {
    const ready = await prepareAccessRevoked(driver, {
      userId: input.userId,
      workspaceId: barrier.workspaceId,
      authorizationGeneration: barrier.authorizationGeneration,
      invalidates: barrier.invalidates,
      now: input.now,
    });

    prepared.set(barrier.workspaceId, ready);
  }

  /** Маркеры, которые остались в силе: после коммита они наполняют fence (AC6). */
  const hydrateAfterCommit: string[] = [];

  const result = await driver.withExclusiveTransaction(async (tx) => {
    const markers = new Map(
      (await readAccessRevocations(tx)).map((marker) => [marker.workspaceId, marker]),
    );

    // Страница с поколением выше маркера — первая страница нового доступа:
    // маркер снимается этой же транзакцией (AC6, AD-32). Барьер и
    // `WORKSPACE_LIFECYCLE` нового доступа не доказывают и не снимают ничего.
    const refreshed = new Set<string>();
    for (const entry of plan.entries) {
      if (entry.kind === 'barrier' || entry.kind === 'workspace-stopped') {
        continue;
      }

      const workspaceId = await workspaceOf(tx, entry);

      if (workspaceId === null || barrierWorkspaces.has(workspaceId)) {
        continue;
      }

      const marker = markers.get(workspaceId);

      if (marker === undefined) {
        continue;
      }

      if (input.authorizationGeneration > marker.authorizationGeneration) {
        refreshed.add(workspaceId);
      }
    }

    for (const workspaceId of refreshed) {
      await deleteAccessRevocationsInTransaction(
        tx,
        workspaceId,
        input.authorizationGeneration,
      );
      markers.delete(workspaceId);
    }

    // Отозванным считается всё, что зафенсено в процессе, пришло барьером или
    // имеет durable-маркер. `refreshed` — единственное исключение (AC6).
    const isFenced = (workspaceId: string): boolean => {
      if (barrierWorkspaces.has(workspaceId)) return true;
      if (refreshed.has(workspaceId)) return false;

      return isWorkspaceFenced(workspaceId) || markers.has(workspaceId);
    };

    const stopped = new Set(input.stoppedWorkspaces ?? []);
    const purges: AccessRevokedOutcome[] = [];

    /**
     * Заметки, которые барьер этой страницы вычистил.
     *
     * Нужны потому, что после чистки строки `notes` уже нет, а `SCHEDULE_UPSERT`/
     * `OCCURRENCE_UPSERT` не несут `workspaceId`: без этого набора изменение,
     * пришедшее в той же странице **после** барьера, выглядело бы как «заметка
     * ещё не доставлена» и записалось бы в проекцию отозванного доступа (AC8 S5).
     */
    const purgedNoteIds = new Set<string>();

    for (const ready of prepared.values()) {
      for (const noteId of ready.noteIds) {
        purgedNoteIds.add(noteId);
      }
    }

    let applied = 0;
    let ignored = 0;
    let classified = 0;
    let skipped = 0;
    let fenced = 0;

    /**
     * Причина не применять изменение: отозванный доступ или остановленный
     * workspace (AC8 S5, AC6 S4). `null` — применять.
     *
     * Одна проверка на все потребляемые виды: `SCHEDULE_UPSERT`/
     * `OCCURRENCE_UPSERT` не несут workspace, и он выводится из `notes` по
     * `noteId`. Если заметки уже нет (её вычистил барьер этой же страницы), вид
     * относится к отозванному доступу по набору `purgedNoteIds`. Заметки,
     * которой не было и до страницы, в наборе нет: тогда ограничивать нечего, и
     * изменение применяется — ограничение названо в `workspaceOf`.
     */
    const skipReason = async (entry: ChangeClass): Promise<'fenced' | 'stopped' | null> => {
      const workspaceId = await workspaceOf(tx, entry);

      if (workspaceId === null) {
        const noteId = noteIdOf(entry);

        return noteId !== null && purgedNoteIds.has(noteId) ? 'fenced' : null;
      }

      if (isFenced(workspaceId)) return 'fenced';
      if (stopped.has(workspaceId)) return 'stopped';

      return null;
    };

    /**
     * Применяет изменение, у которого есть строка проекции; `true` — она записана.
     *
     * `switch` без `default` и без «молчаливого» исхода: объединение исчерпано
     * перечисленными видами, поэтому необработанный вид был бы ошибкой типов, а
     * не пропуском. Счётчики (`applied`/`ignored`) считает вызывающий — они
     * одинаковы для всех видов, и дублировать их по веткам значило бы дать пяти
     * видам пять мест, где счётчик может разойтись.
     */
    const applyEntry = async (entry: ProjectionChange): Promise<boolean> => {
      switch (entry.kind) {
        case 'note-upsert':
          return (await applyNoteUpsert(tx, entry, { now: input.now })).written;
        case 'tombstone':
          return (await applyTombstoneChange(tx, entry)).written;
        case 'schedule-upsert':
          return (await applyScheduleUpsert(tx, entry)).written;
        case 'occurrence-upsert':
          return (await applyOccurrenceUpsert(tx, entry)).written;
        case 'schedule-tombstone':
          return (await applyScheduleTombstone(tx, entry)).written;
        case 'occurrence-tombstone':
          // Удаление без upsert существование не подтверждает: строка для
          // незнакомой локально occurrence не создаётся (AC3).
          return (await applyOccurrenceTombstone(tx, entry)).written;
      }

      // Недостижимо: объединение исчерпано выше. Ветка нужна, чтобы отсутствие
      // обработки вида стало отказом страницы, а не пустой записью.
      throw new ChangesError(
        'UNSUPPORTED_CHANGE_KIND',
        'Projection change cannot be applied',
      );
    };

    for (const entry of plan.entries) {
      if (entry.kind === 'workspace-stopped') {
        stopped.add(entry.workspaceId);
        classified += 1;
        continue;
      }

      if (entry.kind === 'classified') {
        classified += 1;
        continue;
      }

      if (entry.kind === 'barrier') {
        const ready = prepared.get(entry.workspaceId);

        if (ready === undefined) {
          // Недостижимо: `prepared` наполняется по тому же списку барьеров.
          throw new Error('access barrier was not prepared before the transaction');
        }

        const purged = await applyAccessRevokedInTransaction(
          tx,
          {
            userId: input.userId,
            workspaceId: entry.workspaceId,
            authorizationGeneration: entry.authorizationGeneration,
            invalidates: entry.invalidates,
            now: input.now,
          },
          ready,
        );

        purges.push({
          workspaceId: entry.workspaceId,
          authorizationGeneration: entry.authorizationGeneration,
          invalidates: [...entry.invalidates],
          scope: purged.scope,
          counts: { ...purged.counts, socketsClosed: ready.socketsClosed },
          trace: [...ready.trace, ...purged.trace],
        });
        continue;
      }

      if (entry.kind === 'unsupported') {
        // Недостижимо: такой план отсечён проверкой до транзакции. Ветка нужна,
        // чтобы сужение покрывало объединение целиком и не появилось `default`,
        // которое молча пропускает изменение.
        throw new ChangesError(
          'UNSUPPORTED_CHANGE_KIND',
          `Change ${entry.changeId.length} chars long cannot be applied`,
        );
      }

      const reason = await skipReason(entry);

      if (reason === 'fenced') {
        fenced += 1;
        continue;
      }

      if (reason === 'stopped') {
        skipped += 1;
        continue;
      }

      if (await applyEntry(entry)) applied += 1;
      else ignored += 1;
    }

    // Курсор, watermark и поколение — последней строкой той же транзакции (AC3).
    await writeSyncStateInTransaction(tx, {
      userId: input.userId,
      cursor: input.nextCursor,
      watermark: input.watermark,
      authorizationGeneration: input.authorizationGeneration,
    });

    for (const workspaceId of markers.keys()) {
      hydrateAfterCommit.push(workspaceId);
    }

    return {
      applied,
      ignored,
      classified,
      skipped,
      fenced,
      stoppedWorkspaces: [...stopped],
      purges,
      unfenced: [...refreshed],
    };
  });

  // После коммита: снятые маркеры освобождают workspace, оставшиеся наполняют
  // набор в памяти (рестарт не должен оставить отозванный workspace открытым).
  for (const workspaceId of hydrateAfterCommit) {
    fenceWorkspace(workspaceId);
  }

  for (const workspaceId of result.unfenced) {
    unfenceWorkspace(workspaceId);
  }

  return result;
}
