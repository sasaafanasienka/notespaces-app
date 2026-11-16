/**
 * Состояние экрана настроек рабочей области (E8-S2, AC9; AD-10, AD-11, AD-38,
 * AD-46, AD-50).
 *
 * Рендерера в стеке нет, поэтому экран проверяется этой чистой функцией и
 * словарём `testID`: ни одно решение о виде, доступности кнопки или тексте
 * отказа не остаётся в JSX. Здесь же живёт словарь, который читают страница,
 * тест и статический страж, — второго списка идентификаторов нет.
 *
 * Что решено именно здесь:
 * - **`gone` не предлагает восстановление.** `410` — серверный сигнал конца
 *   окна retention; `purgeAfter` клиент не вычисляет и не показывает как своё
 *   значение (AD-46).
 * - **`deleting` объясняет, почему восстановления нет** — тем же текстом,
 *   которым это названо в модели; сага клиентом не отменяется (AD-11).
 * - **`forbidden` — состояние, а не скрытая кнопка.** `403` показывается
 *   отдельным `testID`, потому что роль в UI и авторитет сервера — разные вещи
 *   (AD-11): «MEMBER не видит кнопки» и «сервер отказал» — разные сообщения.
 */

import type { WorkspaceSettingsState } from '@/entities/workspace';

/**
 * `testID`-контракт разметки (AC9).
 *
 * Один словарь на страницу, тест и статический страж. Имена с префиксом
 * `workspace-` не пересекаются с экраном списка (`workspaces-*`): два экрана
 * одной сущности не должны делить идентификаторы.
 */
export const WORKSPACE_SETTINGS_SCREEN_TEST_IDS = {
  /** Экран целиком. */
  screen: 'workspace-settings-screen',
  /** Возврат к списку областей. */
  back: 'workspace-settings-back',
  /** Имя рабочей области (подтверждённое, из `GET /workspaces/{id}`). */
  name: 'workspace-settings-name',
  /** Вид, роль и версия — данные контракта как есть. */
  meta: 'workspace-settings-meta',
  /** Жест «перечитать состояние» (AC6). */
  refresh: 'workspace-settings-refresh',
  /** Отказ чтения/действия: код и объяснение. */
  error: 'workspace-settings-error',
  /** Повтор чтения, когда он осмыслен. */
  errorRetry: 'workspace-settings-error-retry',
  /** `409 CONFLICT`: область изменена — обновите и повторите (AC2). */
  conflict: 'workspace-settings-conflict',
  /** Локальный запрет: запрос не отправлялся (AD-10, AD-11). */
  blocked: 'workspace-settings-blocked',
  /**
   * Отказ действия в уже прочитанном состоянии.
   *
   * Отдельно от `error`: `409 IDEMPOTENCY_KEY_REUSED` на восстановлении или
   * `409 WORKSPACE_DELETION_IN_PROGRESS` не должны исчезать только потому, что
   * область прочитана успешно (AC4, AC5).
   */
  failure: 'workspace-settings-failure',
  /** Вход в переименование. */
  renameOpen: 'workspace-rename-open',
  /** Поле нового имени. */
  renameName: 'workspace-rename-name',
  /** Подтверждение переименования. */
  renameSubmit: 'workspace-rename-submit',
  /** Свернуть переименование, ничего не отправляя. */
  renameClose: 'workspace-rename-close',
  /** Отказ переименования: `422`, `409`, локальная проверка (AC1). */
  renameError: 'workspace-rename-error',
  /** Вход в подтверждение удаления. */
  deleteOpen: 'workspace-delete-open',
  /** Подтверждение удаления: единственный жест, который шлёт `DELETE` (AC3). */
  deleteConfirm: 'workspace-delete-confirm',
  /** Удаление идёт: второй запрос не отправляется (AC3). */
  deletePending: 'workspace-delete-pending',
  /** Свернуть подтверждение удаления (сагу это не отменяет — её не отменяют). */
  deleteClose: 'workspace-delete-close',
  /** Восстановление `TOMBSTONED`-области (AC5). */
  restore: 'workspace-restore',
  /** Состояние `TOMBSTONED`: восстановление в окне retention. */
  tombstoned: 'workspace-tombstoned',
  /** Состояние `gone`: окно восстановления закрыто (AC5, AD-46). */
  gone: 'workspace-gone',
  /** Состояние `deleting`: сага идёт, восстановление недоступно (AC3, AC4). */
  deletionInProgress: 'workspace-deletion-in-progress',
  /** `403`: роль в UI и авторитет сервера — разные вещи (AD-11). */
  forbidden: 'workspace-forbidden',
} as const;

