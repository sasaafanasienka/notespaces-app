/**
 * Модель ролей и возможностей workspace'а (E8-S1, AC7; AD-10, AD-11, AD-38).
 *
 * Одна чистая функция отвечает на единственный вопрос: «что этот пользователь
 * может сделать с этой рабочей областью». Разметка не решает это по месту и не
 * проверяет `kind`/`role`/`lifecycle` сама — иначе `PERSONAL` защищался бы в
 * каждом экране отдельно, а забыть одну кнопку было бы вопросом времени.
 *
 * Что здесь зафиксировано и почему:
 * - **`PERSONAL` — инвариант (AD-10).** Ни переименования, ни удаления, ни
 *   восстановления, ни участников, ни приглашений: личная область не удаляется
 *   и не передаётся, сама защита серверная, а клиент просто не рисует действие.
 *   Заметки в ней создаются — это её единственное назначение.
 * - **Роль — UX (AD-11).** `OWNER` управляет областью и участниками, `MEMBER`
 *   создаёт и редактирует заметки. Это не авторизация: сервер вернёт `403` там,
 *   где роль соврала, и `403` показывается, а не прячется (S2/S3).
 * - **Неизвестное — `Unsupported` (AD-38).** Незнакомое значение `kind`, `role`
 *   или `lifecycle` не превращается в «сойдёт за `MEMBER`» и не бросает
 *   исключение: все действия `false`, а в `unsupportedField` назван тот
 *   единственный, который не распознан. Иначе новая серверная роль молча
 *   получила бы права чужой.
 *
 * `lifecycle` входит в набор действий (E8-S2): пока идёт сага удаления
 * (`DELETING`), сервер отвечает `409` на любую мутацию данных и
 * `409 WORKSPACE_DELETION_IN_PROGRESS` на восстановление, поэтому ни одного
 * действия не предлагается; после `TOMBSTONED` остаётся ровно восстановление в
 * окне retention. Кнопка, показанная там, где сервер гарантированно откажет, —
 * это ложь о возможностях, а не «забота».
 */

import type { Workspace } from '@/shared/api';

/** Как модель называет вид области для UI (строки контракта — не этот тип). */
export type WorkspaceCapabilityKind = 'personal' | 'shared' | 'unsupported';

/** Как модель называет роль; `none` — только у `Unsupported`. */
export type WorkspaceCapabilityRole = 'owner' | 'member' | 'none';

/** Какое поле не распознано у `Unsupported`-области. */
export type WorkspaceUnsupportedField = 'kind' | 'role' | 'lifecycle';

/**
 * Возможности одной рабочей области.
 *
 * Положительные флаги перечислены, а не выводятся из `kind`: экран читает
 * `canDelete`, а не «`kind === 'SHARED' && role === 'OWNER'`». Второй такой
 * предикат в разметке однажды разошёлся бы с этим.
 */
export interface WorkspaceCapabilities {
  readonly kind: WorkspaceCapabilityKind;
  readonly role: WorkspaceCapabilityRole;
  /**
   * Создание заметок и запись в них.
   *
   * Единственное действие, которое даёт «просто членство» в `READY`-области
   * (AD-10) и которое замирает вместе с областью в `DELETING`/`TOMBSTONED`.
   */
  readonly canCreateNotes: boolean;
  readonly canRename: boolean;
  readonly canDelete: boolean;
  readonly canRestore: boolean;
  readonly canManageMembers: boolean;
  readonly canInvite: boolean;
  /**
   * Незнакомое поле; `null` у всех распознанных областей.
   *
   * Явная причина вместо немого «всё `false`»: экран показывает, чего именно
   * эта сборка не понимает (AD-38), и не выдаёт отказ за «у вас нет прав».
   */
  readonly unsupportedField: WorkspaceUnsupportedField | null;
}

/** Все действия запрещены — база для `PERSONAL` и для `Unsupported`. */
const NO_ACTIONS = {
  canCreateNotes: false,
  canRename: false,
  canDelete: false,
  canRestore: false,
  canManageMembers: false,
  canInvite: false,
} as const;

