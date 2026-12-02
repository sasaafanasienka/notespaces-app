/**
 * Состояние экрана настроек рабочей области (E8-S2, AC9; E8-S3, AC1–AC6;
 * AD-10, AD-11, AD-38, AD-46, AD-50).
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
 * - **Секция участников живёт отдельной функцией** (E8-S3): она монтируется
 *   только там, где её разрешает экран, поэтому «у `PERSONAL` нет запроса»
 *   следует из архитектуры, а не из флага внутри хука.
 */

import type {
  WorkspaceInvitationsState,
  WorkspaceMembersState,
  WorkspaceSettingsState,
} from '@/entities/workspace';
import { COPY } from '@/shared/config';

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
  /**
   * Вид, роль и версия — данные контракта как есть.
   *
   * Имя области с CAP-1 — заголовок общей шапки, поэтому его `testID` —
   * `page-header-title` из `src/shared/ui/page-header`; прежний
   * `workspace-settings-name` заменён им явно (страж
   * `src/test/__tests__/workspaceSettingsBoundary.test.ts`), а не потерян молча.
   */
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
  /** Список участников общей области (E8-S3, AC1). */
  membersList: 'workspace-members-list',
  /** Одна строка участия (E8-S3, AC1). */
  memberRow: 'workspace-member-row',
  /** Почта участника как есть; в логи не попадает (E8-S3, AC1, AC9). */
  memberEmail: 'workspace-member-email',
  /** Роль участника: UX-подпись, авторитет у сервера (E8-S3, AC2). */
  memberRole: 'workspace-member-role',
  /** `joinedAt` строкой контракта (E8-S3, AC1). */
  memberJoined: 'workspace-member-joined',
  /** Действие «убрать»: есть только у владельца и только для чужой строки. */
  memberRemove: 'workspace-member-remove',
  /** `items: []` — участников нет; это не ошибка (E8-S3, AC1). */
  membersEmpty: 'workspace-members-empty',
  /**
   * `403` на чтении участников (E8-S3, AC2).
   *
   * Тот же идентификатор несёт и отказ действия: контракт не объявляет `403` на
   * чтение, поэтому серверный отказ в доступе — одно состояние, а не два.
   */
  membersForbidden: 'workspace-members-forbidden',
  /** Отказ чтения/действия, кроме `409` (сеть, `503`, форма ответа). */
  membersError: 'workspace-members-error',
  /** `409` при удалении участника: конфликт и сага удаления (E8-S3, AC4). */
  memberConflict: 'workspace-member-conflict',
  /** Список приглашений общей области (E8-S4, AC5). */
  invitationsList: 'workspace-invitations-list',
  /** Одна строка приглашения (E8-S4, AC5). */
  invitationRow: 'workspace-invitation-row',
  /** Email, на который выдано приглашение; в логи не попадает (E8-S4, AC5). */
  invitationEmail: 'workspace-invitation-email',
  /** `status` как есть плюс человекочитаемая подпись (E8-S4, AC5). */
  invitationStatus: 'workspace-invitation-status',
  /** `expiresAt` и `createdAt` строкой контракта (E8-S4, AC5). */
  invitationExpires: 'workspace-invitation-expires',
  /** Форма создания приглашения целиком (E8-S4, AC2). */
  invitationCreate: 'workspace-invitation-create',
  /** Поле email: проверяется ровно `AsciiEmail`, без нормализации (E8-S4, AC1). */
  invitationEmailInput: 'workspace-invitation-email-input',
  /** Единственный жест, который шлёт `POST …/invitations` (E8-S4, AC2, AC3). */
  invitationSubmit: 'workspace-invitation-submit',
  /** Отзыв строки: один `DELETE` без тела и без ключа (E8-S4, AC6). */
  invitationRevoke: 'workspace-invitation-revoke',
  /** `items: []` — ожидающих приглашений нет; это не ошибка (E8-S4, AC5). */
  invitationsEmpty: 'workspace-invitations-empty',
  /** `403`: список приглашений доступен только владельцу (E8-S4, AC5; AD-11). */
  invitationsForbidden: 'workspace-invitations-forbidden',
  /** `409`: конфликт, `IDEMPOTENCY_KEY_REUSED` или идущая сага (E8-S4, AC4). */
  invitationConflict: 'workspace-invitation-conflict',
} as const;

