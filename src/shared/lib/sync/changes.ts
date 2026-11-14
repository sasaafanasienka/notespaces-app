/**
 * Применение страницы change feed: классификация, дедупликация и запись
 * (E6-S4; AD-7, AD-25, AD-30, AD-38).
 *
 * Модуль отвечает ровно за две вещи:
 * - **классификация** изменения по `kind` без `default`-ветки: неизвестный вид
 *   становится типизированным `Unsupported`, а не пропускается молча (AC6);
 * - **применение страницы одной эксклюзивной транзакцией**: изменения в порядке
 *   массива, затем `nextCursor`, `watermark` и `authorization_generation` — той же
 *   транзакцией (AC3, AD-25). Падение на любом шаге откатывает всё.
 *
 * Чего здесь нет и почему:
 * - **своего цикла по страницам и сетевого вызова.** `pull.ts` решает, когда
 *   звать; здесь нет ни клиента, ни `fetch`, ни ретраев.
 * - **барьера `ACCESS_REVOKED`.** Барьер приходит страницей pull, и здесь он
 *   только типизированно останавливает страницу: ни одно изменение не
 *   применяется, курсор не двигается. Полная обработка (fence, сокеты,
 *   вычищение, команды, маркер) — E6-S5, и она меняет именно эту точку.
 * - **строки `notes` для видов без локальной таблицы.** `WORKSPACE_*`,
 *   `MEMBERSHIP_*`, `SCHEDULE_UPSERT`, `OCCURRENCE_UPSERT` классифицируются и
 *   считаются, но пустых таблиц «на будущее» не создаётся (AC6).
 * - **таблицы `change_id`.** Идемпотентность держится на монотонности
 *   `version`/`lifecycle` и порядке страницы (AC5); отдельного носителя
 *   идентификаторов доставки нет.
 */

import type { SyncChange, SyncChangeKind } from '../../api';
import {
  applyTombstone,
  upsertProjectionNote,
  type NoteInput,
  type SqlDriver,
} from '../storage';
import { writeSyncStateInTransaction } from './state';

/**
 * Жизненные циклы workspace, после которых pull прекращает его изменения
 * (AD-32, AC6).
 *
 * `DELETING` и `TOMBSTONED` — «остановлен»: изменения этого workspace в этом
 * процессе не применяются, тикеты для его заметок не запрашиваются (S7).
 * Данные при этом **не** чистятся: чистка — следствие `ACCESS_REVOKED` (S5), а
 * не `WORKSPACE_LIFECYCLE`.
 */
const STOPPED_WORKSPACE_LIFECYCLES: readonly string[] = ['DELETING', 'TOMBSTONED'];

/** Коды типизированных отказов применения страницы (AC6; AD-38). */
export const CHANGES_ERROR_CODES = [
  'AUTHORIZATION_BARRIER',
  'UNSUPPORTED_CHANGE_KIND',
] as const;

/** Код отказа применения страницы. */
export type ChangesErrorCode = (typeof CHANGES_ERROR_CODES)[number];

/**
 * Страница не может быть применена (AC6).
 *
 * Отдельный класс, а не общий `Error`: вызывающий обязан различать «барьер
 * авторизации», «неизвестный вид», и «база отказала», не разбирая сообщение. В
 * сообщении — только вид изменения и его `changeId`-длина: ни `data`, ни текста
 * заметки (AD-39).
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
 * строк не создаёт. `barrier` и `unsupported` до применения не доходят: страница
 * останавливается до транзакции.
 */
export type ChangeClass =
  | {
      readonly kind: 'note-upsert';
      readonly changeId: string;
      readonly workspaceId: string;
      readonly note: NoteInput;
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
      readonly kind: 'workspace-stopped';
      readonly changeId: string;
      readonly workspaceId: string;
    }
  | {
      readonly kind: 'classified';
      readonly changeId: string;
      readonly changeKind: SyncChangeKind;
    }
  | {
      readonly kind: 'barrier';
      readonly changeId: string;
      readonly workspaceId: string;
      readonly authorizationGeneration: number;
    }
  | {
      readonly kind: 'unsupported';
      readonly changeId: string;
      readonly changeKind: string;
    };

