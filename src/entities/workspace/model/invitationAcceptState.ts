/**
 * Чистое ядро экрана приёма приглашения (E8-S5, AC2–AC6; AD-13, AD-36, AD-38,
 * AD-39, AD-48).
 *
 * Рендерера в стеке нет, поэтому «что видно и что можно» проверяется этой
 * функцией: она отвечает на вопрос «в каком состоянии экран и почему» из
 * подтверждённых данных контракта, а не из догадок разметки.
 *
 * Что зафиксировано именно здесь:
 * - **Восемь состояний и ни одного выдуманного.** `idle` — запроса ещё не было,
 *   `submitting` — он идёт, `accepted` — `200` и `Workspace`, `invalid-token` —
 *   форма не прошла проверку (запрос не отправлялся), `forbidden` (`403`),
 *   `conflict` (`409`), `expired` (`410`), `error` — всё остальное. Пять ответов
 *   сервера не сливаются в одно «не получилось» (AD-38).
 * - **Отказ не повторяется.** Ни `403`, ни `409`, ни `410` не становятся
 *   «повторим ещё раз»: `repeatable` истинно только у сетевого отказа и
 *   `429`/`503`, и даже тогда повтор — жест пользователя, а не таймер (AD-48).
 * - **`Workspace` — только для показа.** Имя и роль приезжают из `200` и никуда
 *   не записываются: ни в локальную таблицу, ни в модуль, ни в глобальный объект (AD-51).
 * - **Роль не подменяется.** Незнакомое значение `role` не превращается в
 *   `MEMBER`: оно называется как есть и помечается `roleSupported: false`
 *   (AD-38), чтобы экран не выдавал чужую роль за свою.
 * - **Тексты без секрета.** Ни в одном сообщении нет токена и его префикса, ни
 *   почты, ни `Problem.detail`: только коды и формулировки (AD-39).
 *
 * Чего здесь нет и почему: записи в SQLite (приём ничего не кеширует — AD-51),
 * очереди команд (операция онлайн — AD-48), решения о сессии (его принимает
 * экран: модель не знает состояний сессии, ровно как в E8-S4).
 */

import { ApiError, isRetryableStatus, type Workspace } from '@/shared/api';
import { COPY } from '@/shared/config';

import {
  invitationTokenIssue,
  invitationTokenIssueText,
  type InvitationTokenIssue,
} from './invitationLink';

/**
 * Фаза экрана (AC2–AC4).
 *
 * `invalid-token` отдельно от `error`: «исправьте токен» и «сервер не ответил» —
 * разные действия пользователя. `forbidden`/`conflict`/`expired` отдельно друг
 * от друга, потому что это три разных ответа контракта.
 */
export type InvitationAcceptPhase =
  | 'idle'
  | 'submitting'
  | 'accepted'
  | 'invalid-token'
  | 'forbidden'
  | 'conflict'
  | 'expired'
  | 'error';

/**
 * Класс отказа (AD-38).
 *
 * `blocked` — клиент отказал сам, не отправляя запрос (нет соединения, форма не
 * прошла проверку). Это не `Problem` сервера, и выдавать его за серверный отказ
 * нельзя: иначе «нет связи» выглядело бы как «сервер запретил».
 */
export type InvitationAcceptFailureKind =
  | 'invalid-token'
  | 'forbidden'
  | 'conflict'
  | 'expired'
  | 'network'
  | 'unsupported'
  | 'invalid-response'
  | 'aborted'
  | 'blocked'
  | 'problem';

/** Типизированный отказ приёма. */
export interface InvitationAcceptFailure {
  readonly kind: InvitationAcceptFailureKind;
  /** `Problem.code` контракта, код клиента или код локального запрета. */
  readonly code: string | null;
  /** Осмыслен ли повтор: сеть и `429`/`503` — да, остальное — нет. */
  readonly repeatable: boolean;
  /** Текст для экрана; без токена, почты и тел запросов (AD-39). */
  readonly text: string;
}

/**
 * Тексты причин — в модели, а не в разметке.
 *
 * Кода в текстах нет намеренно: код приходит отдельным полем и показывается
 * отдельной строкой, иначе один и тот же код печатался бы дважды.
 */