/**
 * Обязательный минимум `testID` из AC9.
 *
 * Массив, а не «сколько вспомнили»: страж проверяет именно его, поэтому
 * потерянный идентификатор — падение теста, а не молчаливая правка разметки.
 */
export const WORKSPACE_SETTINGS_SCREEN_REQUIRED_TEST_IDS = [
  'workspace-settings-screen',
  'workspace-settings-name',
  'workspace-rename-open',
  'workspace-rename-submit',
  'workspace-delete-open',
  'workspace-delete-confirm',
  'workspace-delete-pending',
  'workspace-restore',
  'workspace-tombstoned',
  'workspace-gone',
  'workspace-deletion-in-progress',
  'workspace-forbidden',
  'workspace-settings-error',
] as const;

/**
 * Тексты экрана (AC3–AC5, AC9).
 *
 * Ни `Problem.detail`, ни идентификаторов области в текстах нет (AD-39):
 * только коды, объяснения и счётчики.
 */
export const WORKSPACE_SETTINGS_SCREEN_TEXTS = {
  title: 'Настройки области',
  back: 'Назад',
  refresh: 'Обновить',
  loading: 'Читаем состояние рабочей области…',
  metaVersionLabel: 'версия',
  tombstonedTitle: 'Область ждёт восстановления',
  tombstonedText:
    'Рабочая область удалена и находится в окне восстановления. Данные на устройстве ' +
    'не удаляются: их очищает только серверный сигнал отзыва доступа.',
  goneTitle: 'Срок восстановления истёк',
  goneText:
    'Восстановление больше не доступно: сервер ответил 410 GONE. Срок хранения ' +
    'принадлежит серверу, и клиент его не вычисляет.',
  deletingTitle: 'Идёт удаление',
  /**
   * Запасной текст состояния `deleting`.
   *
   * Основной приходит из модели (`actions.restoreBlockedReason`): объяснение
   * принадлежит правилу, а не разметке. Здесь он повторён только как fallback,
   * чтобы строка состояния не оказалась пустой при рассинхроне модели.
   */
  deletingText: 'Идёт удаление — восстановление недоступно до TOMBSTONED.',
  forbiddenTitle: 'Доступ запрещён',
  forbiddenText: 'Сервер отказал в доступе к рабочей области (403 FORBIDDEN).',
  errorTitle: 'Не удалось прочитать рабочую область',
  errorCodeLabel: 'Код',
  errorRetry: 'Повторить',
  conflictText: 'Рабочая область изменена — обновите состояние и повторите действие.',
  renameOpen: 'Переименовать',
  renameNameLabel: 'Новое имя',
  renameNamePlaceholder: 'Дача 2',
  renameSubmit: 'Сохранить',
  renamePending: 'Сохраняем…',
  renameClose: 'Свернуть',
  deleteOpen: 'Удалить область',
  deleteConfirm: 'Удалить',
  deleteClose: 'Свернуть',
  deletePending: 'Удаляем…',
  deleteQuestion:
    'Удаление запускает сагу: область перестанет быть доступной сразу, а данные будут ' +
    'удалены сервером. Отменить её нельзя.',
  restoreLabel: 'Восстановить',
  restorePending: 'Восстанавливаем…',
  needsNetwork: 'Нужно соединение с сервером — действия недоступны.',
} as const;