/**
 * Обязательный минимум `testID` из AC9.
 *
 * Массив, а не «сколько вспомнили»: страж проверяет именно его, поэтому
 * потерянный идентификатор — падение теста, а не молчаливая правка разметки.
 */
export const WORKSPACE_SETTINGS_SCREEN_REQUIRED_TEST_IDS = [
  'workspace-settings-screen',
  // CAP-1: имя области стало заголовком общей шапки, поэтому прежний
  // `workspace-settings-name` из списка ушёл. Его место — контрактный
  // `page-header-title` (объявлен в `PAGE_HEADER_TEST_IDS`), и проверяет его
  // страж `src/test/__tests__/workspaceSettingsBoundary.test.ts` явной заменой.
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
  // E8-S3, AC8: секция участников добавила десять идентификаторов к тому же
  // обязательному минимуму экрана. Отдельного словаря нет — иначе страж и
  // страница читали бы два списка.
  'workspace-members-list',
  'workspace-member-row',
  'workspace-member-email',
  'workspace-member-role',
  'workspace-member-joined',
  'workspace-member-remove',
  'workspace-members-empty',
  'workspace-members-forbidden',
  'workspace-members-error',
  'workspace-member-conflict',
  // E8-S4, AC9: секция приглашений добавила двенадцать идентификаторов к тому же
  // обязательному минимуму экрана. Отдельного словаря нет — иначе страж и
  // страница читали бы два списка.
  'workspace-invitations-list',
  'workspace-invitation-row',
  'workspace-invitation-email',
  'workspace-invitation-status',
  'workspace-invitation-expires',
  'workspace-invitation-create',
  'workspace-invitation-email-input',
  'workspace-invitation-submit',
  'workspace-invitation-revoke',
  'workspace-invitations-empty',
  'workspace-invitations-forbidden',
  'workspace-invitation-conflict',
] as const;

/**
 * Тексты экрана (AC3–AC5, AC9).
 *
 * Ни `Problem.detail`, ни идентификаторов области в текстах нет (AD-39):
 * только коды, объяснения и счётчики.
 */
