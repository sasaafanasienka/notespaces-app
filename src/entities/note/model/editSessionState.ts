/**
 * Чистая модель сессии редактирования (E11-S1, AC6; AD-56–AD-58).
 *
 * Модуль описывает только состояние и переходы: режим (`view`/`requesting`/
 * `editing`/`draft`), наблюдение права, подтверждённый grant, сохранённую
 * ревизию, статус сохранения и типизированную причину. Здесь нет React, сети,
 * SQLite, таймеров и `Date.now`: авторитет времени — сервер, а TTL/истечение
 * клиент не вычисляет. `expiresAt` хранится только как данные наблюдения.
 *
 * Модель не знает про присутствие/число клиентов и не импортирует realtime/sync/
 * storage/content. `editAction` и `busyReason` возвращают ключи словаря `COPY`
 * и `testID`; `describeEditSessionPresentation` переводит их в готовые тексты
 * для экрана (S2), чтобы страница не дублировала правила режимов.
 */

import { COPY } from '@/shared/config';

/** Режим открытой заметки. Технический read-only — флаг, а не режим. */
export const EDIT_MODES = ['view', 'requesting', 'editing', 'draft'] as const;
export type EditMode = (typeof EDIT_MODES)[number];

/** Типизированные исходы/причины (FR11, AD-38). */
export const EDIT_REASONS = [
  'LEASE_BUSY',
  'LEASE_NOT_HELD',
  'LEASE_EXPIRED',
  'LEASE_RELEASED',
  'LEASE_STALE_FENCE',
  'SAVED_REVISION_CONFLICT',
  'NOTE_BUSY',
  'NOTE_DELETED',
  'NOTE_GENERATION_STALE',
  'NOTE_NOT_READY',
  'ACCESS_REVOKED',
  'SESSION_REVOKED',
  'UPGRADE_REQUIRED',
  'UNSUPPORTED_PROTOCOL',
  'DOCUMENT_SCHEMA_INVALID',
  'MESSAGE_TOO_LARGE',
  'IDEMPOTENCY_KEY_REUSED',
  'SERVICE_UNAVAILABLE',
  'UNSUPPORTED',
] as const;
export type EditReason = (typeof EDIT_REASONS)[number];

/** Статус сохранения (FR4, UX-DR5). */
export const SAVE_STATUSES = ['saved', 'saving', 'unsaved', 'draft', 'failed'] as const;
export type SaveStatus = (typeof SAVE_STATUSES)[number];

/** `testID` статусов сохранения из UX-спеки (CAP-10, CAP-16). */
export const SAVE_STATUS_TEST_IDS = {
  saving: 'note-view-save-saving',
  saved: 'note-view-save-saved',
  unsaved: 'note-view-save-unsaved',
  draft: 'note-view-save-draft',
  failed: 'note-view-save-failed',
} as const satisfies Readonly<Record<SaveStatus, string>>;

/** Готовая презентация статуса сохранения: текст, `testID` и тон. */
export interface SaveStatusPresentation {
  readonly text: string;
  readonly testId: string;
  readonly tone: 'muted' | 'danger';
}

/** Наблюдение права: `unknown` до первого ответа сервера. */
export type LeaseObservationView =
  | { readonly state: 'unknown' }
  | { readonly state: 'free' }
  | { readonly state: 'busy'; readonly holder: EditLeaseHolder | null };

/** Держатель права из `LeaseObservation`/`LeaseStateFrame`. */
export interface EditLeaseHolder {
  readonly holderUserId: string;
  readonly editSessionId: string;
  readonly expiresAt: string;
}

/** Подтверждённый сервером grant (поля `EditLease`). */
export interface EditGrant {
  readonly editSessionId: string;
  readonly fence: number;
  readonly expiresAt: string;
  readonly holderUserId: string;
  readonly noteGeneration: number;
  readonly workspaceAuthorizationEpoch: number;
  readonly acquiredAt: string;
}