/** Что именно показывает экран: ровно семь фаз AC9. */
export type WorkspaceSettingsScreenKind = WorkspaceSettingsState['phase'];

/** Форма переименования в терминах разметки (AC1, AC2). */
export interface WorkspaceSettingsScreenRenameView {
  /** Действие доступно этой области и этой роли. */
  readonly available: boolean;
  /** Форма раскрыта и действие разрешено. */
  readonly open: boolean;
  readonly name: string;
  readonly canSubmit: boolean;
  /** Поле принимает ввод: запрос не идёт и сессия позволяет мутацию. */
  readonly editable: boolean;
  readonly submitLabel: string;
  /** Отказ переименования: текст и код (`422`, `409`, локальная проверка). */
  readonly errorText: string | null;
  readonly errorCode: string | null;
}

/** Подтверждение удаления в терминах разметки (AC3). */
export interface WorkspaceSettingsScreenDeleteView {
  /** Действие доступно этой области и этой роли. */
  readonly available: boolean;
  readonly open: boolean;
  readonly canConfirm: boolean;
  readonly confirmLabel: string;
  /** Текст «удаляем…»; `null` — запрос не идёт. */
  readonly pendingText: string | null;
  readonly question: string;
}

/** Восстановление в терминах разметки (AC4, AC5). */
export interface WorkspaceSettingsScreenRestoreView {
  /** Предлагается ли действие вообще: `TOMBSTONED` — да, `gone` — нет. */
  readonly visible: boolean;
  readonly canPress: boolean;
  readonly label: string;
  /** Почему кнопка не нажимается; `null` — нажимается. */
  readonly blockedText: string | null;
}

/** Всё, что решает экран. */
export interface WorkspaceSettingsScreenView {
  readonly kind: WorkspaceSettingsScreenKind;
  readonly title: string;
  /** Область прочитана: имя, вид и роль показываются. */
  readonly hasWorkspace: boolean;
  readonly nameText: string;
  readonly metaText: string | null;
  /** Объяснение состояния (`deleting`/`tombstoned`/`gone`); `null` — обычное. */
  readonly statusTitle: string | null;
  readonly statusText: string | null;
  /** `testID` строки состояния (`deleting`/`tombstoned`/`gone`); `null` — нет. */
  readonly statusTestID: string | null;
  /** Текст отказа; `null` — отказа нет. */
  readonly errorText: string | null;
  readonly errorCode: string | null;
  /** `testID` строки отказа (`forbidden`/`error`); `null` — отказа нет. */
  readonly errorTestID: string | null;
  /** Повтор чтения осмыслен (сеть, `429`, `503`). */
  readonly showErrorRetry: boolean;
  /**
   * Отказ действия, а не чтения: `409 IDEMPOTENCY_KEY_REUSED`,
   * `409 WORKSPACE_DELETION_IN_PROGRESS`, сеть во время `PATCH`/`DELETE`/restore.
   *
   * `null` — показывать нечего. Баннер существует отдельно от `errorText`,
   * иначе код сервера терялся бы в уже прочитанном состоянии (AC4, AC5).
   */
  readonly failureText: string | null;
  readonly failureCode: string | null;
  readonly showFailureRetry: boolean;
  readonly conflictText: string | null;
  /** Локальный запрет: запрос не отправлялся, и это объяснено. */
  readonly blockedText: string | null;
  readonly needsNetworkText: string | null;
  readonly rename: WorkspaceSettingsScreenRenameView;
  readonly remove: WorkspaceSettingsScreenDeleteView;
  readonly restore: WorkspaceSettingsScreenRestoreView;
}