/** План страницы: что применять, что считать и на чём остановиться (AC5, AC6). */
export interface PagePlan {
  /** Уникальные изменения в порядке массива (первое вхождение `changeId`). */
  readonly entries: readonly ChangeClass[];
  /** Сколько изменений отброшено как повтор `changeId` в этой же странице. */
  readonly duplicates: number;
  /** Сколько изменений каждого вида пришло (уникальных). */
  readonly countsByKind: Readonly<Record<string, number>>;
  /** Барьер авторизации: страница не применяется вовсе (AC6). */
  readonly barrier: Extract<ChangeClass, { readonly kind: 'barrier' }> | null;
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
  /** Изменений пропущено: workspace остановлен (AC6). */
  readonly skipped: number;
  /** Набор остановленных workspace после страницы. */
  readonly stoppedWorkspaces: readonly string[];
}

/** Вход применения страницы: изменения и состояние, которое пишется с ними (AC3). */
export interface PageApplyInput {
  /** Пользователь текущей сессии — ключ `sync_state` (AD-37). */
  readonly userId: string;
  /** План страницы; барьер и неизвестный вид останавливают применение. */
  readonly plan: PagePlan;
  /** `nextCursor` применённой страницы. */
  readonly nextCursor: string;
  /** `watermark` применённой страницы. */
  readonly watermark: string;
  /** `authorizationGeneration` страницы; только растёт (AC7). */
  readonly authorizationGeneration: number;
  /** Уже остановленные workspace: их изменения не применяются (AC6). */
  readonly stoppedWorkspaces?: ReadonlySet<string>;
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

/**
 * Классифицирует одно изменение по `kind` (AC4, AC6; AD-38).
 *
 * `switch` без `default`: перечислены все восемь видов контракта 1.1.0, а всё,
 * что не совпало ни с одним, выходит из `switch` и становится `unsupported`.
 * Именно поэтому здесь нет ветки, которая «молча пропускает изменение»: сама
 * возможность такого пропуска отсутствует.
 */
export function classifyChange(change: SyncChange): ChangeClass {
  switch (change.kind) {
    case 'NOTE_UPSERT':
      return {
        kind: 'note-upsert',
        changeId: change.changeId,
        workspaceId: change.data.workspaceId,
        // Копия ответа целиком: `raw_json` строки — это `Note` со всеми полями,
        // включая те, которых эта сборка не знает (AD-38).
        note: { ...change.data },
      };
    case 'TOMBSTONE': {
      // У расписаний и occurrence нет локальной таблицы: они считаются, но
      // строку `notes` не создают (AC6).
      if (change.data.entityType !== 'NOTE') {
        return { kind: 'classified', changeId: change.changeId, changeKind: change.kind };
      }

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
    case 'WORKSPACE_LIFECYCLE': {
      if (STOPPED_WORKSPACE_LIFECYCLES.includes(change.data.lifecycle)) {
        return {
          kind: 'workspace-stopped',
          changeId: change.changeId,
          workspaceId: change.data.id,
        };
      }

      return { kind: 'classified', changeId: change.changeId, changeKind: change.kind };
    }
    case 'WORKSPACE_UPSERT':
    case 'MEMBERSHIP_UPSERT':
    case 'SCHEDULE_UPSERT':
    case 'OCCURRENCE_UPSERT':
      return { kind: 'classified', changeId: change.changeId, changeKind: change.kind };
    case 'ACCESS_REVOKED':
      return {
        kind: 'barrier',
        changeId: change.changeId,
        workspaceId: change.data.workspaceId,
        authorizationGeneration: change.data.authorizationGeneration,
      };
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
 * барьера и неизвестного вида (AC5, AC6).
 *
 * Дедупликация — в пределах страницы и по первому вхождению: повторная доставка
 * того же `changeId` не ошибка контракта, а нормальный повтор, и второй эффект ей
 * не положен (AC5). Барьер и неизвестный вид ищутся по всей странице до
 * применения: `ACCESS_REVOKED` в середине массива обязан остановить страницу
 * целиком, а не оставить применёнными изменения до себя (AC6).
 */
export function classifyPage(changes: readonly SyncChange[]): PagePlan {
  const seen = new Set<string>();
  const entries: ChangeClass[] = [];
  const countsByKind: Record<string, number> = {};

  let duplicates = 0;
  let barrier: PagePlan['barrier'] = null;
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

    if (entry.kind === 'barrier' && barrier === null) {
      barrier = entry;
    }

    if (entry.kind === 'unsupported' && unsupported === null) {
      unsupported = entry;
    }
  }

  return { entries, duplicates, countsByKind, barrier, unsupported };
}

/** Применяет `NOTE_UPSERT` внутри открытой транзакции страницы (AC4). */
export async function applyNoteUpsert(
  tx: SqlDriver,
  entry: Extract<ChangeClass, { readonly kind: 'note-upsert' }>,
): Promise<{ readonly written: boolean; readonly existed: boolean }> {
  return upsertProjectionNote(tx, entry.note);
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
 * Применяет страницу одной эксклюзивной транзакцией (AC3; AD-25).
 *
 * Порядок внутри транзакции — часть AC: сначала изменения в порядке массива,
 * затем `nextCursor`, `watermark` и `authorization_generation`. Поэтому «курсор
 * впереди данных» невозможен: он пишется последней строкой той же транзакции, и
 * падение на любом изменении или на записи курсора откатывает всё.
 *
 * Барьер и неизвестный вид проверяются **до** открытия транзакции: страница с
 * ними не применяется ни одним изменением, и курсор не двигается (AC6).
 */
export async function applyPageInTransaction(
  driver: SqlDriver,
  input: PageApplyInput,
): Promise<PageApplyResult> {
  const { plan } = input;

  if (plan.barrier !== null) {
    throw new ChangesError(
      'AUTHORIZATION_BARRIER',
      `Page carries ACCESS_REVOKED for workspace change ${plan.barrier.changeId.length} chars long`,
    );
  }

  if (plan.unsupported !== null) {
    throw new ChangesError(
      'UNSUPPORTED_CHANGE_KIND',
      `Page carries unsupported change kind ${plan.unsupported.changeKind}`,
    );
  }

  return driver.withExclusiveTransaction(async (tx) => {
    const stopped = new Set(input.stoppedWorkspaces ?? []);

    let applied = 0;
    let ignored = 0;
    let classified = 0;
    let skipped = 0;

    for (const entry of plan.entries) {
      switch (entry.kind) {
        case 'note-upsert': {
          if (stopped.has(entry.workspaceId)) {
            skipped += 1;
            continue;
          }

          const outcome = await applyNoteUpsert(tx, entry);
          if (outcome.written) applied += 1;
          else ignored += 1;
          continue;
        }
        case 'tombstone': {
          if (stopped.has(entry.workspaceId)) {
            skipped += 1;
            continue;
          }

          const outcome = await applyTombstoneChange(tx, entry);
          if (outcome.written) applied += 1;
          else ignored += 1;
          continue;
        }
        case 'workspace-stopped': {
          stopped.add(entry.workspaceId);
          classified += 1;
          continue;
        }
        case 'classified': {
          classified += 1;
          continue;
        }
        case 'barrier':
        case 'unsupported': {
          // Недостижимо: обе ветки отсечены проверками выше. Ветка нужна, чтобы
          // `switch` покрывал объединение целиком и не появилось `default`,
          // которое молча пропускает изменение.
          throw new ChangesError(
            entry.kind === 'barrier'
              ? 'AUTHORIZATION_BARRIER'
              : 'UNSUPPORTED_CHANGE_KIND',
            `Change ${entry.changeId.length} chars long cannot be applied`,
          );
        }
      }
    }

    // Курсор, watermark и поколение — последней строкой той же транзакции (AC3).
    await writeSyncStateInTransaction(tx, {
      userId: input.userId,
      cursor: input.nextCursor,
      watermark: input.watermark,
      authorizationGeneration: input.authorizationGeneration,
    });

    return {
      applied,
      ignored,
      classified,
      skipped,
      stoppedWorkspaces: [...stopped],
    };
  });
}