/** Структурный вход наблюдения (совместим с `LeaseObservation` и `LEASE_STATE`). */
export interface LeaseObservationInput {
  readonly state: string;
  readonly lease: {
    readonly holderUserId: string;
    readonly editSessionId: string;
    readonly expiresAt: string;
    readonly fence: number;
    readonly noteGeneration: number;
    readonly workspaceAuthorizationEpoch?: number;
    readonly acquiredAt?: string;
  } | null;
  readonly savedRevision: number;
  readonly noteGeneration: number;
}

/** Ключи словаря `COPY` (тексты подставляет UI, литералов здесь нет). */
export type EditActionCopyKey =
  | 'noteView.edit'
  | 'noteView.done'
  | 'noteView.requestingEdit';

/** Ключи `testID` из UX-спеки. */
export type EditActionTestId =
  | 'note-view-edit'
  | 'note-view-done'
  | 'note-view-edit-pending'
  | 'note-view-edit-busy';

/** Причина занятости, пригодная для строки `COPY` и доступного имени. */
export type BusyReason =
  | {
      readonly kind: 'other-user';
      readonly copyKey: 'noteView.busyBy';
      /** Серверный идентификатор держателя; нового источника присутствия нет. */
      readonly who: string;
      readonly testId: 'note-view-edit-busy';
    }
  | {
      readonly kind: 'another-device';
      readonly copyKey: 'noteView.busyAnotherDevice';
      readonly who: null;
      readonly testId: 'note-view-edit-busy';
    };

/** Действие режима в шапке (для будущего UI). */
export interface EditAction {
  readonly kind: 'edit' | 'done' | 'pending';
  readonly copyKey: EditActionCopyKey;
  readonly testId: EditActionTestId;
  readonly enabled: boolean;
  /** Ключ доступного имени disabled-действия и причина (UX-DR2/UX-DR10). */
  readonly disabledReason:
    | { readonly copyKey: 'noteView.busyBy'; readonly who: string }
    | { readonly copyKey: 'noteView.busyAnotherDevice' }
    | { readonly copyKey: 'noteView.requestingEdit' }
    | null;
  readonly a11yKey: 'noteView.editUnavailableA11y' | null;
}

/** Полное чистое состояние сессии редактирования. */
export interface EditSessionState {
  readonly mode: EditMode;
  readonly observation: LeaseObservationView;
  readonly grant: EditGrant | null;
  readonly savedRevision: number | null;
  readonly saveStatus: SaveStatus;
  readonly reason: EditReason | null;
  /** Технический read-only (схема/доступ/предел), не продуктовый просмотр. */
  readonly technicalReadOnly: boolean;
  /** Учётная запись текущего пользователя: отличает второе устройство от чужого. */
  readonly ownUserId: string | null;
  /** Проиграна ли гонка acquire: отдельное уведомление без второго busy-статуса. */
  readonly raceLost: boolean;
  /**
   * Откуда взят режим `draft` (E11-S7): явный офлайн-черновик показывает
   * предупреждение `note-view-offline-draft`, черновик новой заметки — нет.
   */
  readonly draftOrigin: 'offline' | 'creator' | null;
  /**
   * Идентификатор обычной копии, созданной при конфликте/потере права
   * (E11-S7, AC3). Пока он не `null`, в контенте живёт уведомление с
   * действием «Open copy».
   */
  readonly copyNoteId: string | null;
  /**
   * Вид уведомления о копии (E11-S7): держится отдельно от текущей причины,
   * чтобы оставаться до «Open copy»/ухода с экрана, даже если пользователь
   * снова начал редактирование.
   */
  readonly copyKind: 'lease' | 'version' | null;
}

/** Начальное состояние: просмотр, наблюдение неизвестно, сохранённая ревизия неизвестна. */
export const INITIAL_EDIT_SESSION_STATE: EditSessionState = {
  mode: 'view',
  observation: { state: 'unknown' },
  grant: null,
  savedRevision: null,
  saveStatus: 'saved',
  reason: null,
  technicalReadOnly: false,
  ownUserId: null,
  raceLost: false,
  draftOrigin: null,
  copyNoteId: null,
  copyKind: null,
};

