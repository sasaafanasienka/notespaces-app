/**
 * React-обвязка оркестратора сессии (E6-S7; AD-30, AD-41, AD-50).
 *
 * Вся композиция портов живёт в `notesSyncPorts.ts` — без React и без
 * `react-native`, чтобы её можно было проверить без рендерера. Здесь только две
 * вещи:
 *
 * 1. `useNotesSync` монтирует синглтон на уровне приложения (`SyncSessionScope`):
 *    подписка на `AppState`, на локальные коммиты и store для экрана;
 * 2. `useNoteSyncStatus` отдаёт экрану общий снимок через `useSyncExternalStore`.
 *
 * Экран не создаёт второй оркестратор: он смотрит на тот, что смонтирован выше,
 * и просит прогон жестом `syncNow` (AD-30: один push и один pull).
 */

import { useEffect, useMemo, useSyncExternalStore } from 'react';

import type { SyncTriggerReason } from '@/shared/lib/sync';

import { deviceAppState } from './deviceAppState';
import {
  getActiveNotesSyncController,
  publishNotesSyncSnapshot,
  readNotesSyncSnapshot,
  setActiveNotesSyncController,
  subscribeNotesSync,
  type NotesSyncController,
  type NotesSyncHandle,
  type NotesSyncOptions,
  type NotesSyncSnapshot,
  createNotesSyncController,
} from './notesSyncPorts';

export {
  createNotesSyncController,
  getActiveNotesSyncController,
  readNotesSyncSnapshot,
  recordDurableStateVector,
  resetNotesSyncForTests,
  resolveTicketNeed,
  syncNow,
} from './notesSyncPorts';export type {
  NotesSyncAuth,
  NotesSyncController,
  NotesSyncHandle,
  NotesSyncOptions,
  NotesSyncSnapshot,
  RecordedDurableStateVector,
  TicketNeed,
} from './notesSyncPorts';

/**
 * Монтирует оркестратор на уровне приложения (AC3).
 *
 * Контроллер пересобирается при смене `userId`/состояния сессии: подписки
 * `AppState` и локальных коммитов после этого принадлежат новому движку, а
 * прошлый освобождается. Прогон, который был в полёте, доигрывается со старыми
 * портами и ничего не применяет после смены поколения (AC4).
 */
export function useNotesSync(options: NotesSyncOptions): NotesSyncHandle {
  const {
    userId,
    sessionState,
    auth,
    transport,
    apiOrigin,
    client,
    openDatabase,
    compact,
    ticketProvider,
  } = options;
  const appState = options.appState ?? deviceAppState;

  const controller = useMemo<NotesSyncController>(
    () =>
      createNotesSyncController({
        userId,
        sessionState,
        auth,
        transport,
        apiOrigin,
        client,
        openDatabase,
        appState,
        compact,
        ticketProvider,
      }),
    [
      userId,
      sessionState,
      auth,
      transport,
      apiOrigin,
      client,
      openDatabase,
      appState,
      compact,
      ticketProvider,
    ],
  );

  useEffect(() => {
    setActiveNotesSyncController(controller);

    const unsubscribe = controller.subscribe(() => {
      publishNotesSyncSnapshot();
    });

    controller.start();

    return () => {
      unsubscribe();
      controller.stop();

      if (getActiveNotesSyncController() === controller) {
        setActiveNotesSyncController(null);
      }

      controller.dispose();
    };
  }, [controller]);

  return useMemo(
    () => ({
      requestSync: (reason?: SyncTriggerReason) => controller.requestSync(reason),
      syncNow: () => controller.syncNow(),
      getSnapshot: () => controller.getSnapshot(),
    }),
    [controller],
  );
}

/**
 * Публичный снимок синхронизации для экрана (AC3).
 *
 * Хук читает общий store, а не собственный контроллер: экран не создаёт второй
 * оркестратор, а смотрит на тот, что смонтирован `SyncSessionScope`.
 */
export function useNoteSyncStatus(): NotesSyncSnapshot {
  return useSyncExternalStore(
    subscribeNotesSync,
    readNotesSyncSnapshot,
    readNotesSyncSnapshot,
  );
}