export const WORKSPACE_SETTINGS_SCREEN_TEXTS = {
  title: COPY.workspaces.settings.title,
  // Подписи кнопки «назад» больше нет: возврат рисует общая шапка, а её подпись
  // приходит пропсом `backLabel` (`COPY.workspaces.settings.backA11y`).
  refresh: COPY.workspaces.settings.refresh,
  loading: COPY.workspaces.settings.loading,
  metaVersionLabel: COPY.workspaces.settings.metaVersionLabel,
  tombstonedTitle: COPY.workspaces.settings.tombstonedTitle,
  tombstonedText: COPY.workspaces.settings.tombstonedText,
  goneTitle: COPY.workspaces.settings.goneTitle,
  goneText: COPY.workspaces.settings.goneText,
  deletingTitle: COPY.workspaces.settings.deletingTitle,
  /**
   * Запасной текст состояния `deleting`.
   *
   * Основной приходит из модели (`actions.restoreBlockedReason`): объяснение
   * принадлежит правилу, а не разметке. Здесь он повторён только как fallback,
   * чтобы строка состояния не оказалась пустой при рассинхроне модели.
   */
  deletingText: COPY.workspaces.settings.deletingText,
  forbiddenTitle: COPY.workspaces.settings.forbiddenTitle,
  forbiddenText: COPY.workspaces.settings.forbiddenText,
  errorTitle: COPY.workspaces.settings.errorTitle,
  errorCodeLabel: COPY.workspaces.settings.errorCodeLabel,
  errorRetry: COPY.workspaces.settings.errorRetry,
  conflictText: COPY.workspaces.settings.conflictText,
  renameOpen: COPY.workspaces.settings.renameOpen,
  renameNameLabel: COPY.workspaces.settings.renameNameLabel,
  renameNamePlaceholder: COPY.workspaces.settings.renameNamePlaceholder,
  renameSubmit: COPY.workspaces.settings.renameSubmit,
  renamePending: COPY.workspaces.settings.renamePending,
  renameClose: COPY.workspaces.settings.renameClose,
  deleteOpen: COPY.workspaces.settings.deleteOpen,
  deleteConfirm: COPY.workspaces.settings.deleteConfirm,
  deleteClose: COPY.workspaces.settings.deleteClose,
  deletePending: COPY.workspaces.settings.deletePending,
  deleteQuestion: COPY.workspaces.settings.deleteQuestion,
  restoreLabel: COPY.workspaces.settings.restoreLabel,
  restorePending: COPY.workspaces.settings.restorePending,
  needsNetwork: COPY.workspaces.settings.needsNetwork,
  /** Заголовок секции участников (E8-S3, AC1). */
  membersTitle: COPY.workspaces.settings.membersTitle,
  membersLoading: COPY.workspaces.settings.membersLoading,
  /** AC1: `items: []` — это «никого нет», а не отказ. */
  membersEmpty: COPY.workspaces.settings.membersEmpty,
  /** AC2: `403` показывается, а не превращается в пустой список. */
  membersForbidden: COPY.workspaces.settings.membersForbidden,
  membersErrorTitle: COPY.workspaces.settings.membersErrorTitle,
  /** Отказ действия: заголовок про удаление, а не про чтение (E8-S3, AC4). */
  memberRemoveErrorTitle: COPY.workspaces.settings.memberRemoveErrorTitle,
  membersRetry: COPY.workspaces.settings.membersRetry,
  /** AC3: подпись действия удаления участника. */
  memberRemove: COPY.workspaces.settings.memberRemove,
  memberRemovePending: COPY.workspaces.settings.memberRemovePending,
  /** AC1: `joinedAt` подписан, но не переформатирован. */
  memberJoinedLabel: COPY.workspaces.settings.memberJoinedLabel,
  /** AC2: роль без права действия объяснена словами, а не пустотой. */
  membersRoleNote: COPY.workspaces.settings.membersRoleNote,
  /** AD-38: незнакомая роль названа, а не спрятана. */
  membersUnsupportedRole: COPY.workspaces.settings.membersUnsupportedRole,
  /** Заголовок секции приглашений (E8-S4, AC5). */
  invitationsTitle: COPY.workspaces.settings.invitationsTitle,
  invitationsLoading: COPY.workspaces.settings.invitationsLoading,
  /** AC5: `items: []` — «нет ожидающих приглашений», а не отказ. */
  invitationsEmpty: COPY.workspaces.settings.invitationsEmpty,
  /** AC5: `403` показывается, а не превращается в пустой список (AD-11). */
  invitationsForbidden: COPY.workspaces.settings.invitationsForbidden,
  invitationsErrorTitle: COPY.workspaces.settings.invitationsErrorTitle,
  /** AC2: отказ создания показывается под формой, а не вместо списка. */
  invitationCreateErrorTitle: COPY.workspaces.settings.invitationCreateErrorTitle,
  /** AC6: отказ отзыва — своя строка, чтобы не путать с созданием. */
  invitationRevokeErrorTitle: COPY.workspaces.settings.invitationRevokeErrorTitle,
  invitationsRetry: COPY.workspaces.settings.invitationsRetry,
  /** AC1: подпись поля email. */
  invitationEmailLabel: COPY.workspaces.settings.invitationEmailLabel,
  invitationEmailPlaceholder: COPY.workspaces.settings.invitationEmailPlaceholder,
  /** AC2: единственный жест, который отправляет приглашение. */
  invitationCreate: COPY.workspaces.settings.invitationCreate,
  invitationCreatePending: COPY.workspaces.settings.invitationCreatePending,
  /** AC6: подпись действия отзыва. */
  invitationRevoke: COPY.workspaces.settings.invitationRevoke,
  invitationRevokePending: COPY.workspaces.settings.invitationRevokePending,
  /** AC5: даты показываются строкой контракта, с подписью и без пересчёта. */
  invitationExpiresLabel: COPY.workspaces.settings.invitationExpiresLabel,
  invitationCreatedLabel: COPY.workspaces.settings.invitationCreatedLabel,
  /** AC7: подписи не содержат ни ссылки, ни токена — их у клиента нет. */
  invitationNoLinkNote: COPY.workspaces.settings.invitationNoLinkNote,
  /** AD-38: незнакомый статус назван, а не спрятан. */
  invitationsUnsupportedStatus: COPY.workspaces.settings.invitationsUnsupportedStatus,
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

/**
 * Секция участников на уровне экрана (E8-S3, AC6).
 *
 * Здесь только один вопрос — «есть ли секция». Сама секция решается отдельной
 * чистой функцией (`membersSectionState`), потому что она монтируется вместе с
 * хуком: у `PERSONAL` запроса `GET …/members` не бывает вовсе, и это следует из
 * отсутствия секции, а не из флага внутри хука.
 */
export interface WorkspaceSettingsScreenMembersSection {
  /** `SHARED` + `READY`: список участников имеет смысл. */
  readonly visible: boolean;
}

/**
 * Секция приглашений на уровне экрана (E8-S4, AC4, AC5).
 *
 * Тот же вопрос, что у участников: «есть ли секция». Сама секция решается отдельной
 * чистой функцией (`invitationsSectionState`), потому что она монтируется вместе с
 * хуком: у `PERSONAL` и вне `READY` запроса `GET …/invitations` не бывает вовсе.
 */
export interface WorkspaceSettingsScreenInvitationsSection {
  /** `SHARED` + `READY`: список приглашений и форма имеют смысл. */
  readonly visible: boolean;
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
  /** Секция участников: есть или нет (E8-S3, AC6). */
  readonly members: WorkspaceSettingsScreenMembersSection;
  /** Секция приглашений: есть или нет (E8-S4, AC4, AC5). */
  readonly invitations: WorkspaceSettingsScreenInvitationsSection;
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
  return kind === 'PERSONAL' ? COPY.workspaces.personal : COPY.workspaces.shared;
}

/** Подпись роли: «Owner» или «Member» (AD-11). */
function roleLabel(role: string): string {
  return role === 'OWNER' ? COPY.workspaces.owner : COPY.workspaces.member;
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
    members: {
      // E8-S3, AC6: у личной области участников нет вовсе, а во время саги и
      // после надгробия список, из которого нельзя ничего сделать, был бы
      // приглашением к `409`. Секция — только `SHARED` + `READY`.
      visible:
        state.capabilities.kind === 'shared' && state.phase === 'ready',
    },
    invitations: {
      // E8-S4, AC4: то же правило, что у участников. `MEMBER` секцию видит и
      // получает `403` — это отдельное состояние, а не спрятанная секция (AD-11).
      visible:
        state.capabilities.kind === 'shared' && state.phase === 'ready',
    },
  };
}

