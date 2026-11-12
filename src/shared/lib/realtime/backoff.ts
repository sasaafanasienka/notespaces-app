/**
 * Backoff переподключения: экспонента с full jitter (E3-S3, AC7).
 *
 * Формула — из `x-notespaces-protocol.reconnect` и AC7:
 *
 *     fullJitter(n) = random() * min(30000, 250 * 2^(n-1)),  n с 1
 *
 * Почему full jitter, а не «экспонента плюс случайный разброс»: при общем
 * обрыве (перезапуск актора, потеря сети в метро) все клиенты получают один и
 * тот же сигнал. Без разброса они придут одновременно и добьют сервер ровно
 * тогда, когда он поднимается. Full jitter размазывает попытки по всему окну
 * `[0, ceiling]`, поэтому худший случай — не «толпа в одну миллисекунду», а
 * равномерный поток.
 *
 * Почему `ceil` и потолок 30 с: 250 → 500 → 1000 → … → 32000, но контракт
 * ограничивает максимум 30 000. Потолок применяется к окну, а не к результату:
 * `min` стоит до умножения, иначе при `random() = 1` на 8-й попытке получилось
 * бы 32 000 — на 2 секунды больше объявленного.
 *
 * Функция чистая: `random` приходит параметром (по умолчанию `Math.random`),
 * реальных таймеров здесь нет. Тест прогоняет n = 1..20 при `random() = 0` и
 * `random() = 1` и проверяет обе границы каждого окна.
 */

import {
  REALTIME_BACKOFF_INITIAL_MS,
  REALTIME_BACKOFF_MAX_MS,
} from '../../config/realtime';

/** Верхняя граница окна задержки для попытки `attempt` (1-based), мс. */
export function backoffCeilingMs(
  attempt: number,
  initialDelayMs: number = REALTIME_BACKOFF_INITIAL_MS,
  maxDelayMs: number = REALTIME_BACKOFF_MAX_MS,
): number {
  const exponent = Math.max(0, normalizeAttempt(attempt) - 1);
  // `2 ** exponent` на больших n уходит в Infinity — `Math.min` возвращает
  // потолок, поэтому отдельной ветки для переполнения не нужно.
  return Math.min(maxDelayMs, initialDelayMs * 2 ** exponent);
}

/**
 * Задержка перед попыткой `attempt` (1-based) с full jitter.
 *
 * Возвращает целое число в `[0, ceiling]`; при `random() = 1` это ровно
 * `ceiling` (250/500/1000/…/30000), при `random() = 0` — 0. Ни одно значение не
 * превышает 30 000 мс.
 */
export function fullJitterDelayMs(
  attempt: number,
  random: () => number = Math.random,
  initialDelayMs: number = REALTIME_BACKOFF_INITIAL_MS,
  maxDelayMs: number = REALTIME_BACKOFF_MAX_MS,
): number {
  const ceiling = backoffCeilingMs(attempt, initialDelayMs, maxDelayMs);
  const sample = clampUnit(random());
  const delay = Math.floor(sample * ceiling);
  // `random()` — контракт `[0, 1)`; защита от чужой реализации, вернувшей 1 или
  // NaN: задержка не имеет права выйти за потолок и стать `NaN` (таймер с `NaN`
  // сработает как 0 и устроит шторм попыток).
  if (!Number.isFinite(delay) || delay < 0) return 0;
  return Math.min(delay, maxDelayMs);
}

/** Номер попытки: меньше 1 (и не число) считается первой. */
function normalizeAttempt(attempt: number): number {
  if (!Number.isFinite(attempt)) return 1;
  return Math.max(1, Math.floor(attempt));
}

/** `random()` в `[0, 1]`; значения вне диапазона зажимаются. */
function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}
