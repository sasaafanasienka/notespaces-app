/**
 * Применение страницы change feed: классификация, дедупликация и запись
 * (E6-S4, E6-S5; AD-7, AD-25, AD-30, AD-32, AD-38).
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
 * - **второго пути применения страницы.** Барьер не открывает отдельный проход:
 *   fence ставится до транзакции, а вычищение, маркер и курсор пишутся в ту же
 *   транзакцию, что и остальные изменения страницы (E6-S5, AC1/AC8).
 * - **строк `notes` для видов без локальной таблицы.** `WORKSPACE_*`,
 *   `MEMBERSHIP_*`, `SCHEDULE_UPSERT`, `OCCURRENCE_UPSERT` классифицируются и
 *   считаются, но пустых таблиц «на будущее» не создаётся (AC6 S4).
 * - **таблицы `change_id`.** Идемпотентность держится на монотонности
 *   `version`/`lifecycle` и порядке страницы (AC5 S4); отдельного носителя
 *   идентификаторов доставки нет.
 */

import type { SyncChange, SyncChangeKind } from '../../api';
import {
  applyTombstone,
  upsertProjectionNote,
  type NoteInput,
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

/** План страницы: что применять, что считать и на чём остановиться (AC5, AC6). */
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

/**
 * Классифицирует одно изменение по `kind` (AC4, AC6; AD-38).
 *
 * `switch` без `default`: перечислены все восемь видов контракта 1.1.0, а всё,
 * что не совпало ни с одним, выходит из `switch` и становится `unsupported`.
 * Именно поэтому здесь нет ветки, которая «молча пропускает изменение»: сама
 * возможность такого пропуска отсутствует.
 *
 * `ACCESS_REVOKED` проверяется по форме: контракт объявляет `workspaceId` и
 * поколение ≥ 1, но валидатор клиента проверяет только `data`-объект. Барьер с
 * пустым workspace или нечисловым поколением не может быть исполнен честно
 * (неизвестно, что чистить), поэтому он становится `Unsupported` и страница не
 * применяется вовсе — это безопаснее, чем вычистить не то.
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
    case 'SCHEDULE_UPSERT':
    case 'OCCURRENCE_UPSERT':
      return { kind: 'classified', changeId: change.changeId, changeKind: change.kind };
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

/** Применяет `NOTE_UPSERT` внутри открытой транзакции страницы (AC4). */
export async function applyNoteUpsert(
  tx: SqlDriver,
  entry: Extract<ChangeClass, { readonly kind: 'note-upsert' }>,
  options: { readonly now?: () => number } = {},
): Promise<{ readonly written: boolean; readonly existed: boolean }> {
  const outcome = await upsertProjectionNote(tx, entry.note);

  // `PURGING` — серверный сигнал очистки (E6-S8, AC5; AD-46): заметка больше не
  // редактируется и не показывается, а её контент удаляется той же транзакцией
  // страницы. Своего таймера у клиента нет — сигнал и есть основание.
  if (entry.note.lifecycle === 'PURGING') {
    await purgeNoteInTransaction(tx, entry.note.id, options.now);
  }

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

/** Workspace, к которому относится изменение; `null` — вид его не называет (AC8). */
function workspaceOf(entry: ChangeClass): string | null {
  switch (entry.kind) {
    case 'note-upsert':
    case 'tombstone':
    case 'workspace-stopped':
    case 'barrier':
      return entry.workspaceId;
    case 'classified':
      return entry.workspaceId ?? null;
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

      const workspaceId = workspaceOf(entry);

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

    let applied = 0;
    let ignored = 0;
    let classified = 0;
    let skipped = 0;
    let fenced = 0;

    for (const entry of plan.entries) {
      switch (entry.kind) {
        case 'note-upsert': {
          if (isFenced(entry.workspaceId)) {
            fenced += 1;
            continue;
          }

          if (stopped.has(entry.workspaceId)) {
            skipped += 1;
            continue;
          }

          const outcome = await applyNoteUpsert(tx, entry, { now: input.now });
          if (outcome.written) applied += 1;
          else ignored += 1;
          continue;
        }
        case 'tombstone': {
          if (isFenced(entry.workspaceId)) {
            fenced += 1;
            continue;
          }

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
        case 'barrier': {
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
        case 'unsupported': {
          // Недостижимо: ветка отсечена проверкой выше. Ветка нужна, чтобы
          // `switch` покрывал объединение целиком и не появилось `default`,
          // которое молча пропускает изменение.
          throw new ChangesError(
            'UNSUPPORTED_CHANGE_KIND',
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