/** Одна строка списка участников в терминах разметки (E8-S3, AC1, AC5). */
export interface WorkspaceMembersScreenRow {
  /** Ключ и идентификатор действия: текстом не выводится (AC1). */
  readonly userId: string;
  /** Почта участника — данные строки, не диагностика (AC9). */
  readonly email: string;
  /** Подпись роли; у незнакомой — её собственное значение (AD-38). */
  readonly roleLabel: string;
  /** `joinedAt` строкой контракта: даты сервера клиент не пересчитывает. */
  readonly joinedAt: string;
  /** Действие есть у этой строки. */
  readonly removable: boolean;
  /** Запрос по строке идёт: кнопка не отправляет второй (AC3). */
  readonly pending: boolean;
  /** Подпись действия: «Убрать» или «Убираем…». */
  readonly removeLabel: string;
  /** Почему действия нет; `null` — действие есть. */
  readonly blockedText: string | null;
}

/** Вход секции: состояние модели и разрешение сессии (AC1–AC5). */
export interface WorkspaceMembersSectionInput {
  readonly members: WorkspaceMembersState;
  /** Сессия `AUTHENTICATED`: только она разрешает онлайн-мутацию. */
  readonly online: boolean;
}

/**
 * Вид секции участников (E8-S3, AC1, AC2, AC4, AC8).
 *
 * Чистая функция, как и состояние экрана: разметка не решает, что показать, —
 * она рисует `rows`, `emptyText`, `forbiddenText`, `errorText` и `conflictText` с
 * `testID`, которые выбраны здесь.
 *
 * Почему отказы разделены на три строки:
 * - **отказ чтения** (`forbidden`/`error`) заменяет список: показывать строки,
 *   которых сервер не отдал, нечем;
 * - **`409`** (`conflict`/сага) показывается своей строкой с кодом: список
 *   прочитан и остаётся на экране (AC4);
 * - **остальной отказ действия** показывается строкой `members-error`, и только
 *   он предлагает ручной повтор: сеть и `503` — единственные повторяемые коды.
 */
