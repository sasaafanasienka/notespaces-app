/**
 * Чистое ядро секции приглашений (E8-S4, AC1–AC6; AD-11, AD-13, AD-18, AD-38,
 * AD-48, AD-51).
 *
 * Рендерера в стеке нет, поэтому «что видно и что можно» проверяется этой
 * функцией: она отвечает на два вопроса — «как выглядит список» и «можно ли
 * отправить это приглашение» — и отвечает из подтверждённых данных контракта, а не
 * из догадок разметки.
 *
 * Что зафиксировано именно здесь:
 * - **Пять фаз и ни одной выдуманной.** `loading` — ответа ещё нет, `ready` —
 *   список есть, `empty` — `items: []` (это не ошибка), `forbidden` — сервер
 *   отказал в чтении (`403`, потому что читать список может только `OWNER`),
 *   `error` — любой другой отказ. Пустой список никогда не выдаётся за отказ и
 *   наоборот (AC5).
 * - **`status` берётся как есть (AC5).** `PENDING | ACCEPTED | REVOKED | EXPIRED`
 *   показываются значением контракта с человекочитаемой подписью; подпись не
 *   меняет значение, а незнакомый статус не маппится в `PENDING`, а получает
 *   `Unsupported` (AD-38).
 * - **`403` — состояние, а не отсутствие данных.** Скрытая по роли форма и
 *   серверный `403` — разные вещи: форма не показывается, пока чтение не
 *   подтвердило владельца, а `403` живёт отдельной фазой (AD-11).
 * - **Секрета приглашения нет вовсе (AC7).** Ни поля, ни сборки ссылки: контракт
 *   говорит, что ответ на создание приглашения никогда не содержит сырого
 *   значения подтверждения (`openapi.yaml:425`), и модель не восстанавливает его
 *   из `id` (AD-13).
 * - **`409 WORKSPACE_DELETION_IN_PROGRESS` гасит действия.** Пока сервер говорит,
 *   что область удаляется, ни создания, ни отзыва: предлагать действие, которое
 *   гарантированно получит тот же `409`, — это ложь о возможностях (AC4).
 *
 * Чего здесь нет и почему: записи в SQLite (приглашения не кешируются — AD-51),
 * очереди команд (операция онлайн — AD-48), второго источника списка
 * (`MEMBERSHIP_UPSERT` из pull сознательно классифицируется и не потребляется).
 */

import {
  ApiError,
  isRetryableStatus,
  type Invitation,
} from '@/shared/api';
import { createUlid } from '@/shared/lib/core';

import {
  invitationEmailIssue,
  INVITATION_EMAIL_MAX_LENGTH,
  type InvitationEmailIssue,
} from './invitationEmail';

/**
 * Фаза секции: ровно пять значений AC5.
 *
 * `forbidden` отдельно от `error`, потому что «сервер отказал в доступе» и «до
 * сервера не дошли» требуют разных слов и разных действий пользователя (AD-11,
 * AD-38).
 */
export type WorkspaceInvitationsPhase =
  | 'loading'
  | 'ready'
  | 'empty'
  | 'forbidden'
  | 'error';

/** Статусы, которые знает эта сборка: ровно enum `Invitation.status`. */
export type WorkspaceInvitationStatus =
  | 'PENDING'
  | 'ACCEPTED'
  | 'REVOKED'
  | 'EXPIRED';

/**
 * Класс отказа (AD-38).
 *
 * `blocked` — клиент отказал сам, не отправляя запрос: сессия не позволяет
 * онлайн-мутацию или форма не прошла проверку. Это не `Problem` сервера, и
 * выдавать его за серверный отказ нельзя.
 */
export type WorkspaceInvitationsFailureKind =
  | 'network'
  | 'forbidden'
  | 'not-found'
  | 'conflict'
  | 'deletion-in-progress'
  | 'idempotency-reused'
  | 'validation'
  | 'unsupported'
  | 'invalid-response'
  | 'aborted'
  | 'blocked'
  | 'problem';

/** Где случился отказ: чтение списка, создание приглашения или отзыв. */
export type WorkspaceInvitationsFailureScope = 'read' | 'create' | 'revoke';

