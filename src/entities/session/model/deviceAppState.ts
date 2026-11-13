/**
 * Адаптер `AppState` для движка сессии (E3H-S1, AD-50).
 *
 * Движок не импортирует `react-native`: он принимает минимальный интерфейс,
 * поэтому тест подставляет фейк. Срезы одного слоя не импортируют друг друга,
 * поэтому адаптер свой, как у заметки и проекции, а не общий модуль.
 */

import { AppState } from 'react-native';

import type { SessionAppState } from '@/shared/lib/session';

/** Настоящий `AppState` процесса: `active` — немедленный повтор сессии. */
export const deviceAppState: SessionAppState = {
  get currentState(): string | null {
    return AppState.currentState ?? null;
  },
  addEventListener(type, listener) {
    return AppState.addEventListener(type, (state) => {
      listener(state);
    });
  },
};
