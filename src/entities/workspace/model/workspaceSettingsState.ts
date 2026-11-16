/**
 * Чистое ядро экрана настроек рабочей области (E8-S2, AC2, AC4, AC5, AC9;
 * AD-11, AD-24, AD-32, AD-38, AD-46).
 *
 * Рендерера в стеке нет, поэтому состояние экрана проверяется этой функцией:
 * она отвечает на единственный вопрос — «что можно сделать с этой областью
 * сейчас», и отвечает из трёх входов: подтверждённого `Workspace`, последнего
 * отказа и занятости действия. Ни JSX, ни хука, ни сети здесь нет.
 *
 * Четыре правила, которые зафиксированы именно тут:
 * - **`lifecycle` — часть решения, а не украшение.** `DELETING` — сага уже
 *   идёт: ни переименования, ни повторного удаления, ни восстановления
 *   (восстановление сервер запретит `409 WORKSPACE_DELETION_IN_PROGRESS`);
 *   `TOMBSTONED` — остаётся ровно восстановление в окне retention (AC4, AC5).
 * - **`410 GONE` — конец окна, а не «пусто».** После него восстановление больше
 *   не предлагается, и `purgeAfter` клиент не вычисляет и не показывает как своё
 *   значение: окно принадлежит серверу (AD-46).
 * - **`409 CONFLICT` — конфликт, а не повтор.** Он не переводит экран в `error`
 *   и не запускает второй `PATCH`: состояние остаётся тем же, показывается
 *   «область изменена», и версия перечитывается `GET` (AC2).
 * - **`PERSONAL` — инвариант (AD-10).** Ни одного действия: они не «спрятаны»,
 *   их нет — и это видно по `can*` и по причине отказа.
 *
 * Неизвестный `code` не маппится в «повторим»: он приезжает в `failure.code`
 * как есть (AD-38), а неизвестное значение `lifecycle` даёт `error` с названным
 * полем, а не набор угаданных прав.
 */

import { ApiError, isRetryableStatus, type Workspace } from '@/shared/api';

import {
  isSupportedWorkspace,
  workspaceCapabilities,
  type WorkspaceCapabilities,
  type WorkspaceUnsupportedField,
} from './workspaceCapabilities';

/**
 * Состояния жизненного цикла, которые знает эта сборка.
 *
 * Ровно enum контракта (`Workspace.lifecycle`). Отдельный тип, а не строка: по
 * нему решается, какие действия показывать, и опечатка обязана быть ошибкой
 * компилятора.
 */
export type WorkspaceLifecycle = 'READY' | 'DELETING' | 'TOMBSTONED';

/** Фаза экрана: ровно семь значений AC9. */
export type WorkspaceSettingsPhase =
  | 'loading'
  | 'ready'
  | 'deleting'
  | 'tombstoned'
  | 'gone'
  | 'forbidden'
  | 'error';

/**
 * Класс отказа (AD-38).
 *
 * `blocked` — клиент отказал сам, не отправляя запрос: личная область, роль,
 * идущая сага, незаполненное имя. Это не `Problem` сервера, и выдавать его за
 * серверный отказ нельзя.
 */
export type WorkspaceSettingsFailureKind =
  | 'network'
  | 'forbidden'
  | 'gone'
  | 'conflict'
  | 'deletion-in-progress'
  | 'not-found'
  | 'invalid-response'
  | 'aborted'
  | 'blocked'
  | 'problem';

/** Типизированный отказ экрана настроек. */
export interface WorkspaceSettingsFailure {
  readonly kind: WorkspaceSettingsFailureKind;
  /** `Problem.code` контракта, код клиента или код локального запрета. */
  readonly code: string | null;
  /** Осмыслен ли повтор: сеть и `429`/`503` — да, остальное — нет. */
  readonly repeatable: boolean;
  /** Текст для экрана; без тел запросов, почты и токенов (AD-39). */
  readonly text: string;
}

/**
 * Идущее действие.
 *
 * Одно на экран: `rename`, удаление и восстановление меняют одну и ту же
 * версию, и два одновременных запроса означали бы гонку за `version`.
 */