/** Причины, после которых повторный вход запрещён до изменения серверного состояния. */
const BLOCKING_REASONS: ReadonlySet<EditReason> = new Set<EditReason>([
  'ACCESS_REVOKED',
  'SESSION_REVOKED',
  'UPGRADE_REQUIRED',
  'UNSUPPORTED_PROTOCOL',
  'NOTE_DELETED',
  'NOTE_GENERATION_STALE',
  'DOCUMENT_SCHEMA_INVALID',
  'MESSAGE_TOO_LARGE',
  'IDEMPOTENCY_KEY_REUSED',
  'SAVED_REVISION_CONFLICT',
]);

/** Причины, после которых локальная версия сохраняется копией (AD-58). */
const COPY_REASONS: ReadonlySet<EditReason> = new Set<EditReason>([
  'LEASE_BUSY',
  'LEASE_NOT_HELD',
  'LEASE_EXPIRED',
  'LEASE_RELEASED',
  'LEASE_STALE_FENCE',
  'SAVED_REVISION_CONFLICT',
]);

/** Создаёт состояние с переданными начальными полями. */
export function createEditSessionState(
  initial: Partial<EditSessionState> = {},
): EditSessionState {
  return { ...INITIAL_EDIT_SESSION_STATE, ...initial };
}

/** Начинает запрос права из просмотра: ввод ещё недоступен. */
export function requestEdit(state: EditSessionState): EditSessionState {
  if (state.technicalReadOnly || !canEdit(state)) return state;
  return {
    ...state,
    mode: 'requesting',
    reason: null,
    raceLost: false,
    // Уведомление о копии остаётся до «Open copy»/ухода с экрана (AC3).
  };
}

/** Применяет наблюдение права (`GET lease`/`LEASE_STATE`) к модели. */
export function applyLeaseObservation(
  state: EditSessionState,
  observation: LeaseObservationInput,
): EditSessionState {
  const holderView = toHolder(observation.lease);
  const nextObservation: LeaseObservationView =
    observation.state === 'BUSY'
      ? { state: 'busy', holder: holderView }
      : { state: 'free' };

  const savedRevision =
    state.savedRevision === null
      ? observation.savedRevision
      : Math.max(state.savedRevision, observation.savedRevision);

  switch (state.mode) {
    case 'view':
      return { ...state, observation: nextObservation, savedRevision };
    case 'requesting':
      // Наблюдение — не право: даже FREE не включает ввод. Пока acquire в
      // полёте, режим остаётся requesting; busy завершает ожидание отказом.
      if (nextObservation.state === 'busy') {
        return {
          ...state,
          mode: 'view',
          observation: nextObservation,
          savedRevision,
          reason: 'LEASE_BUSY',
          raceLost: true,
        };
      }
      return { ...state, observation: nextObservation, savedRevision };
    case 'editing': {
      const ownGrant = state.grant;
      const rawLease = observation.lease;
      const stillOwn =
        observation.state === 'BUSY' &&
        ownGrant !== null &&
        rawLease !== null &&
        rawLease.editSessionId === ownGrant.editSessionId &&
        rawLease.fence === ownGrant.fence;
      if (stillOwn && ownGrant !== null && rawLease !== null) {
        // Наш grant жив: наблюдение обновляет только expiry/держателя и
        // сохранённую ревизию, сам ввод не трогает.
        const updatedGrant: EditGrant = {
          ...ownGrant,
          editSessionId: rawLease.editSessionId,
          fence: rawLease.fence,
          expiresAt: rawLease.expiresAt,
          holderUserId: rawLease.holderUserId,
          noteGeneration: rawLease.noteGeneration,
          workspaceAuthorizationEpoch:
            rawLease.workspaceAuthorizationEpoch ?? ownGrant.workspaceAuthorizationEpoch,
          acquiredAt: rawLease.acquiredAt ?? ownGrant.acquiredAt,
        };

        return {
          ...state,
          observation: nextObservation,
          savedRevision,
          grant: updatedGrant,
        };
      }
      // Наблюдение без нашего grant/fence (или FREE): сессия заканчивается
      // немедленно, локальный хвост остаётся (AD-57). Чужой fence при том же
      // editSessionId — отдельная причина stale fence.
      const sameSession = ownGrant !== null && rawLease !== null && rawLease.editSessionId === ownGrant.editSessionId;
      const reason: EditReason =
        observation.state === 'BUSY'
          ? sameSession
            ? 'LEASE_STALE_FENCE'
            : 'LEASE_BUSY'
          : 'LEASE_RELEASED';
      return leaseLost(
        { ...state, observation: nextObservation, savedRevision },
        reason,
      );
    }
    case 'draft':
      return { ...state, observation: nextObservation, savedRevision };
  }
}