export interface WorkspaceMembersSectionView {
  readonly title: string;
  /** Список читается: строк ещё нет, пустого экрана не показываем. */
  readonly loading: boolean;
  readonly loadingText: string;
  readonly rows: readonly WorkspaceMembersScreenRow[];
  readonly emptyText: string | null;
  readonly forbiddenText: string | null;
  /** Код серверного отказа в доступе; показывается отдельной строкой. */
  readonly forbiddenCode: string | null;
  readonly errorTitle: string;
  readonly errorText: string | null;
  readonly errorCode: string | null;
  readonly showRetry: boolean;
  readonly conflictText: string | null;
  readonly conflictCode: string | null;
  /** Роль без права действия объяснена словами, а не пустотой (AC2). */
  readonly roleNote: string | null;
  /** Незнакомая роль названа (AD-38). */
  readonly unsupportedRoleNote: string | null;
  /** Сессия не позволяет онлайн-мутацию: сказано, почему кнопки не работают. */
  readonly needsNetworkText: string | null;
}

/** Подпись действия по занятости строки (AC3). */
function removeLabelOf(pending: boolean): string {
  return pending
    ? WORKSPACE_SETTINGS_SCREEN_TEXTS.memberRemovePending
    : WORKSPACE_SETTINGS_SCREEN_TEXTS.memberRemove;
}

/**
 * Собирает вид секции участников (AC1, AC2, AC4, AC8).
 *
 * Порядок проверок: отказ чтения → загрузка → пусто → строки. Отказ действия
 * никогда не убирает уже прочитанные строки: сервер их отдал, и решение «что
 * показать» не имеет права стирать подтверждённые данные из-за одного `403` на
 * удалении.
 */
export function membersSectionState(
  input: WorkspaceMembersSectionInput,
): WorkspaceMembersSectionView {
  const { members, online } = input;
  const failure = members.failure;
  const readFailure = members.failureScope === 'read' ? failure : null;
  const actionFailure = members.failureScope === 'action' ? failure : null;
  const rows = members.rows;

  const isConflict =
    actionFailure !== null &&
    (actionFailure.kind === 'conflict' ||
      actionFailure.kind === 'deletion-in-progress');

  const isForbiddenAction =
    actionFailure !== null && actionFailure.kind === 'forbidden';

  const isOtherAction =
    actionFailure !== null && !isConflict && !isForbiddenAction;

  const roleNote =
    rows.length > 0 && rows.every((row) => row.blockedReason === 'owner-only')
      ? WORKSPACE_SETTINGS_SCREEN_TEXTS.membersRoleNote
      : null;

  return {
    title: WORKSPACE_SETTINGS_SCREEN_TEXTS.membersTitle,
    loading: members.phase === 'loading',
    loadingText: WORKSPACE_SETTINGS_SCREEN_TEXTS.membersLoading,
    rows: rows.map((row) => ({
      userId: row.userId,
      email: row.email,
      roleLabel: row.roleLabel,
      joinedAt: row.joinedAt,
      removable: row.canRemove,
      pending: row.pending,
      removeLabel: removeLabelOf(row.pending),
      // Текст запрета приходит из модели строки: страница не импортирует срез
      // entities/workspace во время исполнения (её состояние проверяется в
      // node), поэтому формулировка живёт в модели, а не в разметке.
      blockedText: row.blockedText,
    })),
    emptyText:
      members.phase === 'empty'
        ? WORKSPACE_SETTINGS_SCREEN_TEXTS.membersEmpty
        : null,
    forbiddenText:
      members.phase === 'forbidden'
        ? // `403` показывается тем же текстом, что назван в модели, — экран не
          // придумывает второй формулировки (AC2).
          (readFailure?.text ?? WORKSPACE_SETTINGS_SCREEN_TEXTS.membersForbidden)
        : isForbiddenAction
          ? (actionFailure?.text ?? null)
          : null,
    // Код — отдельной строкой, а не склейкой с объяснением: одно и то же
    // значение не печатается дважды (AD-38).
    forbiddenCode:
      members.phase === 'forbidden'
        ? (readFailure?.code ?? null)
        : isForbiddenAction
          ? (actionFailure?.code ?? null)
          : null,
    errorTitle: isOtherAction
      ? WORKSPACE_SETTINGS_SCREEN_TEXTS.memberRemoveErrorTitle
      : WORKSPACE_SETTINGS_SCREEN_TEXTS.membersErrorTitle,
    errorText:
      members.phase === 'error'
        ? (readFailure?.text ?? WORKSPACE_SETTINGS_SCREEN_TEXTS.membersErrorTitle)
        : isOtherAction
          ? (actionFailure?.text ?? null)
          : null,
    errorCode:
      members.phase === 'error'
        ? (readFailure?.code ?? null)
        : isOtherAction
          ? (actionFailure?.code ?? null)
          : null,
    showRetry:
      members.phase === 'error'
        ? (readFailure?.repeatable ?? false)
        : isOtherAction
          ? (actionFailure?.repeatable ?? false)
          : false,
    conflictText: isConflict ? (actionFailure?.text ?? null) : null,
    conflictCode: isConflict ? (actionFailure?.code ?? null) : null,
    roleNote,
    unsupportedRoleNote: members.unsupportedRole
      ? WORKSPACE_SETTINGS_SCREEN_TEXTS.membersUnsupportedRole
      : null,
    // AD-48: в `DEGRADED`/`REJECTED` мутация не начинается, и экран говорит это
    // прямо, а не оставляет нажатие без ответа.
    needsNetworkText: online ? null : WORKSPACE_SETTINGS_SCREEN_TEXTS.needsNetwork,
  };
}

