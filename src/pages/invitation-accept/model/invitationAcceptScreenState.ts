/**
 * Состояние экрана приёма приглашения (E8-S5, AC2–AC4, AC8; AD-38, AD-48, AD-50).
 *
 * Рендерера в стеке нет, поэтому экран проверяется этой чистой функцией и
 * словарём `testID`: ни одно решение о виде, доступности кнопки или тексте
 * отказа не остаётся в JSX. Здесь же живёт словарь, который читают страница,
 * тест и статический страж, — второго списка идентификаторов нет.
 *
 * Что решено именно здесь:
 * - **Ссылка и форма — два разных повода не отправлять запрос.** «Ссылка не
 *   подходит» (готовый отказ разбора из `entities/workspace`) и «токен в поле
 *   неверной длины» — разные сообщения под одним `testID`
 *   `invitation-invalid-token`, потому что действие пользователя одно: исправить
 *   то, что он вставил.
 * - **Пять ответов сервера — пять разных сообщений.** `403`, `409`, `410` и
 *   «прочее» не сливаются в одно «не получилось» (AD-38); код показывается
 *   отдельной строкой, потому что текст кода не повторяет.
 * - **Кнопка гаснет без объяснения только там, где объяснять нечего.** Пока поле
 *   пустое, подсказка живёт плейсхолдером; причина включается, когда в поле уже
 *   что-то есть (тот же приём, что у формы приглашения в E8-S4).
 * - **Живая сессия — условие экрана, а не модели.** `DEGRADED`/`REJECTED`
 *   выключают отправку здесь, потому что модель среза о состояниях сессии не
 *   знает (AD-48).
 *
 * Импортируются только **типы** среза: разбор ссылки и его тексты живут в
 * `entities/workspace`, а не здесь, — поэтому решения экрана остаются чистыми, а
 * срез не тянет разметку (AD-50).
 */

import type { InvitationAcceptState } from '@/entities/workspace';
import { COPY } from '@/shared/config';

/**
 * `testID`-контракт разметки (AC8).
 *
 * Один словарь на страницу, тест и статический страж. Префикс `invitation-`
 * не пересекается ни с `workspaces-*` (список областей), ни с `workspace-*`
 * (настройки области): три экрана одной сущности не делят идентификаторы.
 */
export const INVITATION_ACCEPT_SCREEN_TEST_IDS = {
  /** Экран целиком. */
  screen: 'invitation-accept-screen',
  /** Поле токена: в него попадает и ссылка, и ручная вставка (AC2). */
  tokenInput: 'invitation-token-input',
  /** Единственный жест, который шлёт `POST /invitations/accept` (AC2, AC3). */
  submit: 'invitation-accept-submit',
  /** `200`: приглашение принято, показаны `name` и `role` (AC3). */
  accepted: 'invitation-accepted',
  /**
   * Действие «Открыть список областей» в принятом состоянии (AC3).
   *
   * Не входит в обязательный минимум AC8, но без него единственный выход из
   * состояния `accepted` нельзя было бы найти ни тестом, ни стражем.
   */
  acceptedOpenWorkspaces: 'invitation-accepted-open-workspaces',
  /** Неверная ссылка или неверная форма токена — без запроса (AC1, AC2). */
  invalidToken: 'invitation-invalid-token',
  /** `403`: другой email или email не подтверждён (AC4). */
  forbidden: 'invitation-forbidden',
  /** `409`: область удаляется или приглашение использовано (AC4). */
  conflict: 'invitation-conflict',
  /** `410`: срок истёк или приглашение потреблено (AC4). */
  expired: 'invitation-expired',
  /** Прочие отказы: сеть, `503`, форма ответа, неизвестный код (AD-38). */
  error: 'invitation-accept-error',
} as const;

/**
 * Обязательный минимум `testID` из AC8.
 *
 * Массив, а не «сколько вспомнили»: страж проверяет именно его, поэтому
 * потерянный идентификатор — падение теста, а не молчаливая правка разметки.
 */
export const INVITATION_ACCEPT_SCREEN_REQUIRED_TEST_IDS = [
  'invitation-accept-screen',
  'invitation-token-input',
  'invitation-accept-submit',
  'invitation-accepted',
  'invitation-invalid-token',
  'invitation-forbidden',
  'invitation-conflict',
  'invitation-expired',
  'invitation-accept-error',
] as const;

