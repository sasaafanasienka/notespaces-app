/**
 * Чистое ядро секции участников (E8-S3, AC1, AC2, AC4, AC5; AD-11, AD-18, AD-38,
 * AD-41, AD-51).
 *
 * Рендерера в стеке нет, поэтому «что видно и что можно» проверяется этой
 * функцией: она отвечает на два вопроса — «как выглядит список» и «можно ли
 * убрать этого участника» — и отвечает из подтверждённых данных контракта, а не
 * из догадок разметки.
 *
 * Что зафиксировано именно здесь:
 * - **Пять фаз и ни одной выдуманной.** `loading` — ответа ещё нет, `ready` —
 *   список есть, `empty` — `items: []` (это не ошибка), `forbidden` — сервер
 *   отказал в чтении (`403`, которого контракт не объявляет, но который
 *   типизирован), `error` — любой другой отказ. Пустой список никогда не
 *   выдаётся за отказ и наоборот (AC2).
 * - **`403` — состояние, а не отсутствие данных.** Скрытая по роли кнопка и
 *   серверный `403` — разные вещи: первая живёт в `canRemoveMember`
 *   (`owner-only`), второй — в фазе `forbidden` (AD-11).
 * - **Себя владелец не удаляет.** `canRemoveMember` возвращает запрет с причиной
 *   `self`, а не «просто false»: причина нужна и разметке, и тесту, и отчёту
 *   (AC5, контракт: «The owner cannot remove themselves»).
 * - **Неизвестное — `Unsupported`, не маппинг (AD-38).** Незнакомый `role`
 *   участника показывается как есть, но действие запрещено с причиной
 *   `unsupported`; незнакомый `kind` области тоже не получает прав.
 * - **`409 WORKSPACE_DELETION_IN_PROGRESS` гасит действия.** Пока сервер говорит,
 *   что область удаляется, кнопок нет: предлагать действие, которое гарантированно
 *   получит тот же `409`, — это ложь о возможностях (AC4).
 *
 * Чего здесь нет и почему: записи в SQLite (участники не кешируются — AD-51),
 * очереди команд (операция онлайн — AD-48), второго источника списка (`MEMBERSHIP_UPSERT`
 * из pull сознательно классифицируется и не потребляется).
 */

import { ApiError, isRetryableStatus, type Workspace, type WorkspaceMember } from '@/shared/api';

/**
 * Фаза секции: ровно пять значений AC1, AC2.
 *
 * `forbidden` отдельно от `error`, потому что «сервер отказал в доступе» и «до
 * сервера не дошли» требуют разных слов и разных действий пользователя (AD-11,
 * AD-38).
 */
export type WorkspaceMembersPhase = 'loading' | 'ready' | 'empty' | 'forbidden' | 'error';

/**
 * Почему участника нельзя убрать (AC5).
 *
 * `owner-only` — текущий пользователь не владелец области: роль в UI, авторитет
 * у сервера (AD-11). `self` — это строка самого владельца. `unsupported` —
 * незнакомая роль участника или вид области (AD-38).
 */
export type WorkspaceMemberBlockReason = 'owner-only' | 'self' | 'unsupported';

/**
 * Класс отказа (AD-38).
 *
 * `blocked` — клиент отказал сам, не отправляя запрос: сессия не позволяет
 * онлайн-мутацию или локальное правило запретило действие. Это не `Problem`
 * сервера, и выдавать его за серверный отказ нельзя.
 */
export type WorkspaceMembersFailureKind =
  | 'network'
  | 'forbidden'
  | 'not-found'
  | 'conflict'
  | 'deletion-in-progress'
  | 'unsupported'
  | 'invalid-response'
  | 'aborted'
  | 'blocked'
  | 'problem';

/** Откуда пришёл отказ: чтение списка или действие над строкой. */
export type WorkspaceMembersFailureScope = 'read' | 'action';

/** Типизированный отказ секции. */
export interface WorkspaceMembersFailure {
  readonly kind: WorkspaceMembersFailureKind;
  /** `Problem.code` контракта, код клиента или код локального запрета. */
  readonly code: string | null;
  /** Осмыслен ли повтор: сеть и `429`/`503` — да, остальное — нет. */
  readonly repeatable: boolean;
  /** Текст для экрана; без email участника и тел запросов (AD-39). */
  readonly text: string;
}