/** Типизированный отказ секции. */
export interface WorkspaceInvitationsFailure {
  readonly kind: WorkspaceInvitationsFailureKind;
  /** `Problem.code` контракта, код клиента или код локального запрета. */
  readonly code: string | null;
  /** Осмыслен ли повтор: сеть и `429`/`503` — да, остальное — нет. */
  readonly repeatable: boolean;
  /** Текст для экрана; без email и тел запросов (AD-39). */
  readonly text: string;
}

/**
 * Тексты причин запрета — в модели, а не в разметке.
 *
 * Причина принадлежит правилу, а не вёрстке: экран обязан показать её дословно,
 * а тест — сравнить строку, а не искать её в JSX.
 */
export const WORKSPACE_INVITATIONS_REASONS = {
  /** AC1: форма не прошла проверку контракта — запрос не отправлялся. */
  emptyEmail: 'Введите email, на который нужно отправить приглашение.',
  tooLongEmail: `Email длиннее ${INVITATION_EMAIL_MAX_LENGTH} символов — сократите его.`,
  notAsciiEmail:
    'Email должен состоять из печатных ASCII-символов без пробелов и не-латинских букв.',
  atCountEmail: 'В email должен быть ровно один символ @.',
  /** AD-48: сессия не позволяет онлайн-мутацию. */
  needsNetwork: 'Нужно соединение с сервером — действие не отправлено.',
  /** AC4: сага уже идёт, сервер отвечает `409`. */
  deletionInProgress:
    'Рабочая область удаляется — приглашения изменить нельзя (409 WORKSPACE_DELETION_IN_PROGRESS).',
  /** AC5: `403` на чтении — это не «приглашений нет» (AD-11). */
  forbidden:
    'Сервер отказал в доступе к приглашениям: список приглашений доступен только владельцу рабочей области.',
  /** AC6: у принятого, отозванного и истёкшего приглашения отзывать нечего. */
  notPending: 'Отозвать можно только ожидающее приглашение.',
  /** AC5: `items: []` — «нет приглашений», а не отказ. */
  empty: 'Ожидающих приглашений нет.',
} as const;

/**
 * Тексты отказов по классу (AD-38, AD-39: объяснение без данных строки).
 *
 * Кода в текстах нет намеренно: код приходит отдельным полем и показывается
 * отдельной строкой, иначе один и тот же код печатался бы дважды.
 */
const FAILURE_TEXTS = {
  network: 'Нужно соединение с сервером — приглашения не прочитаны.',
  forbidden: 'Сервер отказал в доступе к приглашениям.',
  notFound: 'Рабочей области или приглашения больше нет — список перечитан.',
  conflict: 'Список приглашений изменился — обновите его и повторите действие.',
  deletionInProgress: 'Идёт удаление рабочей области — приглашения изменить нельзя.',
  idempotencyReused:
    'Сервер уже видел этот ключ идемпотентности с другим телом — повтор с тем же ключом не поможет.',
  validation: 'Сервер не принял email: он не соответствует правилам контракта.',
  invalidResponse: 'Ответ сервера не соответствует контракту.',
  aborted: 'Запрос отменён.',
  unknown: 'Не удалось выполнить операцию с приглашениями.',
} as const;

/** Готовый отказ по строке — чтобы тексты не собирались в разметке. */
function failure(
  kind: WorkspaceInvitationsFailureKind,
  code: string | null,
  repeatable: boolean,
  text: string,
): WorkspaceInvitationsFailure {
  return { kind, code, repeatable, text };
}

/**
 * Локальный запрет: запрос не отправлялся (AC1; AD-10, AD-11, AD-48).
 *
 * Отдельный класс, а не «сетевой отказ»: подменить локальное правило сетью
 * значило бы предложить повтор там, где его никто не выполнял.
 */
export function blockedInvitationsFailure(
  code: string,
  text: string,
): WorkspaceInvitationsFailure {
  return failure('blocked', code, false, text);
}