export type WorkspaceSettingsPending = 'none' | 'rename' | 'delete' | 'restore';

/** Что можно сделать с областью прямо сейчас и почему нельзя остальное. */
export interface WorkspaceSettingsActions {
  readonly canRename: boolean;
  readonly canDelete: boolean;
  readonly canRestore: boolean;
  /** Почему переименование не отправляется; `null` — отправляется. */
  readonly renameBlockedReason: string | null;
  /** Почему удаление не отправляется; `null` — отправляется. */
  readonly deleteBlockedReason: string | null;
  /** Почему восстановление не отправляется; `null` — отправляется. */
  readonly restoreBlockedReason: string | null;
}

/** Состояние экрана настроек целиком. */
export interface WorkspaceSettingsState {
  readonly phase: WorkspaceSettingsPhase;
  /** `lifecycle` подтверждённой области; `null` — области ещё нет или она нераспознана. */
  readonly lifecycle: WorkspaceLifecycle | null;
  readonly workspace: Workspace | null;
  /** `version` подтверждённой области — вход обеих мутаций (AC1, AC3, AC5). */
  readonly version: number | null;
  readonly capabilities: WorkspaceCapabilities;
  readonly actions: WorkspaceSettingsActions;
  readonly pending: WorkspaceSettingsPending;
  /** Последний отказ; `null` — отказа нет. */
  readonly failure: WorkspaceSettingsFailure | null;
  /** `409 CONFLICT` на переименовании: показать и перечитать, не повторять (AC2). */
  readonly conflict: boolean;
  /** Сервер сказал `410`: окно восстановления закрыто (AC5, AD-46). */
  readonly expired: boolean;
  /** Нераспознанное поле области (AD-38); `null` — всё распознано. */
  readonly unsupportedField: WorkspaceUnsupportedField | null;
}

/** Вход решения: всё, что контроллер знает про область. */
export interface WorkspaceSettingsInput {
  readonly workspace: Workspace | null;
  /** Первое чтение ещё идёт: пустой экран был бы догадкой. */
  readonly loading: boolean;
  readonly failure: WorkspaceSettingsFailure | null;
  readonly pending: WorkspaceSettingsPending;
  readonly conflict: boolean;
  readonly expired: boolean;
}

/**
 * Тексты причин отказа — в модели, а не в разметке.
 *
 * Причина запрета принадлежит правилу («идёт удаление»), а не вёрстке: экран
 * обязан показать её дословно, а тест — сравнить строку, а не искать её в JSX.
 */
export const WORKSPACE_SETTINGS_REASONS = {
  /** AC4: во время саги восстановление недоступно — и это объяснено. */
  deletingRestore:
    'Идёт удаление — восстановление недоступно до TOMBSTONED.',
  /** AC3: пока сага идёт, менять область нечем. */
  deletingActions: 'Идёт удаление рабочей области: изменения недоступны.',
  /** AC5: восстановление — только для `TOMBSTONED`. */
  notTombstoned: 'Восстановление доступно только после TOMBSTONED.',
  tombstonedRename: 'Рабочая область ждёт восстановления — переименование недоступно.',
  tombstonedDelete: 'Рабочая область уже удалена — удалять нечего.',
  /** AD-10: действие для личной области не «спрятано», а не существует. */
  personal: 'Личная рабочая область не переименовывается, не удаляется и не восстанавливается.',
  /** AD-11: роль — UX, а авторитет у сервера. */
  role: 'Это действие доступно владельцу рабочей области.',
  /** AC5: после `410` окно закрыто. */
  gone: 'Срок восстановления истёк — восстановление больше не предлагается.',
  forbidden: 'Сервер отказал в доступе к рабочей области.',
  unsupported: 'Эта сборка не понимает состояние рабочей области.',
  loading: 'Рабочая область ещё не прочитана.',
} as const;