/**
 * Тексты причин запрета — в модели, а не в разметке.
 *
 * Причина принадлежит правилу, а не вёрстке: экран обязан показать её дословно,
 * а тест — сравнить строку, а не искать её в JSX.
 */
export const WORKSPACE_MEMBERS_REASONS = {
  /** AD-11: роль — UX, авторитет у сервера. */
  ownerOnly: 'Убирать участников может только владелец рабочей области.',
  /** AC5: контракт запрещает владельцу убирать себя. */
  self: 'Владелец не может убрать себя из своей рабочей области.',
  /** AD-10: у личной области участников нет вовсе. */
  personal: 'Личная рабочая область не имеет участников.',
  /** AD-38: незнакомое значение enum не маппится в известное. */
  unsupported:
    'Эта сборка не понимает роль участника или вид рабочей области, поэтому действие недоступно.',
  /** AC4: сага уже идёт, сервер отвечает `409`. */
  deletionInProgress:
    'Рабочая область удаляется — участников изменить нельзя (409 WORKSPACE_DELETION_IN_PROGRESS).',
  /** AC4: запрос не отправлялся, потому что сессия не позволяет мутацию. */
  needsNetwork: 'Нужно соединение с сервером — действие не отправлено.',
} as const;

/**
 * Тексты отказов по классу (AD-38, AD-39: объяснение без данных участника).
 *
 * Кода в текстах нет намеренно: код приходит отдельным полем code и
 * показывается отдельной строкой. Иначе один и тот же код печатался бы дважды —
 * и в объяснении, и в подписи рядом с ним.
 */
const FAILURE_TEXTS = {
  network: 'Нужно соединение с сервером — участники не прочитаны.',
  forbidden: 'Сервер отказал в доступе к участникам.',
  notFound: 'Рабочей области или участника больше нет — список перечитан.',
  conflict: 'Список участников изменился — обновите его и повторите действие.',
  deletionInProgress: 'Идёт удаление рабочей области — участников изменить нельзя.',
  invalidResponse: 'Ответ сервера не соответствует контракту.',
  aborted: 'Запрос отменён.',
  unknown: 'Не удалось выполнить операцию с участниками.',
} as const;

/** Готовый отказ по строке — чтобы тексты не собирались в разметке. */
function failure(
  kind: WorkspaceMembersFailureKind,
  code: string | null,
  repeatable: boolean,
  text: string,
): WorkspaceMembersFailure {
  return { kind, code, repeatable, text };
}

/**
 * Локальный запрет: запрос не отправлялся (AC4, AC5; AD-10, AD-11).
 *
 * Отдельный класс, а не «сетевой отказ»: подменить локальное правило сетью
 * значило бы предложить повтор там, где его никто не выполнял.
 */
export function blockedMembersFailure(
  code: string,
  text: string,
): WorkspaceMembersFailure {
  return failure('blocked', code, false, text);
}

/**
 * Классифицирует отказ операции с участниками (AC2, AC4; AD-38).
 *
 * Решение принимается по `code`, а не по сообщению: `403` — отказ в доступе,
 * `404` — строки больше нет, `409 CONFLICT` — список изменился,
 * `409 WORKSPACE_DELETION_IN_PROGRESS` — сага удаления. Неизвестный код остаётся
 * собой и не повторяется: AD-38 запрещает маппинг.
 */
export function describeWorkspaceMembersFailure(
  error: unknown,
): WorkspaceMembersFailure {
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
      default:
        return failure(
          'problem',
          code,
          error.status !== undefined && isRetryableStatus(error.status),
          // Код показывается отдельной строкой, а не вклеивается в объяснение:
          // иначе он печатался бы дважды (AD-38).
          FAILURE_TEXTS.unknown,
        );
    }
  }

  // Неизвестный отказ не выдаётся за сетевой: «нет связи» — конкретная причина,
  // и подменять ею дефект контроллера значило бы обещать повтор (AD-38).
  return failure('invalid-response', 'UNSUPPORTED', false, FAILURE_TEXTS.unknown);
}

/**
 * Поля области, которые нужны решению: ровно то, что есть в `Workspace`.
 *
 * `lifecycle` здесь нет намеренно: видимость секции решает экран настроек
 * (`workspaceSettingsScreenState`), а модель строки отвечает только за роль и
 * владельца. Два места не решают один и тот же вопрос.
 */
