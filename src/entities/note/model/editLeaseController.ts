/**
 * Контроллер эксклюзивного права записи (E11-S3; AD-56, AD-57).
 *
 * Владеет состоянием сессии редактирования и её таймерами:
 * - acquire по явному действию (гонку арбитрирует сервер; `LEASE_BUSY` — не повтор);
 * - heartbeat каждые `EDIT_LEASE_HEARTBEAT_INTERVAL_MS` из конфигурации, renew
 *   с текущими `editSessionId`/`fence` и новым `requestId` на попытку;
 * - повтор только сетевых/`429`/`503` исходов с той же идентичностью и
 *   ограниченным backoff/jitter, без бесконечного цикла;
 * - наблюдение (`GET lease` и `LEASE_STATE`) — advisory: FREE не даёт ввод;
 * - типизированная потеря (`LEASE_*`, `SAVED_REVISION_CONFLICT`, отзыв доступа и
 *   т.п.) немедленно прекращает ввод и heartbeat и не оживляет право.
 *
 * Здесь нет React, сети, SQLite и outbox: все эффекты приходят портами. Время
 * TTL не вычисляется по локальным часам — `expiresAt`/`serverTime` только данные.
 */

import {
  EDIT_LEASE_HEARTBEAT_INTERVAL_MS,
  HTTP_BASE_DELAY_MS,
  HTTP_MAX_ATTEMPTS,
} from '@/shared/config';

import {
  applyCopyResolved,
  applyLeaseGrant,
  applyLeaseObservation,
  applySaveStatus,
  applySavedRevision,
  canEdit,
  createEditSessionState,
  enterCreatorDraft as enterCreatorDraftState,
  enterOfflineDraft as enterOfflineDraftState,
  finishEditing,
  leaseLost,
  markTechnicalReadOnly,
  refuseEdit,
  requestEdit,
  setOwnUserId,
  setTechnicalReadOnly,
  type EditLeaseHolder,
  type EditReason,
  type EditSessionState,
  type LeaseGrantInput,
  type LeaseObservationInput,
  type SaveStatus,
} from './editSessionState';

/** Исход acquire/renew: grant либо типизированный отказ с признаком retryable. */
export type EditLeaseGrantOutcome =
  | { readonly ok: true; readonly lease: LeaseGrantInput }
  | {
      readonly ok: false;
      readonly code: EditReason;
      readonly retryable?: boolean;
      readonly holder?: EditLeaseHolder | null;
    };

/** Исход наблюдения: данные lease либо типизированный отказ. */
export type EditLeaseObserveOutcome =
  | { readonly ok: true; readonly observation: LeaseObservationInput }
  | { readonly ok: false; readonly code: EditReason; readonly retryable?: boolean };

