import type { WorkspaceMemberSummary } from '@/entities/workspace';
import { COPY } from '@/shared/config';

/**
 * Подпись участников строки списка областей.
 *
 * Порядок задан продуктом: владелец, затем текущий пользователь (если он не
 * владелец), затем остальные. Имена остальных не приходят — в контракте есть
 * только почта, поэтому показывается почта; одинаковый порядок «по алфавиту»
 * выбран, чтобы список не прыгал между чтениями.
 *
 * Показываются две первые подписи, остальные свёрнуты в «and N more»: строка
 * списка не должна превращаться в таблицу участников. Для личной области
 * участник один — «You».
 *
 * `null` означает «подписи нет»: список участников ещё не прочитан или чтение
 * не удалось, и сочинять состав нельзя.
 */
export function formatWorkspaceMembers(input: {
  readonly kind: 'personal' | 'shared';
  readonly members: readonly WorkspaceMemberSummary[];
  readonly currentUserId: string | null;
}): string | null {
  if (input.kind === 'personal') return COPY.workspaces.membersYou;

  const { members, currentUserId } = input;
  if (members.length === 0) return null;

  const owner = members.find((member) => member.role === 'OWNER') ?? null;
  const self = members.find((member) => member.userId === currentUserId) ?? null;
  const used = new Set<string>();
  const labels: string[] = [];

  if (owner !== null) {
    labels.push(owner.userId === currentUserId ? COPY.workspaces.membersYou : owner.email);
    used.add(owner.userId);
  }

  if (self !== null && !used.has(self.userId)) {
    labels.push(COPY.workspaces.membersYou);
    used.add(self.userId);
  }

  labels.push(
    ...members
      .filter((member) => !used.has(member.userId))
      .map((member) => member.email)
      .sort((left, right) => left.localeCompare(right)),
  );

  const shown = labels.slice(0, 2);
  const rest = labels.length - shown.length;

  if (shown.length === 0) return null;
  if (rest > 0) return `${shown.join(', ')} ${COPY.workspaces.membersAndMore(rest)}`;
  if (shown.length === 2) {
    return `${shown[0]} ${COPY.workspaces.membersAnd} ${shown[1]}`;
  }

  return shown[0] ?? null;
}
