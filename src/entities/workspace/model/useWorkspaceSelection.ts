/**
 * Подписка экрана на выбор активного workspace (E8-S6, AC1, AC4; AD-41, AD-50).
 *
 * Хук — тонкая обвязка `useSyncExternalStore` над хранилищем процесса: одна и та
 * же ссылка снимка на оба экрана, поэтому выбор, сделанный в списке областей,
 * виден на экране заметок без перемонтирования и без второго состояния.
 *
 * Рендерера в стеке нет, поэтому решения здесь нет вовсе: что считать активным,
 * решает `resolveActiveWorkspace`, а хук только читает выбор.
 */

import { useSyncExternalStore } from 'react';

import {
  getWorkspaceSelection,
  subscribeWorkspaceSelection,
  type WorkspaceSelection,
} from './activeWorkspaceSelection';

/** Текущий выбор активного workspace; `null` — пользователь ещё не выбирал. */
export function useWorkspaceSelection(): WorkspaceSelection | null {
  return useSyncExternalStore(
    subscribeWorkspaceSelection,
    getWorkspaceSelection,
    getWorkspaceSelection,
  );
}