export interface EditLeaseTimers {
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** Таймеры по умолчанию: в Node `unref` не держит процесс тестов живым. */
export const DEFAULT_EDIT_LEASE_TIMERS: EditLeaseTimers = {
  setTimeout(handler, ms) {
    const handle = setTimeout(handler, ms) as unknown;
    (handle as { unref?: () => void } | null)?.unref?.();
    return handle;
  },
  clearTimeout(handle) {
    clearTimeout(handle as Parameters<typeof clearTimeout>[0]);
  },
};

export interface EditLeaseControllerOptions {
  readonly acquire: (input: {
    readonly editSessionId: string;
    readonly requestId: string;
  }) => Promise<EditLeaseGrantOutcome>;
  readonly renew: (input: {
    readonly editSessionId: string;
    readonly fence: number;
    readonly requestId: string;
  }) => Promise<EditLeaseGrantOutcome>;
  readonly release: (input: {
    readonly editSessionId: string;
    readonly fence: number;
  }) => Promise<void>;
  readonly observe: () => Promise<EditLeaseObserveOutcome>;
  readonly timers: EditLeaseTimers;
  readonly random: () => number;
  readonly createUlid: () => string;
  readonly ownUserId: string | null;
  readonly onState: (state: EditSessionState) => void;
}

export interface EditLeaseController {
  getState(): EditSessionState;
  /** Наблюдение при открытии: GET lease; только в просмотре и онлайн. */
  observe(): Promise<void>;
  /** Создатель новой заметки: локальная редакция до первой версии (без acquire). */
  enterCreatorDraft(): void;
  /** Явный офлайн-черновик пользователя (E11-S7, AC1). */
  enterOfflineDraft(): void;
  /** Принимает lease/fence, атомарно выданный first-saved-version. */
  applyGrant(lease: LeaseGrantInput): void;
  /** Явный вход в редактирование: acquire; повтор в полёте не создаётся. */
  requestEdit(): Promise<void>;
  /**
   * Acquire для применения черновика (E11-S7, AC2): режим не меняется до
   * подтверждённого grant, отказ не превращается в `requesting`/draft сам.
   */
  tryAcquire(): Promise<EditLeaseGrantOutcome>;
  /** Конфликт разрешён копией: ввод прекращён, grant освобождён best-effort. */
  applyCopy(reason: EditReason, copyNoteId: string): void;
  /** Явное завершение: ввод остановлен, право освобождается best-effort. */
  finishEdit(): Promise<void>;
  /** Применяет `LeaseObservation`/`LEASE_STATE` без перезахода экрана. */
  applyObservation(observation: LeaseObservationInput): void;
  /** Обновляет статус сохранения и типизированную причину отказа (S4). */
  setSaveStatus(saveStatus: SaveStatus, reason?: EditReason | null): void;
  /** Двигает сохранённую ревизию только вперёд (bootstrap/SAVE_RESULT). */
  applySavedRevision(savedRevision: number): void;
  /** Типизированный отказ/потеря права: editing завершается, timer остановлен. */
  handleLeaseFailure(reason: EditReason): void;
  /** Сеть/соединение потеряны во время редакции: ввод не продолжается. */
  handleNetworkLoss(): void;
  /** Типизированный отказ acquire без запроса (например, DEGRADED). */
  refuse(reason: EditReason): void;
  /** Технический read-only по документу/доступу; editing завершается. */
  setTechnicalReadOnly(value: boolean): void;
  /** Отзыв доступа/логин-барьер: право не оживляется. */
  markAuthorizationRevoked(): void;
  /** Закрытие сессии: таймеры сняты, release — best-effort при online. */
  dispose(releaseAllowed: boolean): void;
}

export function createEditLeaseController(
  options: EditLeaseControllerOptions,
): EditLeaseController {
  const {
    acquire,
    renew,
    release,
    observe: observeLease,
    timers,
    random,
    createUlid,
    ownUserId,
    onState,
  } = options;

  let state: EditSessionState = setOwnUserId(createEditSessionState(), ownUserId);
  let disposed = false;
  let attemptToken = 0;
  let heartbeatTimer: unknown = null;
  let renewInFlight = false;
  let renewalAttempt = 0;
  let renewalRequestId: string | null = null;

  function setState(next: EditSessionState): void {
    if (disposed || next === state) return;
    const previous = state;
    state = next;
    onState(next);
    // Любой переход из editing (потеря, завершение, read-only) снимает heartbeat.
    if (previous.mode === 'editing' && next.mode !== 'editing') stopHeartbeat();
  }

  function stopHeartbeat(): void {
    if (heartbeatTimer === null) return;
    timers.clearTimeout(heartbeatTimer);
    heartbeatTimer = null;
  }

  function scheduleHeartbeat(): void {
    stopHeartbeat();
    if (disposed || state.mode !== 'editing' || state.grant === null) return;

    heartbeatTimer = timers.setTimeout(() => {
      heartbeatTimer = null;
      void renewHeartbeat();
    }, EDIT_LEASE_HEARTBEAT_INTERVAL_MS);
  }

  function currentGrant(grant: LeaseGrantInput): boolean {
    return (
      state.mode === 'editing' &&
      state.grant !== null &&
      state.grant.editSessionId === grant.editSessionId &&
      state.grant.fence === grant.fence
    );
  }

  async function releaseQuietly(grant: LeaseGrantInput): Promise<void> {
    try {
      await release({
        editSessionId: grant.editSessionId,
        fence: grant.fence,
      });
    } catch {
      // Сеть/типизированный «уже не моё»: локальный ввод уже прекращён.
    }
  }

  async function renewHeartbeat(): Promise<void> {
    if (disposed || state.mode !== 'editing' || state.grant === null) return;
    if (renewInFlight) return;

    const grant = state.grant;
    if (!currentGrant(grant)) return;

    const requestId = renewalRequestId ?? createUlid();
    let retryIndex = renewalAttempt + 1;

    renewInFlight = true;

    let outcome: EditLeaseGrantOutcome;
    try {
      outcome = await renew({
        editSessionId: grant.editSessionId,
        fence: grant.fence,
        requestId,
      });
    } catch {
      outcome = { ok: false, code: 'SERVICE_UNAVAILABLE', retryable: true };
    }

    renewInFlight = false;

    if (disposed || !currentGrant(grant)) {
      // Право уже не наше: renew-ответ не оживляет сессию.
      return;
    }

    if (outcome.ok) {
      renewalAttempt = 0;
      renewalRequestId = null;
      setState(applyLeaseGrant(state, outcome.lease));
      scheduleHeartbeat();
      return;
    }

    if (outcome.retryable === true && retryIndex < HTTP_MAX_ATTEMPTS) {
      // Тот же requestId и та же идентичность на следующую попытку; backoff.
      renewalAttempt = retryIndex;
      renewalRequestId = requestId;
      const base = HTTP_BASE_DELAY_MS * 2 ** (retryIndex - 1);
      const delay = Math.min(base, EDIT_LEASE_HEARTBEAT_INTERVAL_MS) * random();
      heartbeatTimer = timers.setTimeout(() => {
        heartbeatTimer = null;
        void renewHeartbeat();
      }, delay);
      return;
    }

    // Типизированная потеря/исчерпание сетевых попыток: ввод стоп, без повтора.
    renewalAttempt = 0;
    renewalRequestId = null;
    stopHeartbeat();
    setState(leaseLost(state, outcome.code));
  }

  function applyObservation(observation: LeaseObservationInput): void {
    if (disposed) return;
    const next = applyLeaseObservation(state, observation);
    setState(next);
  }

  function handleLeaseFailure(reason: EditReason): void {
    if (disposed) return;
    attemptToken += 1;
    stopHeartbeat();
    if (state.mode === 'editing' || state.mode === 'requesting' || state.mode === 'draft') {
      setState(leaseLost(state, reason));
    } else {
      setState(refuseEdit(state, reason));
    }
  }

  function handleNetworkLoss(): void {
    if (disposed) return;
    if (state.mode !== 'editing' && state.mode !== 'requesting') return;
    attemptToken += 1;
    stopHeartbeat();
    setState(
      state.mode === 'editing'
        ? leaseLost(state, 'SERVICE_UNAVAILABLE')
        : refuseEdit(state, 'SERVICE_UNAVAILABLE'),
    );
  }

  function refuse(reason: EditReason): void {
    if (disposed) return;
    attemptToken += 1;
    stopHeartbeat();
    setState(refuseEdit(state, reason));
  }

  function markAuthorizationRevoked(): void {
    if (disposed) return;
    attemptToken += 1;
    stopHeartbeat();
    setState(markTechnicalReadOnly(state));
  }

  return {
    getState: () => state,

    async observe(): Promise<void> {
      if (disposed || state.mode !== 'view') return;
      const token = attemptToken;

      let outcome: EditLeaseObserveOutcome;
      try {
        outcome = await observeLease();
      } catch {
        return;
      }

      if (disposed || attemptToken !== token) return;
      if (outcome.ok) applyObservation(outcome.observation);
      // Ошибка наблюдения advisory: право не меняется, ввод не включается.
    },

    enterCreatorDraft(): void {
      if (disposed || state.technicalReadOnly) return;
      if (state.mode === 'editing' || state.mode === 'draft') return;
      setState(enterCreatorDraftState(state));
    },

    enterOfflineDraft(): void {
      if (disposed || state.technicalReadOnly) return;
      if (state.mode === 'editing') return;
      setState(enterOfflineDraftState(state));
    },

    async tryAcquire(): Promise<EditLeaseGrantOutcome> {
      if (disposed || state.technicalReadOnly) {
        return { ok: false, code: 'UNSUPPORTED', retryable: false };
      }
      if (state.mode === 'editing' || state.mode === 'requesting') {
        return { ok: false, code: 'LEASE_BUSY', retryable: false };
      }

      const editSessionId = createUlid();
      const requestId = createUlid();
      const token = attemptToken + 1;
      attemptToken = token;

      let outcome: EditLeaseGrantOutcome;
      try {
        outcome = await acquire({ editSessionId, requestId });
      } catch {
        outcome = { ok: false, code: 'SERVICE_UNAVAILABLE', retryable: true };
      }

      if (disposed || attemptToken !== token) {
        if (outcome.ok) void releaseQuietly(outcome.lease);
        return { ok: false, code: 'SERVICE_UNAVAILABLE', retryable: true };
      }

      if (outcome.ok) {
        setState(applyLeaseGrant(state, outcome.lease));
        scheduleHeartbeat();
      }

      return outcome;
    },

    applyCopy(reason: EditReason, copyNoteId: string): void {
      if (disposed) return;
      attemptToken += 1;
      stopHeartbeat();
      const grant = state.grant;
      setState(applyCopyResolved(state, reason, copyNoteId));
      if (grant !== null) void releaseQuietly(grant);
    },

    applyGrant(lease: LeaseGrantInput): void {
      if (disposed) return;
      setState(applyLeaseGrant(state, lease));
      scheduleHeartbeat();
    },

    async requestEdit(): Promise<void> {
      if (disposed || !canEdit(state) || state.mode === 'requesting') return;

      const editSessionId = createUlid();
      const requestId = createUlid();
      const token = attemptToken + 1;
      attemptToken = token;

      setState(requestEdit(state));

      let outcome: EditLeaseGrantOutcome;
      try {
        outcome = await acquire({ editSessionId, requestId });
      } catch {
        outcome = { ok: false, code: 'SERVICE_UNAVAILABLE', retryable: true };
      }

      if (
        disposed ||
        attemptToken !== token ||
        (state as EditSessionState).mode !== 'requesting'
      ) {
        if (outcome.ok) void releaseQuietly(outcome.lease);
        return;
      }

      if (outcome.ok) {
        setState(applyLeaseGrant(state, outcome.lease));
        scheduleHeartbeat();
        return;
      }

      if (outcome.code === 'LEASE_BUSY') {
        const refused = refuseEdit(state, 'LEASE_BUSY');
        setState({
          ...refused,
          observation: { state: 'busy', holder: outcome.holder ?? null },
        });
        return;
      }

      setState(refuseEdit(state, outcome.code));
    },

    async finishEdit(): Promise<void> {
      if (disposed) return;
      const grant = state.grant;
      attemptToken += 1;
      stopHeartbeat();
      setState(finishEditing(state));

      if (grant !== null) await releaseQuietly(grant);
    },

    applyObservation,
    handleLeaseFailure,
    handleNetworkLoss,
    refuse,
    markAuthorizationRevoked,

    setSaveStatus(saveStatus: SaveStatus, reason: EditReason | null = null): void {
      if (disposed) return;
      setState(applySaveStatus(state, saveStatus, reason));
    },

    applySavedRevision(savedRevision: number): void {
      if (disposed) return;
      if (!Number.isInteger(savedRevision) || savedRevision < 0) return;
      const nextRevision =
        state.savedRevision === null
          ? savedRevision
          : Math.max(state.savedRevision, savedRevision);
      if (nextRevision === state.savedRevision) return;
      setState(applySavedRevision(state, nextRevision));
    },

    setTechnicalReadOnly(value: boolean): void {
      if (disposed) return;
      const next = setTechnicalReadOnly(state, value);
      if (next === state) return;

      const grant = state.grant;
      const wasEditing = state.mode === 'editing';
      setState(next);

      if (wasEditing && next.mode !== 'editing' && grant !== null) {
        void releaseQuietly(grant);
      }
    },

    dispose(releaseAllowed: boolean): void {
      if (disposed) return;
      disposed = true;
      attemptToken += 1;
      stopHeartbeat();
      const grant = state.grant;
      if (releaseAllowed && grant !== null) void releaseQuietly(grant);
    },
  };
}