/**
 * Классифицирует отказ операции с приглашениями (AC2–AC6; AD-38).
 *
 * Решение принимается по `code`, а не по сообщению: `403` — отказ в доступе,
 * `404` — строки больше нет, `409 CONFLICT` — список изменился,
 * `409 WORKSPACE_DELETION_IN_PROGRESS` — сага удаления, `409
 * IDEMPOTENCY_KEY_REUSED` — ключ уже был с другим телом, `422` — сервер не принял
 * email. Неизвестный код остаётся собой и не повторяется: AD-38 запрещает маппинг.
 */
export function describeWorkspaceInvitationsFailure(
  error: unknown,
): WorkspaceInvitationsFailure {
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
      case 'NOT_FOUND':
        return failure('not-found', code, false, FAILURE_TEXTS.notFound);
      case 'CONFLICT':
        return failure('conflict', code, false, FAILURE_TEXTS.conflict);
      case 'WORKSPACE_DELETION_IN_PROGRESS':
        return failure(
          'deletion-in-progress',
          code,
          false,
          FAILURE_TEXTS.deletionInProgress,
        );
      case 'IDEMPOTENCY_KEY_REUSED':
        return failure('idempotency-reused', code, false, FAILURE_TEXTS.idempotencyReused);
      case 'VALIDATION_FAILED':
        return failure('validation', code, false, FAILURE_TEXTS.validation);
      default:
        return failure(
          'problem',
          code,
          error.status !== undefined && isRetryableStatus(error.status),
          FAILURE_TEXTS.unknown,
        );
    }
  }

  // Неизвестный отказ не выдаётся за сетевой: «нет связи» — конкретная причина,
  // и подменять ею дефект контроллера значило бы обещать повтор (AD-38).
  return failure('invalid-response', 'UNSUPPORTED', false, FAILURE_TEXTS.unknown);
}

/** Тексты причин локального запрета по коду проверки формы (AC1). */
export function invitationEmailIssueText(issue: InvitationEmailIssue): string {
  switch (issue) {
    case 'empty':
      return WORKSPACE_INVITATIONS_REASONS.emptyEmail;
    case 'too-long':
      return WORKSPACE_INVITATIONS_REASONS.tooLongEmail;
    case 'not-ascii':
      return WORKSPACE_INVITATIONS_REASONS.notAsciiEmail;
    default:
      return WORKSPACE_INVITATIONS_REASONS.atCountEmail;
  }
}

/**
 * Код локального отказа по причине проверки формы (AC1).
 *
 * Отдельные коды, а не один `EMAIL_INVALID`: экран и тест различают «пусто» и
 * «кириллица», и отчёт называет причину, а не «форма не прошла».
 */
export function invitationEmailIssueCode(issue: InvitationEmailIssue): string {
  switch (issue) {
    case 'empty':
      return 'EMAIL_EMPTY';
    case 'too-long':
      return 'EMAIL_TOO_LONG';
    case 'not-ascii':
      return 'EMAIL_NOT_ASCII';
    default:
      return 'EMAIL_AT_COUNT';
  }
}

/**
 * Намерение пригласить email (AC2, AC3).
 *
 * Ключ идемпотентности — часть намерения, а не попытки: он рождается один раз
 * вместе с email и живёт до успеха или до правки адреса. `ULID` — 26 символов,
 * то есть внутри объявленного контрактом диапазона 16…128, и это тот же
 * генератор, что у создания области (E8-S1), а не второй.
 */
export interface WorkspaceInvitationIntent {
  readonly email: string;
  readonly idempotencyKey: string;
}

/** Создаёт намерение: email как есть и один ULID под `Idempotency-Key`. */
export function createInvitationIntent(
  email: string,
  generateId: () => string = createUlid,
): WorkspaceInvitationIntent {
  return { email, idempotencyKey: generateId() };
}

/** Значения `status`, которые знает эта сборка (enum контракта). */
function isKnownStatus(status: string): status is WorkspaceInvitationStatus {
  return (
    status === 'PENDING' ||
    status === 'ACCEPTED' ||
    status === 'REVOKED' ||
    status === 'EXPIRED'
  );
}