/** Тексты отказов по классу (AD-38, AD-39: только коды и объяснения). */
const FAILURE_TEXTS = {
  network: 'Нужно соединение с сервером — состояние рабочей области не прочитано.',
  forbidden: 'Сервер отказал в доступе к рабочей области (403 FORBIDDEN).',
  gone: 'Срок восстановления истёк (410 GONE).',
  conflict: 'Рабочая область изменена — обновите состояние и повторите действие.',
  deletionInProgress:
    'Восстановление невозможно: идёт удаление (409 WORKSPACE_DELETION_IN_PROGRESS).',
  notFound: 'Рабочая область больше не доступна (404 NOT_FOUND) — обновите экран.',
  idempotencyReused:
    'Сервер уже видел этот ключ идемпотентности с другим телом (409 IDEMPOTENCY_KEY_REUSED) — ' +
    'повтор с тем же ключом не поможет.',
  invalidResponse: 'Ответ сервера не соответствует контракту.',
  aborted: 'Запрос отменён.',
  unknown: 'Не удалось выполнить операцию с рабочей областью.',
} as const;

/** Готовый отказ по строке — чтобы тексты не собирались в разметке. */
function failure(
  kind: WorkspaceSettingsFailureKind,
  code: string | null,
  repeatable: boolean,
  text: string,
): WorkspaceSettingsFailure {
  return { kind, code, repeatable, text };
}

/**
 * Локальный запрет: запрос не отправлялся (AD-10, AD-11, AC3–AC5).
 *
 * Отдельный класс, а не «сетевой отказ»: подменить локальное правило сетью
 * значило бы предложить повтор там, где его никто не выполнял.
 */
export function blockedFailure(code: string, text: string): WorkspaceSettingsFailure {
  return failure('blocked', code, false, text);
}

/**
 * Классифицирует отказ операции (AC2, AC4, AC5; AD-38).
 *
 * Решение принимается по `code`, а не по сообщению: `409 CONFLICT` — конфликт
 * версии, `409 WORKSPACE_DELETION_IN_PROGRESS` — сага, `410 GONE` — конец окна.
 * Неизвестный код остаётся собой и не повторяется: `AD-38` запрещает маппинг.
 */
export function describeWorkspaceSettingsFailure(
  error: unknown,
): WorkspaceSettingsFailure {
  if (error instanceof ApiError) {
    if (error.kind === 'aborted') {
      return failure('aborted', 'INVALID_REQUEST', false, FAILURE_TEXTS.aborted);
    }

    if (error.kind === 'network') {
      return failure('network', null, true, FAILURE_TEXTS.network);
    }

    if (error.kind === 'invalid-response') {
      return failure(
        'invalid-response',
        error.code ?? 'INVALID_REQUEST',
        false,
        FAILURE_TEXTS.invalidResponse,
      );
    }

    const code = error.code ?? 'UNSUPPORTED';

    switch (code) {
      case 'FORBIDDEN':
        return failure('forbidden', code, false, FAILURE_TEXTS.forbidden);
      case 'GONE':
        return failure('gone', code, false, FAILURE_TEXTS.gone);
      case 'CONFLICT':
        return failure('conflict', code, false, FAILURE_TEXTS.conflict);
      case 'WORKSPACE_DELETION_IN_PROGRESS':
        return failure(
          'deletion-in-progress',
          code,
          false,
          FAILURE_TEXTS.deletionInProgress,
        );
      case 'NOT_FOUND':
        return failure('not-found', code, false, FAILURE_TEXTS.notFound);
      case 'IDEMPOTENCY_KEY_REUSED':
        return failure('problem', code, false, FAILURE_TEXTS.idempotencyReused);
      default:
        return failure(
          'problem',
          code,
          error.status !== undefined && isRetryableStatus(error.status),
          `Сервер отказал: ${code}.`,
        );
    }
  }

  // Неизвестный отказ не выдаётся за сетевой: «нет связи» — конкретная причина,
  // и подменять ею дефект контроллера значило бы обещать повтор (AD-38).
  return failure('invalid-response', 'UNSUPPORTED', false, FAILURE_TEXTS.unknown);
}