/** Вход решения: модель, сессия и эфемерное состояние экрана (AD-41). */
export interface WorkspaceSettingsScreenInput {
  readonly state: WorkspaceSettingsState;
  /** Сессия `AUTHENTICATED`: только она разрешает онлайн-мутацию. */
  readonly online: boolean;
  /** Форма переименования раскрыта. */
  readonly renameOpen: boolean;
  /** Подтверждение удаления раскрыто. */
  readonly deleteOpen: boolean;
  /** Черновик нового имени. */
  readonly name: string;
}

/** Подпись вида области: «Личная» или «Общая». */
function kindLabel(kind: string): string {
  return kind === 'PERSONAL' ? 'Личная' : 'Общая';
}

/** Подпись роли: «Владелец» или «Участник» (AD-11). */
function roleLabel(role: string): string {
  return role === 'OWNER' ? 'Владелец' : 'Участник';
}

/**
 * `testID` строки состояния по фазе.
 *
 * Идентификатор выбирает модель, а не разметка: иначе страница сравнивала бы
 * `lifecycle`, и `PERSONAL` защищался бы в JSX, а не в одном месте.
 */
function statusTestIDOf(phase: WorkspaceSettingsScreenKind): string | null {
  switch (phase) {
    case 'deleting':
      return WORKSPACE_SETTINGS_SCREEN_TEST_IDS.deletionInProgress;
    case 'tombstoned':
      return WORKSPACE_SETTINGS_SCREEN_TEST_IDS.tombstoned;
    case 'gone':
      return WORKSPACE_SETTINGS_SCREEN_TEST_IDS.gone;
    default:
      return null;
  }
}

/** `testID` строки отказа по фазе: `403` и `error` — разные сообщения (AD-11). */
function errorTestIDOf(phase: WorkspaceSettingsScreenKind): string | null {
  if (phase === 'forbidden') return WORKSPACE_SETTINGS_SCREEN_TEST_IDS.forbidden;
  if (phase === 'error') return WORKSPACE_SETTINGS_SCREEN_TEST_IDS.error;

  return null;
}

/** Текст локального запрета по коду — из модели, а не по месту в JSX. */
function blockedTextOf(state: WorkspaceSettingsState): string | null {
  if (state.failure === null || state.failure.kind !== 'blocked') return null;

  return state.failure.text;
}

/**
 * Собирает вид экрана (AC9).
 *
 * Порядок проверок повторяет модель: `gone` — окно закрыто, `forbidden` —
 * сервер отказал, `deleting` — сага идёт, `tombstoned` — окно открыто. Формы
 * переименования и удаления существуют только в `ready`: в остальных фазах
 * действие не «спрятано», а не объявлено.
 */