/** Область, которую эта сборка не понимает: все действия `false` (AD-38). */
function unsupported(field: WorkspaceUnsupportedField): WorkspaceCapabilities {
  return {
    ...NO_ACTIONS,
    kind: 'unsupported',
    role: 'none',
    unsupportedField: field,
  };
}

/** Поля, которые нужны функции: ровно то, что есть в `Workspace`. */
export type WorkspaceCapabilityInput = Pick<Workspace, 'kind' | 'role' | 'lifecycle'>;

/**
 * Возможности рабочей области (AC7).
 *
 * Значения читаются как строки: контрактный тип — объединение литералов, но
 * сервер может прислать то, чего эта сборка не знает, и проверка «равно
 * `PERSONAL`» обязана отработать на произвольной строке, а не упасть на типе.
 *
 * Жизненный цикл сужает роль (E8-S2, AC3–AC5):
 * - `READY` — то, что даёт роль: владелец управляет областью, участник пишет
 *   заметки. Восстановление не предлагается: удаления ещё не было, и restore
 *   вернул бы `409`/`404` — действие без смысла;
 * - `DELETING` — ничего: сага уже идёт, данные и приглашения заморожены, а
 *   отменить её клиент не может (AD-11);
 * - `TOMBSTONED` — только восстановление владельцу: это единственное, что
 *   сервер разрешает до истечения окна retention (AD-46).
 */
export function workspaceCapabilities(
  workspace: WorkspaceCapabilityInput,
): WorkspaceCapabilities {
  const kind: string = workspace.kind;
  const role: string = workspace.role;
  const lifecycle: string = workspace.lifecycle;

  if (kind !== 'PERSONAL' && kind !== 'SHARED') {
    return unsupported('kind');
  }

  if (role !== 'OWNER' && role !== 'MEMBER') {
    return unsupported('role');
  }

  if (lifecycle !== 'READY' && lifecycle !== 'DELETING' && lifecycle !== 'TOMBSTONED') {
    return unsupported('lifecycle');
  }

  const capabilityRole: WorkspaceCapabilityRole =
    role === 'OWNER' ? 'owner' : 'member';

  // Личный workspace: заметки — да, всё остальное — нет (AD-10). Роль здесь не
  // расширяет набор: «владелец личной области» не получает права её удалить, и
  // жизненный цикл этого не меняет.
  if (kind === 'PERSONAL') {
    return {
      ...NO_ACTIONS,
      kind: 'personal',
      role: capabilityRole,
      canCreateNotes: lifecycle === 'READY',
      unsupportedField: null,
    };
  }

  // `SHARED` + `DELETING`: сага удаления уже принята, и мутировать нечего.
  if (lifecycle === 'DELETING') {
    return {
      ...NO_ACTIONS,
      kind: 'shared',
      role: capabilityRole,
      unsupportedField: null,
    };
  }

  // `SHARED` + `TOMBSTONED`: остаётся только восстановление в retention.
  if (lifecycle === 'TOMBSTONED') {
    return {
      ...NO_ACTIONS,
      kind: 'shared',
      role: capabilityRole,
      canRestore: capabilityRole === 'owner',
      unsupportedField: null,
    };
  }

  // `SHARED` + `READY`: то, что даёт роль. `MEMBER` создаёт и редактирует
  // заметки, `OWNER` дополнительно управляет областью и участниками (AD-11).
  const isOwner = capabilityRole === 'owner';

  return {
    kind: 'shared',
    role: capabilityRole,
    canCreateNotes: true,
    canRename: isOwner,
    canDelete: isOwner,
    // Восстановление в `READY` не предлагается: удаления ещё не было (E8-S2).
    canRestore: false,
    canManageMembers: isOwner,
    canInvite: isOwner,
    unsupportedField: null,
  };
}

/**
 * Область распознана и её можно показать строкой списка (AC7, AC8).
 *
 * Отдельный предикат, а не `capabilities.kind !== 'unsupported'` по месту:
 * разметка и модель списка спрашивают одно и то же имя, и «забыть проверить»
 * становится видно компилятору.
 */
export function isSupportedWorkspace(
  capabilities: WorkspaceCapabilities,
): capabilities is WorkspaceCapabilities & {
  readonly kind: 'personal' | 'shared';
  readonly role: 'owner' | 'member';
} {
  return capabilities.kind !== 'unsupported';
}
