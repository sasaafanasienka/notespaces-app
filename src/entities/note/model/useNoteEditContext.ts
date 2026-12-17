/**
 * Активный контекст редактирования заметки для экранов (E11-S5, AC2; AD-56).
 *
 * Странице расписания нужно знать, открыта ли заметка в активной сессии
 * редактирования с подтверждённым grant/fence. Владелец сессии — `noteSession`;
 * он регистрирует контекст в sync-реестре, а страница читает его через эту
 * тонкую подписку. `undefined` — активной редакции нет: расписание только
 * читается.
 */

import { useSyncExternalStore } from 'react';

import type { EditContext } from '@/shared/api';
import {
  getActiveEditContext,
  subscribeActiveEditContexts,
} from '@/shared/lib/sync';

export function useNoteEditContext(noteId: string): EditContext | undefined {
  return useSyncExternalStore(
    subscribeActiveEditContexts,
    () => getActiveEditContext(noteId),
    () => getActiveEditContext(noteId),
  );
}