const FAILURE_TEXTS = {
  forbidden: COPY.workspaces.invitations.failure.forbidden,
  conflict: COPY.workspaces.invitations.failure.conflict,
  expired: COPY.workspaces.invitations.failure.expired,
  network: COPY.workspaces.invitations.failure.network,
  invalidResponse: COPY.workspaces.invitations.failure.invalidResponse,
  aborted: COPY.workspaces.invitations.failure.aborted,
  unknown: COPY.workspaces.invitations.failure.unknown,
} as const;

/** Текст причины локального запрета: сессия не позволяет онлайн-мутацию. */
export const INVITATION_ACCEPT_NEEDS_NETWORK = COPY.workspaces.invitations.offlineHint;

/** Готовый отказ по строке — чтобы тексты не собирались в разметке. */
function failure(
  kind: InvitationAcceptFailureKind,
  code: string | null,
  repeatable: boolean,
  text: string,
): InvitationAcceptFailure {
  return { kind, code, repeatable, text };
}

/**
 * Локальный запрет: запрос не отправлялся (AC2, AC6; AD-10, AD-48).
 *
 * Отдельный класс, а не «сетевой отказ»: подменить локальное правило сетью
 * значило бы предложить повтор там, где его никто не выполнял.
 */
export function blockedAcceptFailure(
  code: string,
  text: string,
): InvitationAcceptFailure {
  return failure('blocked', code, false, text);
}

/**
 * Отказ формы токена: ровно то, что нашла проверка, и ничего сверх (AC2).
 *
 * `invalid-token` — отдельный класс: запрос не отправлялся, и повторять нечего,
 * пока пользователь не поправит значение.
 */
export function invalidTokenFailure(
  issue: InvitationTokenIssue,
  code: string,
): InvitationAcceptFailure {
  return failure('invalid-token', code, false, invitationTokenIssueText(issue));
}

/**
 * Классифицирует отказ приёма (AC4; AD-38).
 *
 * Решение принимается по `code`, а не по сообщению: `403` (и `EMAIL_NOT_VERIFIED`
 * — второй объявленный код того же ответа) — отказ в доступе, `409` (включая
 * `WORKSPACE_DELETION_IN_PROGRESS`) — конфликт или идущая сага, `410` — конец
 * срока. Неизвестный код остаётся собой и не повторяется: AD-38 запрещает
 * маппинг.
 */
export function describeAcceptInvitationFailure(
  error: unknown,
): InvitationAcceptFailure {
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
      // `EMAIL_NOT_VERIFIED` объявлен на том же `403`: AC4 описывает оба случая
      // одной причиной, и код показывается как есть, а не переписывается.
      case 'EMAIL_NOT_VERIFIED':
        return failure('forbidden', code, false, FAILURE_TEXTS.forbidden);
      case 'CONFLICT':
      case 'WORKSPACE_DELETION_IN_PROGRESS':
        return failure('conflict', code, false, FAILURE_TEXTS.conflict);
      case 'GONE':
        return failure('expired', code, false, FAILURE_TEXTS.expired);
      default:
        return failure(
          'problem',
          code,
          error.status !== undefined && isRetryableStatus(error.status),
          FAILURE_TEXTS.unknown,
        );
    }
  }

  // Неизвестный отказ не выдаётся за сетевой: «нет связи» — конкретная причина, и
  // подменять ею дефект контроллера значило бы обещать повтор (AD-38).
  return failure('invalid-response', 'UNSUPPORTED', false, FAILURE_TEXTS.unknown);
}

/** Роли, которые знает эта сборка: ровно enum `Workspace.role`. */
export type InvitationAcceptRole = 'OWNER' | 'MEMBER';

/** Роль распознана этой сборкой (AD-38). */
export function isKnownInvitationRole(role: string): role is InvitationAcceptRole {
  return role === 'OWNER' || role === 'MEMBER';
}

/**
 * Подпись роли: знакомые значения — по-английски, незнакомое — как есть (AD-38).
 *
 * Значение не переписывается: `role` остаётся строкой контракта, а подпись —
 * только человекочитаемое представление того же значения.
 */