export function workspaceSettingsScreenState(
  input: WorkspaceSettingsScreenInput,
): WorkspaceSettingsScreenView {
  const { state, online, renameOpen, deleteOpen, name } = input;
  const workspace = state.workspace;
  const pending = state.pending;
  const actions = state.actions;

  const statusTitle =
    state.phase === 'deleting'
      ? WORKSPACE_SETTINGS_SCREEN_TEXTS.deletingTitle
      : state.phase === 'tombstoned'
        ? WORKSPACE_SETTINGS_SCREEN_TEXTS.tombstonedTitle
        : state.phase === 'gone'
          ? WORKSPACE_SETTINGS_SCREEN_TEXTS.goneTitle
          : null;

  const statusText =
    state.phase === 'deleting'
      ? // Объяснение берётся у модели: «восстановление недоступно до
        // TOMBSTONED» — правило, а не украшение разметки (AC4).
        (state.actions.restoreBlockedReason ?? WORKSPACE_SETTINGS_SCREEN_TEXTS.deletingText)
      : state.phase === 'tombstoned'
        ? WORKSPACE_SETTINGS_SCREEN_TEXTS.tombstonedText
        : state.phase === 'gone'
          ? WORKSPACE_SETTINGS_SCREEN_TEXTS.goneText
          : null;

  const failure = state.failure;
  const isPhaseFailure = state.phase === 'forbidden' || state.phase === 'error';
  // Отказ действия показывается отдельным баннером: `409` на восстановлении или
  // удалении не должен исчезать из-за того, что область прочитана успешно.
  const isFailureBanner =
    failure !== null &&
    !isPhaseFailure &&
    failure.kind !== 'blocked' &&
    failure.kind !== 'conflict';

  const errorText =
    state.phase === 'forbidden'
      ? WORKSPACE_SETTINGS_SCREEN_TEXTS.forbiddenText
      : state.phase === 'error'
        ? (failure?.text ?? WORKSPACE_SETTINGS_SCREEN_TEXTS.errorTitle)
        : null;

  const errorCode = isPhaseFailure ? (failure?.code ?? null) : null;

  const renameActionable = state.phase === 'ready' && actions.canRename;
  const deleteActionable = state.phase === 'ready' && actions.canDelete;

  return {
    kind: state.phase,
    title: WORKSPACE_SETTINGS_SCREEN_TEXTS.title,
    hasWorkspace: workspace !== null,
    nameText: workspace === null ? '' : workspace.name,
    metaText:
      workspace === null
        ? null
        : `${kindLabel(String(workspace.kind))} · ${roleLabel(String(workspace.role))} · ${
            WORKSPACE_SETTINGS_SCREEN_TEXTS.metaVersionLabel
          } ${workspace.version}`,
    statusTitle,
    statusText,
    statusTestID: statusTestIDOf(state.phase),
    errorText,
    errorCode,
    errorTestID: errorTestIDOf(state.phase),
    showErrorRetry: isPhaseFailure && failure !== null && failure.repeatable,
    failureText: isFailureBanner ? failure.text : null,
    failureCode: isFailureBanner ? failure.code : null,
    showFailureRetry: isFailureBanner && failure.repeatable,
    conflictText: state.conflict ? WORKSPACE_SETTINGS_SCREEN_TEXTS.conflictText : null,
    blockedText: blockedTextOf(state),
    needsNetworkText: online ? null : WORKSPACE_SETTINGS_SCREEN_TEXTS.needsNetwork,
    rename: {
      available: renameActionable,
      open: renameOpen && renameActionable,
      name,
      canSubmit:
        renameActionable && pending === 'none' && online && name.length > 0,
      editable: renameActionable && pending !== 'rename' && online,
      submitLabel:
        pending === 'rename'
          ? WORKSPACE_SETTINGS_SCREEN_TEXTS.renamePending
          : WORKSPACE_SETTINGS_SCREEN_TEXTS.renameSubmit,
      errorText: renameActionable && failure !== null ? failure.text : null,
      errorCode: renameActionable && failure !== null ? failure.code : null,
    },
    remove: {
      available: deleteActionable,
      open: deleteOpen && deleteActionable,
      canConfirm: deleteActionable && pending === 'none' && online,
      confirmLabel:
        pending === 'delete'
          ? WORKSPACE_SETTINGS_SCREEN_TEXTS.deletePending
          : WORKSPACE_SETTINGS_SCREEN_TEXTS.deleteConfirm,
      pendingText:
        pending === 'delete' ? WORKSPACE_SETTINGS_SCREEN_TEXTS.deletePending : null,
      question: WORKSPACE_SETTINGS_SCREEN_TEXTS.deleteQuestion,
    },
    restore: {
      // На `gone` действия нет вовсе: сервер уже закрыл окно (AC5, AD-46).
      visible: state.phase === 'tombstoned',
      canPress: actions.canRestore && pending === 'none' && online,
      label:
        pending === 'restore'
          ? WORKSPACE_SETTINGS_SCREEN_TEXTS.restorePending
          : WORKSPACE_SETTINGS_SCREEN_TEXTS.restoreLabel,
      blockedText: actions.restoreBlockedReason,
    },
  };
}