export type WorkspaceMembersWorkspace = Pick<Workspace, 'kind' | 'role' | 'ownerId'>;

/** Вход `canRemoveMember`: область, текущий пользователь и строка (AC5). */
export interface CanRemoveMemberInput {
  readonly workspace: WorkspaceMembersWorkspace;
  /** Принципал сессии; `null` — ещё не известен (тогда решает `ownerId`). */
  readonly currentUserId: string | null;
  readonly member: Pick<WorkspaceMember, 'userId' | 'role'>;
}

/** Результат решения: разрешение без причины или запрет с причиной (AC5). */
export type CanRemoveMemberResult =
  | { readonly allowed: true; readonly reason: null }
  | { readonly allowed: false; readonly reason: WorkspaceMemberBlockReason };

/** Значения `role`, которые знает эта сборка (enum контракта). */
function isKnownRole(role: string): boolean {
  return role === 'OWNER' || role === 'MEMBER';
}

/**
 * Можно ли убрать этого участника (AC5; AD-10, AD-11, AD-38).
 *
 * Порядок проверок — от «что это вообще за область» к «что это за строка»:
 * 1. вид области: у `PERSONAL` участников нет вовсе (`unsupported`), незнакомый
 *    `kind` — тоже;
 * 2. роль текущего пользователя: убирает только владелец (`owner-only`);
 * 3. роль самого участника: незнакомая — `unsupported`, а не «сойдёт за
 *    `MEMBER`» (AD-38);
 * 4. сам владелец: строку с `userId === Workspace.ownerId` (или со своим
 *    `userId`) не удаляют никогда (`self`).
 *
 * Причина возвращается строкой, а не только `false`: разметка показывает её
 * дословно, а тест сравнивает значение, а не ищет текст в JSX.
 */
export function canRemoveMember(
  input: CanRemoveMemberInput,
): CanRemoveMemberResult {
  const kind: string = input.workspace.kind;
  const workspaceRole: string = input.workspace.role;

  if (kind !== 'SHARED') {
    return { allowed: false, reason: 'unsupported' };
  }

  if (workspaceRole !== 'OWNER') {
    return { allowed: false, reason: 'owner-only' };
  }

  const memberRole: string = input.member.role;
  if (!isKnownRole(memberRole)) {
    return { allowed: false, reason: 'unsupported' };
  }

  if (input.member.userId === input.workspace.ownerId) {
    return { allowed: false, reason: 'self' };
  }

  if (input.currentUserId !== null && input.member.userId === input.currentUserId) {
    return { allowed: false, reason: 'self' };
  }

  return { allowed: true, reason: null };
}

/** Текст причины запрета по её коду. */
export function memberBlockText(reason: WorkspaceMemberBlockReason): string {
  switch (reason) {
    case 'self':
      return WORKSPACE_MEMBERS_REASONS.self;
    case 'owner-only':
      return WORKSPACE_MEMBERS_REASONS.ownerOnly;
    default:
      return WORKSPACE_MEMBERS_REASONS.unsupported;
  }
}

/** Одна строка списка в терминах модели (AC1, AC5). */
export interface WorkspaceMemberRowView {
  /** Ключ строки и идентификатор действия; текстом не выводится (AC1). */
  readonly userId: string;
  /** Почта участника как есть; не логируется нигде (AD-39). */
  readonly email: string;
  /** Роль строкой контракта — без маппинга неизвестного значения. */
  readonly role: string;
  /** Подпись роли; у незнакомой — её собственное значение. */
  readonly roleLabel: string;
  /** `joinedAt` строкой контракта: даты сервера клиент не пересчитывает. */
  readonly joinedAt: string;
  /** Действие доступно этой роли и этой строке. */
  readonly canRemove: boolean;
  /** Почему действия нет; `null` — действие есть. */
  readonly blockedReason: WorkspaceMemberBlockReason | null;
  /**
   * Тот же запрет словами.
   *
   * Текст принадлежит модели, а не экрану: страница настроек не импортирует
   * срез entities/workspace во время исполнения (её состояние проверяется в
   * node, а индекс среза тянет eact-native), поэтому готовая строка приезжает
   * строкой, а не собирается в разметке.
   */
  readonly blockedText: string | null;
  /** Запрос по этой строке уже идёт: второй не отправляется (AC3). */
  readonly pending: boolean;
}