/**
 * Тексты экрана (AC2–AC4, AC8).
 *
 * Ни `Problem.detail`, ни токена, ни почты в текстах нет (AD-39): только
 * требования к форме и объяснения причин.
 */
export const INVITATION_ACCEPT_SCREEN_TEXTS = {
  title: COPY.workspaces.invitations.acceptTitle,
  hint: COPY.workspaces.invitations.acceptHint,
  tokenLabel: COPY.workspaces.invitations.tokenLabel,
  tokenPlaceholder: COPY.workspaces.invitations.tokenPlaceholder,
  submit: COPY.workspaces.invitations.submit,
  submitPending: COPY.workspaces.invitations.submitPending,
  acceptedTitle: COPY.workspaces.invitations.acceptedTitle,
  acceptedWorkspaceLabel: COPY.workspaces.invitations.acceptedWorkspaceLabel,
  acceptedRoleLabel: COPY.workspaces.invitations.acceptedRoleLabel,
  openWorkspaces: COPY.workspaces.invitations.openWorkspaces,
  unsupportedRole: COPY.workspaces.invitations.unsupportedRole,
  offlineHint: COPY.workspaces.invitations.offlineHint,
} as const;

/** Одно сообщение экрана: показывать ли, что сказать и каким кодом (AD-38). */
export interface InvitationAcceptNotice {
  readonly visible: boolean;
  readonly text: string | null;
  readonly code: string | null;
}

const HIDDEN: InvitationAcceptNotice = { visible: false, text: null, code: null };

function noticeOf(text: string, code: string | null): InvitationAcceptNotice {
  return { visible: true, text, code };
}

/** Отказ разбора ссылки в том виде, в каком его отдаёт срез (AC1). */
export interface InvitationAcceptLinkIssue {
  readonly code: string;
  readonly text: string;
}

/** Принятая область в готовом для разметки виде (AC3). */
export interface InvitationAcceptAcceptedView {
  readonly name: string;
  /** `Workspace.role` строкой контракта — без маппинга неизвестного значения. */
  readonly role: string;
  readonly roleLabel: string;
  /** Роль распознана этой сборкой (AD-38). */
  readonly roleSupported: boolean;
  readonly openWorkspacesLabel: string;
}

/** Подпись и доступность кнопки отправки (AC2). */
export interface InvitationAcceptSubmitView {
  readonly enabled: boolean;
  readonly pending: boolean;
  readonly label: string;
}

/** Вход решения: отказ ссылки, состояние среза и состояние сессии. */
export interface InvitationAcceptScreenInput {
  /** Отказ разбора ссылки; `null` — ссылка подошла или её не было (AC1). */
  readonly linkIssue: InvitationAcceptLinkIssue | null;
  readonly accept: InvitationAcceptState;
  /** Сессия позволяет онлайн-мутацию (AD-48). */
  readonly online: boolean;
}

/** Состояние экрана целиком. */
export interface InvitationAcceptScreenView {
  readonly title: string;
  readonly hint: string;
  readonly tokenLabel: string;
  readonly tokenPlaceholder: string;
  /** Значение поля: из ссылки или из вставки (AC2). */
  readonly token: string;
  /** Причина отказа формы, пока пользователь печатает (AC2); `null` — нет. */
  readonly tokenIssueText: string | null;
  /**
   * Та же причина для строки под полем (AC2).
   *
   * `null`, когда рядом уже стоит сообщение об отказе ссылки: два разных
   * объяснения под одним полем читались бы как два разных дефекта.
   */
  readonly inlineTokenIssueText: string | null;
  readonly submit: InvitationAcceptSubmitView;
  /** Принятое приглашение; `null` — приёма не было (AC3). */
  readonly accepted: InvitationAcceptAcceptedView | null;
  readonly invalidToken: InvitationAcceptNotice;
  readonly forbidden: InvitationAcceptNotice;
  readonly conflict: InvitationAcceptNotice;
  readonly expired: InvitationAcceptNotice;
  readonly error: InvitationAcceptNotice;
  /** Сессия не позволяет запрос (AD-48); `null` — позволяет. */
  readonly offlineHint: string | null;
  readonly unsupportedRoleText: string | null;
}