/** Возможности области, которой ещё нет: всё запрещено. */
const NO_WORKSPACE_CAPABILITIES: WorkspaceCapabilities = {
  kind: 'unsupported',
  role: 'none',
  canCreateNotes: false,
  canRename: false,
  canDelete: false,
  canRestore: false,
  canManageMembers: false,
  canInvite: false,
  unsupportedField: null,
};

/** Почему действие запрещено — по виду и роли (AD-10, AD-11). */
function blockedByKindOrRole(capabilities: WorkspaceCapabilities): string {
  if (capabilities.kind === 'personal') return WORKSPACE_SETTINGS_REASONS.personal;
  if (capabilities.kind === 'unsupported') return WORKSPACE_SETTINGS_REASONS.unsupported;
  return WORKSPACE_SETTINGS_REASONS.role;
}

/** Действия, которых нет ни у одной фазы, кроме своей. */
const NO_ACTIONS: WorkspaceSettingsActions = {
  canRename: false,
  canDelete: false,
  canRestore: false,
  renameBlockedReason: null,
  deleteBlockedReason: null,
  restoreBlockedReason: null,
};

/** `lifecycle` строкой контракта — или `null`, если значение не распознано. */
function toLifecycle(value: string): WorkspaceLifecycle | null {
  if (value === 'READY' || value === 'DELETING' || value === 'TOMBSTONED') {
    return value;
  }

  return null;
}

/**
 * Собирает действия фазы (AC2–AC5, AC8).
 *
 * Порядок значим: сначала фаза («что вообще бывает в этом состоянии»), затем
 * роль и вид («что можно этому пользователю»), затем занятость. Занятость
 * гасит кнопки, но не переписывает причину: «идёт удаление» остаётся правдой и
 * во время запроса.
 */
function actionsOf(
  phase: WorkspaceSettingsPhase,
  capabilities: WorkspaceCapabilities,
  pending: WorkspaceSettingsPending,
): WorkspaceSettingsActions {
  let actions: WorkspaceSettingsActions = NO_ACTIONS;

  switch (phase) {
    case 'ready':
      actions = {
        canRename: capabilities.canRename,
        canDelete: capabilities.canDelete,
        canRestore: false,
        renameBlockedReason: capabilities.canRename
          ? null
          : blockedByKindOrRole(capabilities),
        deleteBlockedReason: capabilities.canDelete
          ? null
          : blockedByKindOrRole(capabilities),
        // `READY`: удаления ещё не было, окна восстановления нет (AC5). У личной
        // области причина точнее: восстановления для неё не существует (AD-10).
        restoreBlockedReason:
          capabilities.kind === 'personal' || capabilities.kind === 'unsupported'
            ? blockedByKindOrRole(capabilities)
            : WORKSPACE_SETTINGS_REASONS.notTombstoned,
      };
      break;

    case 'deleting':
      // Сага принята: клиент её не отменяет и ничего в ней не меняет (AD-11).
      actions = {
        ...NO_ACTIONS,
        renameBlockedReason: WORKSPACE_SETTINGS_REASONS.deletingActions,
        deleteBlockedReason: WORKSPACE_SETTINGS_REASONS.deletingActions,
        restoreBlockedReason: WORKSPACE_SETTINGS_REASONS.deletingRestore,
      };
      break;

    case 'tombstoned':
      actions = {
        ...NO_ACTIONS,
        canRestore: capabilities.canRestore,
        renameBlockedReason: WORKSPACE_SETTINGS_REASONS.tombstonedRename,
        deleteBlockedReason: WORKSPACE_SETTINGS_REASONS.tombstonedDelete,
        restoreBlockedReason: capabilities.canRestore
          ? null
          : blockedByKindOrRole(capabilities),
      };
      break;

    case 'gone':
      actions = {
        ...NO_ACTIONS,
        renameBlockedReason: WORKSPACE_SETTINGS_REASONS.gone,
        deleteBlockedReason: WORKSPACE_SETTINGS_REASONS.gone,
        restoreBlockedReason: WORKSPACE_SETTINGS_REASONS.gone,
      };
      break;

    case 'forbidden':
      actions = {
        ...NO_ACTIONS,
        renameBlockedReason: WORKSPACE_SETTINGS_REASONS.forbidden,
        deleteBlockedReason: WORKSPACE_SETTINGS_REASONS.forbidden,
        restoreBlockedReason: WORKSPACE_SETTINGS_REASONS.forbidden,
      };
      break;

    case 'loading':
      actions = {
        ...NO_ACTIONS,
        renameBlockedReason: WORKSPACE_SETTINGS_REASONS.loading,
        deleteBlockedReason: WORKSPACE_SETTINGS_REASONS.loading,
        restoreBlockedReason: WORKSPACE_SETTINGS_REASONS.loading,
      };
      break;

    default:
      actions = {
        ...NO_ACTIONS,
        renameBlockedReason: WORKSPACE_SETTINGS_REASONS.unsupported,
        deleteBlockedReason: WORKSPACE_SETTINGS_REASONS.unsupported,
        restoreBlockedReason: WORKSPACE_SETTINGS_REASONS.unsupported,
      };
      break;
  }

  if (pending === 'none') return actions;

  // Одно действие за раз: два запроса спорили бы за одну `version`.
  return {
    ...actions,
    canRename: false,
    canDelete: false,
    canRestore: false,
  };
}