/** Состояние секции целиком. */
export interface WorkspaceMembersState {
  readonly phase: WorkspaceMembersPhase;
  readonly rows: readonly WorkspaceMemberRowView[];
  /** Последний отказ; `null` — отказа нет. */
  readonly failure: WorkspaceMembersFailure | null;
  readonly failureScope: WorkspaceMembersFailureScope | null;
  /** Строка, по которой идёт удаление; `null` — не идёт. */
  readonly pendingUserId: string | null;
  /** Сервер сказал «идёт удаление»: действия больше не предлагаются (AC4). */
  readonly deletionInProgress: boolean;
  /** В списке есть незнакомая роль: экран обязан это назвать (AD-38). */
  readonly unsupportedRole: boolean;
  /** Хотя бы одну строку можно убрать. */
  readonly canRemoveAny: boolean;
}

/** Вход решения: всё, что контроллер знает про список. */
export interface WorkspaceMembersInput {
  /** `null` — ответа ещё не было (пустой список — это `[]`, а не `null`). */
  readonly members: readonly WorkspaceMember[] | null;
  readonly loading: boolean;
  readonly failure: WorkspaceMembersFailure | null;
  readonly failureScope: WorkspaceMembersFailureScope | null;
  readonly pendingUserId: string | null;
  readonly workspace: WorkspaceMembersWorkspace | null;
  readonly currentUserId: string | null;
  readonly deletionInProgress: boolean;
}

/** Подпись роли: знакомые значения — по-русски, незнакомое — как есть. */
function roleLabelOf(role: string): string {
  if (role === 'OWNER') return 'Владелец';
  if (role === 'MEMBER') return 'Участник';

  return role;
}

/** Собирает строку: решение принимает `canRemoveMember`, не разметка (AC5). */
function rowOf(
  member: WorkspaceMember,
  input: WorkspaceMembersInput,
): WorkspaceMemberRowView {
  const decision =
    input.workspace === null
      ? ({ allowed: false, reason: 'unsupported' } as const)
      : canRemoveMember({
          workspace: input.workspace,
          currentUserId: input.currentUserId,
          member,
        });

  // Пока сервер говорит «идёт удаление», действие не предлагается вовсе: это то
  // же состояние саги, что в E8-S2, и повтор получил бы тот же `409` (AC4).
  const allowed = decision.allowed && !input.deletionInProgress;

  return {
    userId: member.userId,
    email: member.email,
    role: member.role,
    roleLabel: roleLabelOf(member.role),
    joinedAt: member.joinedAt,
    canRemove: allowed,
    blockedReason: allowed ? null : (decision.reason ?? null),
    blockedText:
      allowed || decision.reason === null ? null : memberBlockText(decision.reason),
    pending: input.pendingUserId === member.userId,
  };
}

/**
 * Фаза секции (AC1, AC2).
 *
 * Порядок: отказ чтения → отсутствие ответа → пусто → список. Отказ **действия**
 * фазу не меняет: список уже прочитан и остаётся на экране, а отказ показывается
 * отдельной строкой — иначе `403` на удалении стирал бы данные, которые сервер
 * только что отдал.
 */
function phaseOf(input: WorkspaceMembersInput): WorkspaceMembersPhase {
  const readFailure = input.failureScope === 'read' ? input.failure : null;

  if (readFailure?.kind === 'forbidden') return 'forbidden';
  if (readFailure !== null) return 'error';

  if (input.members === null) {
    return input.loading ? 'loading' : 'error';
  }

  if (input.members.length === 0) return 'empty';

  return 'ready';
}

/**
 * Собирает состояние секции (AC1, AC2, AC4, AC5).
 *
 * Чистая функция: те же входы дают то же состояние, и никакого «а что если экран
 * ещё монтируется» снаружи не остаётся.
 */
export function buildWorkspaceMembersState(
  input: WorkspaceMembersInput,
): WorkspaceMembersState {
  const phase = phaseOf(input);
  const rows = (input.members ?? []).map((member) => rowOf(member, input));

  return {
    phase,
    rows,
    failure: input.failure,
    failureScope: input.failureScope,
    pendingUserId: input.pendingUserId,
    deletionInProgress: input.deletionInProgress,
    unsupportedRole: rows.some((row) => !isKnownRole(row.role)),
    canRemoveAny: rows.some((row) => row.canRemove),
  };
}