/** Применяет успешный `LeaseGrantResult`: ввод включается только здесь. */
export function applyLeaseGrant(
  state: EditSessionState,
  lease: LeaseGrantInput,
): EditSessionState {
  if (state.technicalReadOnly) return state;
  const grant: EditGrant = {
    editSessionId: lease.editSessionId,
    fence: lease.fence,
    expiresAt: lease.expiresAt,
    holderUserId: lease.holderUserId,
    noteGeneration: lease.noteGeneration,
    workspaceAuthorizationEpoch: lease.workspaceAuthorizationEpoch,
    acquiredAt: lease.acquiredAt,
  };

  return {
    ...state,
    mode: 'editing',
    grant,
    observation: {
      state: 'busy',
      holder: {
        holderUserId: grant.holderUserId,
        editSessionId: grant.editSessionId,
        expiresAt: grant.expiresAt,
      },
    },
    reason: null,
    raceLost: false,
    draftOrigin: null,
  };
}

/** Структурный вход `EditLease` для `applyLeaseGrant`. */
export interface LeaseGrantInput {
  readonly editSessionId: string;
  readonly fence: number;
  readonly expiresAt: string;
  readonly holderUserId: string;
  readonly noteGeneration: number;
  readonly workspaceAuthorizationEpoch: number;
  readonly acquiredAt: string;
}

/** Отказ acquire: типизированная причина, ввод не включается. */
export function refuseEdit(state: EditSessionState, reason: EditReason): EditSessionState {
  return {
    ...state,
    mode: 'view',
    grant: null,
    reason,
    raceLost: reason === 'LEASE_BUSY',
    saveStatus: reason === 'LEASE_BUSY' ? state.saveStatus : state.saveStatus,
  };
}

/** Потеря права: редактирование завершается, локальный хвост не удаляется. */
export function leaseLost(state: EditSessionState, reason: EditReason): EditSessionState {
  return {
    ...state,
    mode: 'view',
    grant: null,
    reason,
    draftOrigin: null,
    saveStatus: state.saveStatus === 'saved' ? 'unsaved' : state.saveStatus,
    observation:
      reason === 'LEASE_BUSY'
        ? state.observation.state === 'busy' && state.observation.holder !== null
          ? state.observation
          : { state: 'busy', holder: null }
        : { state: 'free' },
  };
}

/** Завершение сессии по «Готово»/«Назад»/закрытию после успешного flush/release. */
export function finishEditing(state: EditSessionState): EditSessionState {
  return {
    ...state,
    mode: 'view',
    grant: null,
    reason: null,
    raceLost: false,
    saveStatus: 'saved',
    observation: { state: 'free' },
    draftOrigin: null,
  };
}

/** Вход в явный офлайн-черновик (без подтверждённого права). */
export function enterOfflineDraft(state: EditSessionState): EditSessionState {
  if (state.technicalReadOnly) return state;
  return {
    ...state,
    mode: 'draft',
    grant: null,
    reason: null,
    raceLost: false,
    saveStatus: 'draft',
    draftOrigin: 'offline',
  };
}

