/**
 * `usePersonalWorkspace` — единственная точка, где экран узнаёт свой workspace
 * (E2-S3, AC5, AC6; AD-41, AD-50).
 *
 * Что делает хук:
 * - собирает зависимости движка проекции (HTTP-клиент с токеном и single-flight
 *   refresh, открытие базы, `AppState`) — сам движок о сессии не знает;
 * - запускает полное обновление при переходе сессии в `AUTHENTICATED` и при
 *   смене поколения (`epoch`), а также по переходу `AppState` в `active` (AC6);
 * - отдаёт статус и `revision` для списка.
 *
 * Чего хук не делает:
 * - не импортирует `entities/session`: состояние сессии, поколение и доступ к
 *   токену приходят аргументами от страницы (AD-50);
 * - не читает таблицу `notes`: список читает `entities/note`, а хук владеет
 *   только «какой workspace» и «когда перечитать» (AD-41);
 * - **не сбрасывает движок при выходе.** Сброс — свойство процесса, а не
 *   экрана: на `LOGGED_OUT`/`REJECTED` gate уже размонтировал список, и эффект
 *   хука просто не выполняется (именно так дефект приёмки эпика 2 — 404 по
 *   чужому workspace после смены аккаунта — и проходил). Сброс живёт в
 *   `app/_layout.tsx` (`ProjectionSessionScope`) и дублируется в самом движке
 *   проверкой поколения.
 *
 * **Почему триггеры зависят от примитивов, а не от объекта `input`.**
 * В сборке включён React Compiler (`app.json` → `experiments.reactCompiler`):
 * ключи `useMemo` он выводит из потока данных, а не из рукописного списка.
 * Зависимость эффекта от объекта, собранного в `useMemo`, означала бы, что вход
 * и смена поколения срабатывают лишь пока компилятор считает этот объект новым.
 * Массив зависимостей эффекта компилятор сохраняет как написан, поэтому
 * `enabled` и `sessionEpoch` перечислены в нём явно.
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

import { createApiClient, createFetchTransport } from '@/shared/api';
import { openAppDatabase } from '@/shared/lib/storage';

import {
  isProjectionEnabled,
  toPersonalWorkspaceView,
} from './personalWorkspaceState';
import { deviceAppState } from './deviceAppState';
import { getProjectionRefresher } from './projection';
import type {
  PersonalWorkspaceResult,
  UsePersonalWorkspaceOptions,
} from './types';

export function usePersonalWorkspace(
  options: UsePersonalWorkspaceOptions,
): PersonalWorkspaceResult {
  const { auth, sessionState, sessionEpoch } = options;
  const enabled = isProjectionEnabled(sessionState);

  // Транспорт создаётся один раз на монтирование: `fetch` берётся из runtime
  // при первом запросе, а не при импорте модуля (холодный старт).
  const transport = useMemo(
    () => options.transport ?? createFetchTransport(),
    [options.transport],
  );

  // Клиент — тот же `shared/api`, что и у сессии: заголовок `Authorization` и
  // один вход в single-flight refresh на `401` (AD-36). Второго HTTP-клиента в
  // приложении нет.
  const client = useMemo(
    () =>
      createApiClient({
        transport,
        apiOrigin: options.apiOrigin,
        getAccessToken: () => auth.getAccessToken(),
        onUnauthorized: () => auth.refreshAccess(),
      }),
    [transport, options.apiOrigin, auth],
  );

  // Движок один на процесс: single-flight и версия проекции — свойства
  // приложения, а не экрана (см. `model/projection.ts`).
  const refresher = useMemo(
    () =>
      getProjectionRefresher({
        client,
        openDatabase: options.openDatabase ?? openAppDatabase,
        appState: options.appState ?? deviceAppState,
      }),
    [client, options.openDatabase, options.appState],
  );

  const snapshot = useSyncExternalStore(
    refresher.subscribe,
    refresher.getSnapshot,
    refresher.getSnapshot,
  );

  // Входные данные прохода для триггера `AppState`: движок спрашивает их в
  // момент события, поэтому объект должен быть актуальным. Это не зависимость
  // эффекта входа — см. ниже.
  const input = useMemo(
    () => ({ enabled, getEpoch: () => auth.getEpoch() }),
    [enabled, auth],
  );

  // Вход и смена поколения сессии: полное обновление сразу после того, как
  // сессия стала `AUTHENTICATED` (AC6). Зависимости — примитивы (`enabled`,
  // `sessionEpoch`): их эффект не теряет даже под React Compiler, а повторный
  // вызов безопасен — движок single-flight. Сброс состояния проекции здесь не
  // делается: экран на выходе размонтирован, а смена поколения забывает
  // состояние внутри `refresh` (см. `shared/lib/sync/projection.ts`).
  useEffect(() => {
    void refresher.refresh({ enabled, getEpoch: () => auth.getEpoch() });
  }, [refresher, enabled, auth, sessionEpoch]);

  // Возврат из background: `active` запускает тот же проход с теми же входами
  // (AC6). Отписка — на размонтирование или смену входов.
  //
  // Повтор сессии (5000 мс, пока `DEGRADED` или `userId` пуст) здесь больше не
  // живёт: второй таймер сдвинулся бы чаще пяти секунд, а размонтирование
  // списка останавливало бы восстановление. Владелец — контроллер сессии.
  useEffect(() => refresher.start(() => input), [refresher, input]);

  const view = useMemo(
    () => toPersonalWorkspaceView(snapshot, { sessionState }),
    [snapshot, sessionState],
  );

  const refresh = useCallback(() => {
    void refresher.refresh(input);
  }, [refresher, input]);

  return { ...view, refresh };
}