/** Одна строка списка приглашений в терминах разметки (E8-S4, AC5, AC6). */
export interface WorkspaceInvitationsScreenRow {
  /** Ключ и идентификатор действия: текстом не выводится. */
  readonly invitationId: string;
  /** Email приглашённого — данные строки, не диагностика (AD-39). */
  readonly email: string;
  /** `status` строкой контракта — значение не переписывается (AC5). */
  readonly status: string;
  /** Человекочитаемая подпись того же значения. */
  readonly statusLabel: string;
  /**
   * Подпись и значение одной строкой (AC5).
   *
   * Подпись не подменяет значение: `PENDING` остаётся видимым как `PENDING`, и
   * пользователь видит ровно то, что подтвердил сервер (AD-38).
   */
  readonly statusText: string;
  /** `expiresAt` строкой контракта: даты сервера клиент не пересчитывает. */
  readonly expiresAt: string;
  /** `createdAt` строкой контракта. */
  readonly createdAt: string;
  /** Действие «отозвать» есть у этой строки. */
  readonly revocable: boolean;
  /** Запрос по строке идёт: кнопка не отправляет второй (AC6). */
  readonly pending: boolean;
  /** Подпись действия: «Отозвать» или «Отзываем…». */
  readonly revokeLabel: string;
}

/** Вход секции: состояние модели и разрешение сессии (AC1–AC6). */
export interface WorkspaceInvitationsSectionInput {
  readonly invitations: WorkspaceInvitationsState;
  /** Сессия `AUTHENTICATED`: только она разрешает онлайн-мутацию. */
  readonly online: boolean;
}