/** Вход в черновик новой заметки создателя (E11-S6): без предупреждения offline. */
export function enterCreatorDraft(state: EditSessionState): EditSessionState {
  if (state.technicalReadOnly) return state;
  return {
    ...state,
    mode: 'draft',
    grant: null,
    reason: null,
    raceLost: false,
    saveStatus: 'draft',
    draftOrigin: 'creator',
  };
}

/**
 * Разрешает конфликт копией: оригинал остаётся серверной версией, ввод
 * прекращён, в контенте — уведомление с «Open copy».
 */
export function applyCopyResolved(
  state: EditSessionState,
  reason: EditReason,
  copyNoteId: string,
): EditSessionState {
  return {
    ...leaseLost(state, reason),
    copyNoteId,
    copyKind: reason === 'SAVED_REVISION_CONFLICT' ? 'version' : 'lease',
    raceLost: false,
    draftOrigin: null,
  };
}

/** Обновляет статус сохранения (Saving…/Saved/Not saved/Draft/ошибка). */
export function applySaveStatus(
  state: EditSessionState,
  saveStatus: SaveStatus,
  reason: EditReason | null = null,
): EditSessionState {
  const next = { ...state, saveStatus };

  if (saveStatus === 'failed') {
    return { ...next, reason: reason ?? state.reason };
  }

  if (saveStatus === 'saved' || saveStatus === 'saving' || saveStatus === 'unsaved') {
    return { ...next, reason: reason ?? (state.mode === 'editing' ? null : state.reason) };
  }

  return next;
}

/** Обновляет сохранённую ревизию (bootstrap/наблюдение/SAVE_RESULT). */
export function applySavedRevision(
  state: EditSessionState,
  savedRevision: number,
): EditSessionState {
  return { ...state, savedRevision };
}

/** Помечает технический read-only (схема/доступ/предел); Edit не появляется. */
export function markTechnicalReadOnly(state: EditSessionState): EditSessionState {
  return { ...state, technicalReadOnly: true, mode: 'view', grant: null };
}

/**
 * Устанавливает технический read-only по факту документа/доступа.
 *
 * Нужна, чтобы состояние снималось, когда документ после загрузки/апдейта
 * снова оказался по схеме: иначе один структурный кадр навсегда прятал бы
 * действие «Редактировать».
 */
export function setTechnicalReadOnly(
  state: EditSessionState,
  technicalReadOnly: boolean,
): EditSessionState {
  if (state.technicalReadOnly === technicalReadOnly) return state;
  return technicalReadOnly
    ? markTechnicalReadOnly(state)
    : { ...state, technicalReadOnly: false };
}

/** Обновляет учётную запись текущего пользователя для различения busy. */
export function setOwnUserId(state: EditSessionState, ownUserId: string | null): EditSessionState {
  return { ...state, ownUserId };
}

/** Записывает изменение состояния права, не меняя документ/хвост. */
export function applyLeaseFree(state: EditSessionState): EditSessionState {
  return { ...state, observation: { state: 'free' } };
}

/** Можно ли нажать «Редактировать» / войти в черновик (UX, не гарантия). */
export function canEdit(state: EditSessionState): boolean {
  if (state.technicalReadOnly) return false;
  // Конфликт уже разрешён копией: оригинал снова свободная серверная версия,
  // уведомление держится только до перехода к копии/ухода с экрана.
  if (state.copyNoteId === null && state.reason !== null && BLOCKING_REASONS.has(state.reason)) {
    return false;
  }
  if (state.mode === 'draft') return true;
  if (state.mode !== 'view') return false;
  return state.observation.state !== 'busy';
}

/** Ввод доступен только при подтверждённом grant или в явном черновике. */
export function canInput(state: EditSessionState): boolean {
  if (state.technicalReadOnly) return false;
  if (state.mode === 'draft') return true;
  return state.mode === 'editing' && state.grant !== null;
}