/**
 * Подпись статуса: знакомые значения — по-русски, незнакомое — как есть (AC5).
 *
 * Значение не переписывается: `status` остаётся строкой контракта, а подпись —
 * только человекочитаемое представление того же значения (AD-38).
 */
export function invitationStatusLabel(status: string): string {
  if (status === 'PENDING') return 'Ожидает';
  if (status === 'ACCEPTED') return 'Принято';
  if (status === 'REVOKED') return 'Отозвано';
  if (status === 'EXPIRED') return 'Истекло';

  return status;
}

/** Одна строка списка в терминах модели (AC5, AC6). */
export interface WorkspaceInvitationRowView {
  /** Ключ строки и идентификатор действия; текстом не выводится. */
  readonly invitationId: string;
  /** Email, на который выдано приглашение; не логируется нигде (AD-39). */
  readonly email: string;
  /** `status` строкой контракта — без маппинга неизвестного значения. */
  readonly status: string;
  /** Подпись статуса; у незнакомого — его собственное значение. */
  readonly statusLabel: string;
  /** Статус распознан этой сборкой (AD-38). */
  readonly statusSupported: boolean;
  /** `expiresAt` строкой контракта: даты сервера клиент не пересчитывает. */
  readonly expiresAt: string;
  /** `createdAt` строкой контракта. */
  readonly createdAt: string;
  /**
   * Действие «отозвать» доступно этой строке (AC6).
   *
   * Только `PENDING`: у принятого, отозванного и истёкшего приглашения отзывать
   * нечего, а незнакомый статус не получает прав вовсе (AD-38). Серверное
   * «already inactive» при этом остаётся успехом — `204`, а не ошибкой.
   */
  readonly revocable: boolean;
  /** Запрос по этой строке уже идёт: второй не отправляется (AC6). */
  readonly pending: boolean;
}

/** Состояние секции целиком. */
export interface WorkspaceInvitationsState {
  readonly phase: WorkspaceInvitationsPhase;
  readonly rows: readonly WorkspaceInvitationRowView[];
  /** Последний отказ; `null` — отказа нет. */
  readonly failure: WorkspaceInvitationsFailure | null;
  readonly failureScope: WorkspaceInvitationsFailureScope | null;
  /** Строка, по которой идёт отзыв; `null` — не идёт. */
  readonly pendingInvitationId: string | null;
  /** Создание идёт: форма не отправляет второй запрос (AC3). */
  readonly creating: boolean;
  /** Сервер сказал «идёт удаление»: действия больше не предлагаются (AC4). */
  readonly deletionInProgress: boolean;
  /** В списке есть незнакомый статус: экран обязан это назвать (AD-38). */
  readonly unsupportedStatus: boolean;
  /**
   * Список прочитан без отказа чтения (AC5).
   *
   * `items: []` — тоже прочитанный список: отсутствие приглашений не лишает
   * владельца права пригласить, поэтому форма создания живёт по этому признаку, а
   * не по фазе `ready`. Читать список может только `OWNER`, значит успешный `GET` —
   * это и есть серверное подтверждение роли (AD-11).
   */
  readonly listRead: boolean;
  /** Черновик email — часть состояния формы, а не разметки (AC1). */
  readonly email: string;
  /** Причина отказа формы; `null` — форма разрешает отправку. */
  readonly emailIssue: InvitationEmailIssue | null;
  /**
   * Тот же отказ словами (AC1); `null` — объяснять нечего.
   *
   * Текст считается в модели, а не в разметке: страница не импортирует срез
   * `entities/workspace` во время исполнения, поэтому формулировка приезжает
   * готовой строкой. Показывать его нужно и до нажатия — иначе кнопка гаснет без
   * объяснения, и пользователь не знает, что именно не так с адресом.
   */
  readonly emailIssueText: string | null;
  /**
   * Форма готова отправить приглашение (AC1, AC3, AC4).
   *
   * Про сессию модель не знает: `DEGRADED`/`REJECTED` — свойство состояния сессии,
   * и его применяет экран (`invitationsSectionState`) к этому же полю, ровно как
   * `workspaceCreateAvailability` применяет его к форме создания области. Так одно
   * и то же правило проверяется тестом, а не взглядом на JSX.
   */
  readonly canSubmit: boolean;
}

