/**
 * Адаптер `AppState` для движка контента (E2-S5, AC7; AD-50).
 *
 * Движок префетча не импортирует `react-native`: он принимает минимальный
 * интерфейс `AppStateLike` и поэтому проверяется тестом без устройства. Настоящее
 * `AppState` живёт здесь — в срезе, который поставляет движку зависимости.
 *
 * Отдельный адаптер рядом с адаптером проекции (`entities/workspace`) — не
 * дублирование ради дублирования: срезы одного слоя не импортируют друг друга
 * (AD-50), а тип адаптера у каждого движка свой, поэтому общий модуль был бы
 * кросс-импортом срезов. Тело адаптера при этом одинаковое и трёхстрочное.
 */

import { AppState } from 'react-native';

import type { AppStateLike } from '@/shared/lib/content';

/** Настоящий `AppState` процесса: `background`/`inactive` — пауза (AC7). */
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