/**
 * Собирает состояние экрана (AC2–AC4).
 *
 * Порядок сообщений повторяет порядок действий пользователя: сначала «ссылка не
 * подходит» (до всякого запроса), затем отказ формы, затем отказ сервера. Пока
 * приём не состоялся, поле и кнопка на месте; после `200` поле пустое (токен
 * стёрт — AC5), а вместо него карточка принятой области.
 *
 * `submit.enabled` требует четырёх вещей: валидную форму, отсутствие запроса,
 * отсутствие принятого приглашения и живую сессию. Первые три даёт модель среза,
 * четвёртое добавляет экран.
 */
export function invitationAcceptScreenState(
  input: InvitationAcceptScreenInput,
): InvitationAcceptScreenView {
  const { accept, online } = input;
  const linkIssue = input.linkIssue;

  // Неверная ссылка — сообщение до запроса: оно важнее отказа формы, потому что
  // объясняет, почему поле пустое. После состоявшегося приёма оно снимается:
  // пользователь уже принял приглашение вставкой, и претензия к ссылке — шум.
  const invalidToken =
    linkIssue !== null && accept.accepted === null
      ? noticeOf(linkIssue.text, linkIssue.code)
      : accept.phase === 'invalid-token'
        ? noticeOf(accept.failure?.text ?? '', accept.failure?.code ?? null)
        : HIDDEN;

  const accepted = accept.accepted;

  // Локальный запрет (`blocked`) — не отказ сервера: запрос не уходил, и
  // показывать его красным «не удалось принять» значило бы выдать своё правило за
  // ответ сервера (AD-48). Его место — подсказка о соединении.
  const blocked = accept.failure?.kind === 'blocked';
  const offlineHint =
    online === false || accept.failure?.code === 'NEEDS_NETWORK'
      ? INVITATION_ACCEPT_SCREEN_TEXTS.offlineHint
      : null;

  return {
    title: INVITATION_ACCEPT_SCREEN_TEXTS.title,
    hint: INVITATION_ACCEPT_SCREEN_TEXTS.hint,
    tokenLabel: INVITATION_ACCEPT_SCREEN_TEXTS.tokenLabel,
    tokenPlaceholder: INVITATION_ACCEPT_SCREEN_TEXTS.tokenPlaceholder,
    token: accept.token,
    tokenIssueText: accept.tokenIssueText,
    inlineTokenIssueText: invalidToken.visible ? null : accept.tokenIssueText,
    submit: {
      enabled: accept.canSubmit && online,
      pending: accept.phase === 'submitting',
      label:
        accept.phase === 'submitting'
          ? INVITATION_ACCEPT_SCREEN_TEXTS.submitPending
          : INVITATION_ACCEPT_SCREEN_TEXTS.submit,
    },
    accepted:
      accepted === null
        ? null
        : {
            name: accepted.name,
            role: accepted.role,
            roleLabel: accepted.roleLabel,
            roleSupported: accepted.roleSupported,
            openWorkspacesLabel: INVITATION_ACCEPT_SCREEN_TEXTS.openWorkspaces,
          },
    invalidToken,
    forbidden:
      accept.phase === 'forbidden'
        ? noticeOf(accept.failure?.text ?? '', accept.failure?.code ?? null)
        : HIDDEN,
    conflict:
      accept.phase === 'conflict'
        ? noticeOf(accept.failure?.text ?? '', accept.failure?.code ?? null)
        : HIDDEN,
    expired:
      accept.phase === 'expired'
        ? noticeOf(accept.failure?.text ?? '', accept.failure?.code ?? null)
        : HIDDEN,
    error:
      accept.phase === 'error' && !blocked
        ? noticeOf(accept.failure?.text ?? '', accept.failure?.code ?? null)
        : HIDDEN,
    offlineHint,
    unsupportedRoleText:
      accepted !== null && !accepted.roleSupported
        ? INVITATION_ACCEPT_SCREEN_TEXTS.unsupportedRole
        : null,
  };
}