/** Публикация сохранённой версии — только при подтверждённом grant/fence. */
export function canPublish(state: EditSessionState): boolean {
  return !state.technicalReadOnly && state.mode === 'editing' && state.grant !== null;
}

/** Нужна ли отдельная копия локальной версии (AD-58). */
export function needsCopy(state: EditSessionState): boolean {
  return state.reason !== null && COPY_REASONS.has(state.reason);
}

/** Причина занятости для контента/доступного имени; `null` — заметка не busy. */
export function busyReason(state: EditSessionState): BusyReason | null {
  if (state.observation.state !== 'busy') return null;
  const holder = state.observation.holder;
  if (holder === null) {
    return {
      kind: 'another-device',
      copyKey: 'noteView.busyAnotherDevice',
      who: null,
      testId: 'note-view-edit-busy',
    };
  }
  if (state.ownUserId !== null && holder.holderUserId === state.ownUserId) {
    return {
      kind: 'another-device',
      copyKey: 'noteView.busyAnotherDevice',
      who: null,
      testId: 'note-view-edit-busy',
    };
  }
  return {
    kind: 'other-user',
    copyKey: 'noteView.busyBy',
    who: holder.holderUserId,
    testId: 'note-view-edit-busy',
  };
}

/** Действие режима в шапке: `null` для технического read-only. */
export function editAction(state: EditSessionState): EditAction | null {
  if (state.technicalReadOnly) return null;

  if (state.mode === 'requesting') {
    return {
      kind: 'pending',
      copyKey: 'noteView.requestingEdit',
      // Действие в шапке остаётся note-view-edit (disabled); статус ожидания
      // note-view-edit-pending рисуется в контенте и вторым действием не является.
      testId: 'note-view-edit',
      enabled: false,
      disabledReason: { copyKey: 'noteView.requestingEdit' },
      a11yKey: 'noteView.editUnavailableA11y',
    };
  }

  if (state.mode === 'editing' || state.mode === 'draft') {
    return {
      kind: 'done',
      copyKey: 'noteView.done',
      testId: 'note-view-done',
      enabled: true,
      disabledReason: null,
      a11yKey: null,
    };
  }

  const busy = busyReason(state);
  if (busy !== null) {
    return {
      kind: 'edit',
      copyKey: 'noteView.edit',
      testId: 'note-view-edit',
      enabled: false,
      disabledReason:
        busy.kind === 'other-user'
          ? { copyKey: 'noteView.busyBy', who: busy.who }
          : { copyKey: 'noteView.busyAnotherDevice' },
      a11yKey: 'noteView.editUnavailableA11y',
    };
  }

  const blocked = !canEdit(state);
  return {
    kind: 'edit',
    copyKey: 'noteView.edit',
    testId: 'note-view-edit',
    enabled: !blocked,
    // Для busy/pending причина описана выше; у типизированного отказа её текст
    // приходит из презентации (`refusalText`) и доступного имени страницы.
    disabledReason: null,
    a11yKey: blocked ? 'noteView.editUnavailableA11y' : null,
  };
}

/**
 * Готовая презентация режима для экрана (E11-S2; UX-DR2, UX-DR9, UX-DR10).
 *
 * `action` — действие шапки или `null` в техническом read-only; тексты статусов
 * приходят из `COPY`, а `interactive` разрешает монтаж редактора/контролов
 * только в `editing` с подтверждённым grant. Страница не пересчитывает это
 * сама — она передаёт результат в `resolveNoteView`.
 */