/**
 * Фаза экрана (AC9).
 *
 * Порядок: «окно закрыто» → «сервер отказал в доступе» → «области нет» →
 * «нераспознанное значение» → жизненный цикл. `gone` идёт первым, потому что
 * это серверный сигнал, который не перекрывается статусом: после `410`
 * восстанавливать нечего, даже если последний известный `lifecycle` был
 * `TOMBSTONED`.
 */
function phaseOf(
  input: WorkspaceSettingsInput,
  capabilities: WorkspaceCapabilities,
  lifecycle: WorkspaceLifecycle | null,
): WorkspaceSettingsPhase {
  const { failure: lastFailure } = input;

  if (input.expired) return 'gone';
  if (lastFailure?.kind === 'forbidden') return 'forbidden';
  if (lastFailure?.kind === 'gone') return 'gone';
  // `404` — области больше нет (или её скрыли). Это не «ждёт восстановления»:
  // показывать окно retention, которого сервер не подтверждает, значило бы
  // обещать действие (AC5).
  if (lastFailure?.kind === 'not-found') return 'error';

  if (input.workspace === null) {
    // Пустой экран до первого ответа — догадка; после отказа — честный `error`.
    return input.loading || lastFailure === null ? 'loading' : 'error';
  }

  if (!isSupportedWorkspace(capabilities)) return 'error';
  if (lifecycle === null) return 'error';
  if (lifecycle === 'DELETING') return 'deleting';
  if (lifecycle === 'TOMBSTONED') return 'tombstoned';

  return 'ready';
}

/**
 * Собирает состояние экрана настроек (AC2, AC4, AC5, AC9).
 *
 * Чистая функция: те же входы дают то же состояние, и никакого «а что если
 * экран ещё монтируется» снаружи не остаётся.
 */
export function buildWorkspaceSettingsState(
  input: WorkspaceSettingsInput,
): WorkspaceSettingsState {
  const { workspace } = input;
  const capabilities =
    workspace === null ? NO_WORKSPACE_CAPABILITIES : workspaceCapabilities(workspace);
  const lifecycle = workspace === null ? null : toLifecycle(String(workspace.lifecycle));
  const phase = phaseOf(input, capabilities, lifecycle);

  return {
    phase,
    lifecycle,
    workspace,
    version: workspace === null ? null : workspace.version,
    capabilities,
    actions: actionsOf(phase, capabilities, input.pending),
    pending: input.pending,
    failure: input.failure,
    conflict: input.conflict,
    expired: input.expired,
    unsupportedField: isSupportedWorkspace(capabilities)
      ? null
      : capabilities.unsupportedField,
  };
}