export function invitationRoleLabel(role: string): string {
  if (role === 'OWNER') return COPY.workspaces.owner;
  if (role === 'MEMBER') return COPY.workspaces.member;

  return role;
}

/** Принятая область в терминах модели: только для показа (AC3, AD-51). */
export interface AcceptedInvitationView {
  /** `Workspace.id` — идентификатор, а не секрет; текстом не выводится. */
  readonly workspaceId: string;
  /** `Workspace.name` как есть. */
  readonly name: string;
  /** `Workspace.role` строкой контракта — без маппинга неизвестного значения. */
  readonly role: string;
  /** Подпись роли; у незнакомой — её собственное значение. */
  readonly roleLabel: string;
  /** Роль распознана этой сборкой (AD-38). */
  readonly roleSupported: boolean;
}

/** Состояние экрана целиком. */
export interface InvitationAcceptState {
  readonly phase: InvitationAcceptPhase;
  /** Последний отказ; `null` — отказа нет. */
  readonly failure: InvitationAcceptFailure | null;
  /** Значение поля токена: часть состояния формы, а не разметки (AC2). */
  readonly token: string;
  /** Причина отказа формы; `null` — форма разрешает отправку. */
  readonly tokenIssue: InvitationTokenIssue | null;
  /** Тот же отказ словами (AC2); `null` — объяснять нечего. */
  readonly tokenIssueText: string | null;
  /** Принятая область; `null` — приёма не было (AC3). */
  readonly accepted: AcceptedInvitationView | null;
  /**
   * Форма готова отправить приглашение (AC2–AC4).
   *
   * Про сессию модель не знает: `DEGRADED`/`REJECTED` — свойство состояния
   * сессии, и его применяет экран (`invitationAcceptScreenState`) к этому же
   * полю, ровно как в E8-S4.
   */
  readonly canSubmit: boolean;
}

/** Вход решения: всё, что контроллер знает про форму и ответ. */
export interface InvitationAcceptInput {
  readonly token: string;
  readonly submitting: boolean;
  readonly failure: InvitationAcceptFailure | null;
  /** Ответ `200`; `null` — приёма ещё не было. */
  readonly accepted: Workspace | null;
}

/** Фаза состояния (AC2–AC4). */
function phaseOf(input: InvitationAcceptInput): InvitationAcceptPhase {
  if (input.accepted !== null) return 'accepted';
  if (input.submitting) return 'submitting';

  switch (input.failure?.kind) {
    case undefined:
      return 'idle';
    case 'invalid-token':
      return 'invalid-token';
    case 'forbidden':
      return 'forbidden';
    case 'conflict':
      return 'conflict';
    case 'expired':
      return 'expired';
    default:
      return 'error';
  }
}

/** Собирает принятую область для показа (AC3). */
function acceptedOf(workspace: Workspace): AcceptedInvitationView {
  const role = String(workspace.role);

  return {
    workspaceId: workspace.id,
    name: workspace.name,
    role,
    roleLabel: invitationRoleLabel(role),
    roleSupported: isKnownInvitationRole(role),
  };
}

/**
 * Собирает состояние экрана (AC2–AC5).
 *
 * Чистая функция: те же входы дают то же состояние, и никакого «а если экран ещё
 * монтируется» снаружи не остаётся.
 *
 * `canSubmit` требует трёх вещей: валидную форму, отсутствие идущего запроса и
 * отсутствие уже принятого приглашения. Живая сессия — четвёртое условие, и его
 * добавляет экран.
 */
export function buildInvitationAcceptState(
  input: InvitationAcceptInput,
): InvitationAcceptState {
  const tokenIssue = invitationTokenIssue(input.token);

  return {
    phase: phaseOf(input),
    failure: input.failure,
    token: input.token,
    tokenIssue,
    // Пустое поле не объясняется: пока пользователь ничего не вставил, «вставьте
    // токен» — не ошибка, а подсказка, и её место в плейсхолдере.
    tokenIssueText:
      tokenIssue === null || input.token.length === 0
        ? null
        : invitationTokenIssueText(tokenIssue),
    accepted: input.accepted === null ? null : acceptedOf(input.accepted),
    canSubmit:
      input.accepted === null && !input.submitting && tokenIssue === null,
  };
}