export interface EditSessionPresentation {
  readonly action: EditAction | null;
  readonly pendingText: string | null;
  readonly busyText: string | null;
  readonly raceLostText: string | null;
  readonly refusalText: string | null;
  /** Предупреждение явного офлайн-черновика (E11-S7, AC1). */
  readonly offlineDraftText: string | null;
  /** Уведомление «право потеряно/занято, версия — копия» (AC3). */
  readonly leaseLostText: string | null;
  /** Уведомление «сохранённая версия разошлась, версия — копия» (AC3). */
  readonly versionConflictText: string | null;
  /** Действие «Open copy» для уведомления о копии. */
  readonly openCopy: {
    readonly label: string;
    readonly testId: string;
  } | null;
  readonly saveStatus: SaveStatusPresentation | null;
  readonly interactive: boolean;
}

export function describeEditSessionPresentation(
  edit: EditSessionState,
): EditSessionPresentation {
  const action = editAction(edit);
  const busy = busyReason(edit);
  const raceLost = edit.raceLost && edit.mode === 'view';
  const copyNotice = edit.copyNoteId !== null;
  const versionConflictCopy = copyNotice && edit.copyKind === 'version';
  const leaseLostCopy = copyNotice && edit.copyKind === 'lease';

  return {
    action,
    pendingText: edit.mode === 'requesting' ? COPY.noteView.requestingEdit : null,
    busyText:
      busy === null || raceLost || copyNotice || edit.mode === 'editing' || edit.mode === 'draft'
        ? null
        : busy.copyKey === 'noteView.busyBy'
          ? COPY.noteView.busyBy(busy.who)
          : COPY.noteView.busyAnotherDevice,
    raceLostText: raceLost ? COPY.noteView.raceLost : null,
    offlineDraftText:
      edit.mode === 'draft' && edit.draftOrigin === 'offline' ? COPY.noteView.offlineDraft : null,
    leaseLostText: leaseLostCopy ? COPY.noteView.leaseLost : null,
    versionConflictText: versionConflictCopy ? COPY.noteView.versionConflict : null,
    openCopy:
      edit.copyNoteId === null
        ? null
        : { label: COPY.noteView.openCopy, testId: 'note-view-open-copy' },
    refusalText:
      copyNotice || raceLost
        ? null
        : edit.mode === 'view' && edit.reason !== null && edit.reason !== 'LEASE_BUSY'
          ? COPY.errors.actionFailedWithCode(edit.reason)
          : null,
    saveStatus: describeSaveStatus(edit),
    interactive: canInput(edit),
  };
}

/**
 * Статус сохранения для экрана (E11-S4, AC4; UX-DR5, UX-DR15).
 *
 * Показывается, пока пользователь в редакции/черновике или пока есть
 * несохранённое/ошибочное состояние. `Saved` в обычном просмотре не рисуется:
 * это не часть просмотра, а отчёт о завершённой редакции.
 */
export function describeSaveStatus(state: EditSessionState): SaveStatusPresentation | null {
  if (
    state.mode !== 'editing' &&
    state.mode !== 'draft' &&
    state.saveStatus === 'saved'
  ) {
    return null;
  }

  switch (state.saveStatus) {
    case 'saving':
      return {
        text: COPY.noteView.save.saving,
        testId: SAVE_STATUS_TEST_IDS.saving,
        tone: 'muted',
      };
    case 'saved':
      return {
        text: COPY.noteView.save.saved,
        testId: SAVE_STATUS_TEST_IDS.saved,
        tone: 'muted',
      };
    case 'unsaved':
      return {
        text: COPY.noteView.save.unsaved,
        testId: SAVE_STATUS_TEST_IDS.unsaved,
        tone: 'muted',
      };
    case 'draft':
      return {
        text: COPY.noteView.save.draft,
        testId: SAVE_STATUS_TEST_IDS.draft,
        tone: 'muted',
      };
    case 'failed':
      return {
        text: COPY.noteView.save.failed,
        testId: SAVE_STATUS_TEST_IDS.failed,
        tone: 'danger',
      };
  }
}

function toHolder(lease: LeaseObservationInput['lease']): EditLeaseHolder | null {
  if (lease === null) return null;
  return {
    holderUserId: lease.holderUserId,
    editSessionId: lease.editSessionId,
    expiresAt: lease.expiresAt,
  };
}