/**
 * Вид секции приглашений (E8-S4, AC1–AC6).
 *
 * Чистая функция, как и состояние экрана: разметка не решает, что показать, — она
 * рисует `rows`, `emptyText`, `forbiddenText`, `errorText`, `conflictText` и форму
 * создания с `testID`, которые выбраны здесь.
 *
 * Почему отказы разделены на четыре строки:
 * - **отказ чтения** (`forbidden`/`error`) заменяет список: показывать строки,
 *   которых сервер не отдал, нечем;
 * - **`409`** (`CONFLICT`, `IDEMPOTENCY_KEY_REUSED`, сага удаления) показывается
 *   своей строкой с кодом: список прочитан и остаётся на экране (AC4);
 * - **отказ формы** (локальная проверка email) показывается под полем и не
 *   выглядит как отказ сервера: запрос не отправлялся (AC1);
 * - **остальной отказ действия** показывается строкой `invitations-error`… —
 *   точнее, тем же `errorText`, и только он предлагает ручной повтор: сеть и `503`
 *   — единственные повторяемые коды (AD-38).
 *
 * Форма создания существует только в фазе `ready`: читать приглашения может
 * только `OWNER`, поэтому успешный `GET` и есть серверное подтверждение роли
 * (AD-11). У `MEMBER` форма не появляется, а `403` показывается отдельным
 * состоянием — это разные вещи и разные `testID`.
 */
export interface WorkspaceInvitationsSectionView {
  readonly title: string;
  /** Список читается: строк ещё нет, пустого экрана не показываем. */
  readonly loading: boolean;
  readonly loadingText: string;
  readonly rows: readonly WorkspaceInvitationsScreenRow[];
  readonly emptyText: string | null;
  readonly forbiddenText: string | null;
  /** Код серверного отказа в доступе; показывается отдельной строкой (AD-38). */
  readonly forbiddenCode: string | null;
  readonly errorTitle: string;
  readonly errorText: string | null;
  readonly errorCode: string | null;
  readonly showRetry: boolean;
  readonly conflictText: string | null;
  readonly conflictCode: string | null;
  /** Незнакомый статус назван (AD-38). */
  readonly unsupportedStatusNote: string | null;
  /** Сессия не позволяет онлайн-мутацию: сказано, почему кнопки не работают. */
  readonly needsNetworkText: string | null;
  /** Форма создания предлагается: список прочитан, значит роль подтверждена. */
  readonly createVisible: boolean;
  /** Черновик email как есть — без нормализации (AC1). */
  readonly email: string;
  readonly emailEditable: boolean;
  /** Причина отказа формы; `null` — форма ошибки не показывает (AC1). */
  readonly emailIssueText: string | null;
  readonly canSubmit: boolean;
  readonly submitLabel: string;
  /** AC7: у клиента нет ссылки-приглашения, и экран говорит это прямо. */
  readonly noLinkNote: string;
}

/** Подпись действия по занятости строки (AC6). */
function revokeLabelOf(pending: boolean): string {
  return pending
    ? WORKSPACE_SETTINGS_SCREEN_TEXTS.invitationRevokePending
    : WORKSPACE_SETTINGS_SCREEN_TEXTS.invitationRevoke;
}

/**
 * Собирает вид секции приглашений (E8-S4, AC1–AC6).
 *
 * Порядок проверок: отказ чтения → загрузка → пусто → строки. Отказ действия
 * никогда не убирает уже прочитанные строки: сервер их отдал, и решение «что
 * показать» не имеет права стирать подтверждённые данные из-за одного `403` на
 * отзыве.
 */