/** Вход решения: всё, что контроллер знает про список и форму. */
export interface WorkspaceInvitationsInput {
  /** `null` — ответа ещё не было (пустой список — это `[]`, а не `null`). */
  readonly invitations: readonly Invitation[] | null;
  readonly loading: boolean;
  readonly failure: WorkspaceInvitationsFailure | null;
  readonly failureScope: WorkspaceInvitationsFailureScope | null;
  readonly pendingInvitationId: string | null;
  readonly creating: boolean;
  readonly deletionInProgress: boolean;
  readonly email: string;
}

/**
 * Фаза секции (AC5).
 *
 * Порядок: отказ чтения → отсутствие ответа → пусто → список. Отказ **действия**
 * фазу не меняет: список уже прочитан и остаётся на экране, а отказ показывается
 * отдельной строкой — иначе `403` на отзыве стирал бы данные, которые сервер
 * только что отдал.
 */
function phaseOf(input: WorkspaceInvitationsInput): WorkspaceInvitationsPhase {
  const readFailure = input.failureScope === 'read' ? input.failure : null;

  if (readFailure?.kind === 'forbidden') return 'forbidden';
  if (readFailure !== null) return 'error';

  if (input.invitations === null) {
    return input.loading ? 'loading' : 'error';
  }

  if (input.invitations.length === 0) return 'empty';

  return 'ready';
}

/** Собирает строку: решение принимает модель, не разметка (AC5, AC6). */
function rowOf(
  invitation: Invitation,
  input: WorkspaceInvitationsInput,
): WorkspaceInvitationRowView {
  const status = String(invitation.status);
  const supported = isKnownStatus(status);
  const revocable = supported && status === 'PENDING' && !input.deletionInProgress;

  return {
    invitationId: invitation.id,
    email: invitation.email,
    status,
    statusLabel: invitationStatusLabel(status),
    statusSupported: supported,
    expiresAt: invitation.expiresAt,
    createdAt: invitation.createdAt,
    revocable,
    pending: input.pendingInvitationId === invitation.id,
  };
}

/**
 * Собирает состояние секции (AC1, AC3–AC6).
 *
 * Чистая функция: те же входы дают то же состояние, и никакого «а что если экран
 * ещё монтируется» снаружи не остаётся.
 *
 * `canSubmit` требует трёх вещей: прочитанный список (значит, сервер подтвердил
 * владельца), валидный email и отсутствие идущего запроса. Живая сессия — четвёртое
 * условие, и его добавляет экран: модель не знает о состояниях сессии (AD-48 —
 * решение «начинать ли мутацию» принимается там, где известно состояние).
 *
 * Пустой список — не отказ: `items: []` выключает строки, но не форму (AC5).
 */
export function buildWorkspaceInvitationsState(
  input: WorkspaceInvitationsInput,
): WorkspaceInvitationsState {
  const phase = phaseOf(input);
  const rows = (input.invitations ?? []).map((invitation) => rowOf(invitation, input));
  const emailIssue = invitationEmailIssue(input.email);
  const readFailure = input.failureScope === 'read' ? input.failure : null;
  const listRead = input.invitations !== null && readFailure === null;

  return {
    phase,
    rows,
    failure: input.failure,
    failureScope: input.failureScope,
    pendingInvitationId: input.pendingInvitationId,
    creating: input.creating,
    deletionInProgress: input.deletionInProgress,
    unsupportedStatus: rows.some((row) => !row.statusSupported),
    listRead,
    email: input.email,
    emailIssue,
    // Пустое поле не объясняется: пока пользователь ничего не ввёл, «введите
    // email» — не ошибка, а подсказка, и её место в плейсхолдере.
    emailIssueText:
      emailIssue === null || input.email.length === 0
        ? null
        : invitationEmailIssueText(emailIssue),
    canSubmit:
      listRead &&
      !input.creating &&
      !input.deletionInProgress &&
      emailIssue === null,
  };
}
