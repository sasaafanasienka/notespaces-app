/**
 * Адаптер `AppState` (AC6, AD-50).
 *
 * Движок проекции не импортирует `react-native`: он принимает минимальный
 * интерфейс `AppStateLike`, поэтому тест подставляет фейковое `AppState` и
 * проверяет триггер «возврат из background» без устройства. Настоящее
 * `AppState` живёт здесь — в срезе, который поставляет движку зависимости.
 */

import { AppState } from 'react-native';

import type { AppStateLike } from '@/shared/lib/sync';

/** Настоящий `AppState` процесса: `active` — триггер обновления (AC6). */
export const deviceAppState: AppStateLike = {
  get currentState(): string | null {
    return AppState.currentState ?? null;
  },
  addEventListener(type, listener) {
    return AppState.addEventListener(type, (state) => {
      listener(state);
    });
  },
};
