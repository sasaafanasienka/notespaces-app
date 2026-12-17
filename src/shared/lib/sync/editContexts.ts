/**
 * Активные контексты редактирования для note-scoped sync-команд (E11-S5, AC3;
 * AD-56, AD-57).
 *
 * `PUT_SCHEDULE`/`DELETE_SCHEDULE` требуют подтверждённого `editSessionId` и
 * `fence`, но эти поля не входят в неизменяемое тело команды: они едут рядом в
 * `editContexts` запроса push. Реестр — единственный источник «какое право
 * сейчас активно для заметки» для push-движка; его пишет `noteSession` при
 * подтверждённом grant и очищает при завершении/потере права.
 */

import type { EditContext } from '../../api';

const active = new Map<string, EditContext>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of Array.from(listeners)) listener();
}

/** Регистрирует/обновляет подтверждённый контекст сессии для заметки. */
export function setActiveEditContext(context: EditContext): void {
  const current = active.get(context.noteId);

  if (
    current !== undefined &&
    current.editSessionId === context.editSessionId &&
    current.fence === context.fence
  ) {
    return;
  }

  active.set(context.noteId, {
    noteId: context.noteId,
    editSessionId: context.editSessionId,
    fence: context.fence,
  });
  notify();
}

/** Снимает контекст при release/потере/закрытии сессии. */
export function clearActiveEditContext(noteId: string): void {
  if (!active.delete(noteId)) return;
  notify();
}

/** Подтверждённый контекст заметки, если сессия сейчас в редакции. */
export function getActiveEditContext(noteId: string): EditContext | undefined {
  return active.get(noteId);
}

/** Подписка на изменения реестра (страница расписания и push-порт). */
export function subscribeActiveEditContexts(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

/** Полный сброс (logout/wipe/тесты). */
export function resetActiveEditContexts(): void {
  if (active.size === 0) return;
  active.clear();
  notify();
}