export function invitationsSectionState(
  input: WorkspaceInvitationsSectionInput,
): WorkspaceInvitationsSectionView {
  const { invitations, online } = input;
  const failure = invitations.failure;
  const readFailure = invitations.failureScope === 'read' ? failure : null;
  const actionFailure = invitations.failureScope === 'read' ? null : failure;
  const rows = invitations.rows;

  const isConflict =
    actionFailure !== null &&
    (actionFailure.kind === 'conflict' ||
      actionFailure.kind === 'deletion-in-progress' ||
      actionFailure.kind === 'idempotency-reused');

  const isForbiddenAction =
    actionFailure !== null && actionFailure.kind === 'forbidden';

  // Отказ формы: запрос не отправлялся, и это не серверный `Problem` (AC1).
  const isFormIssue =
    actionFailure !== null &&
    actionFailure.kind === 'blocked' &&
    invitations.failureScope === 'create';

  const isOtherAction =
    actionFailure !== null && !isConflict && !isForbiddenAction && !isFormIssue;

  // Заголовок принадлежит тому, что упало: чтение, создание и отзыв — разные
  // действия, и «не удалось прочитать» над отказом отзыва было бы ложью.
  const errorTitle =
    invitations.failureScope === 'create'
      ? WORKSPACE_SETTINGS_SCREEN_TEXTS.invitationCreateErrorTitle
      : invitations.failureScope === 'revoke'
        ? WORKSPACE_SETTINGS_SCREEN_TEXTS.invitationRevokeErrorTitle
        : WORKSPACE_SETTINGS_SCREEN_TEXTS.invitationsErrorTitle;

  return {
    title: WORKSPACE_SETTINGS_SCREEN_TEXTS.invitationsTitle,
    loading: invitations.phase === 'loading',
    loadingText: WORKSPACE_SETTINGS_SCREEN_TEXTS.invitationsLoading,
    rows: rows.map((row) => ({
      invitationId: row.invitationId,
      email: row.email,
      status: row.status,
      statusLabel: row.statusLabel,
      // Незнакомый статус не получает второй формулировки: подпись равна
      // значению, и строки не дублируются (AD-38).
      statusText:
        row.statusLabel === row.status
          ? row.status
          : `${row.statusLabel} · ${row.status}`,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      revocable: row.revocable,
      pending: row.pending,
      revokeLabel: revokeLabelOf(row.pending),
    })),
    emptyText:
      invitations.phase === 'empty'
        ? WORKSPACE_SETTINGS_SCREEN_TEXTS.invitationsEmpty
        : null,
    forbiddenText:
      invitations.phase === 'forbidden'
        ? // `403` на чтении показывается тем же текстом, что назван в модели, —
          // экран не придумывает второй формулировки (AC5).
          (readFailure?.text ?? WORKSPACE_SETTINGS_SCREEN_TEXTS.invitationsForbidden)
        : isForbiddenAction
          ? (actionFailure?.text ?? null)
          : null,
    // Код — отдельной строкой, а не склейкой с объяснением: одно и то же
    // значение не печатается дважды (AD-38).
    forbiddenCode:
      invitations.phase === 'forbidden'
        ? (readFailure?.code ?? null)
        : isForbiddenAction
          ? (actionFailure?.code ?? null)
          : null,
    errorTitle,
    errorText:
      invitations.phase === 'error'
        ? (readFailure?.text ?? WORKSPACE_SETTINGS_SCREEN_TEXTS.invitationsErrorTitle)
        : isOtherAction
          ? (actionFailure?.text ?? null)
          : null,
    errorCode:
      invitations.phase === 'error'
        ? (readFailure?.code ?? null)
        : isOtherAction
          ? (actionFailure?.code ?? null)
          : null,
    showRetry:
      invitations.phase === 'error'
        ? (readFailure?.repeatable ?? false)
        : isOtherAction
          ? (actionFailure?.repeatable ?? false)
          : false,
    conflictText: isConflict ? (actionFailure?.text ?? null) : null,
    conflictCode: isConflict ? (actionFailure?.code ?? null) : null,
    unsupportedStatusNote: invitations.unsupportedStatus
      ? WORKSPACE_SETTINGS_SCREEN_TEXTS.invitationsUnsupportedStatus
      : null,
    // AD-48: в `DEGRADED`/`REJECTED` мутация не начинается, и экран говорит это
    // прямо, а не оставляет нажатие без ответа.
    needsNetworkText: online ? null : WORKSPACE_SETTINGS_SCREEN_TEXTS.needsNetwork,
    // Читать список может только владелец, поэтому успешный `GET` и есть
    // серверное подтверждение роли (AD-11). `items: []` — тоже успешное чтение:
    // отсутствие приглашений не лишает владельца права пригласить (AC5).
    createVisible: invitations.listRead,
    email: invitations.email,
    emailEditable: invitations.listRead && !invitations.creating && online,
    emailIssueText: isFormIssue
      ? (actionFailure?.text ?? invitations.emailIssueText)
      : invitations.emailIssueText,
    canSubmit: invitations.canSubmit && online,
    submitLabel: invitations.creating
      ? WORKSPACE_SETTINGS_SCREEN_TEXTS.invitationCreatePending
      : WORKSPACE_SETTINGS_SCREEN_TEXTS.invitationCreate,
    noLinkNote: WORKSPACE_SETTINGS_SCREEN_TEXTS.invitationNoLinkNote,
  };
}
