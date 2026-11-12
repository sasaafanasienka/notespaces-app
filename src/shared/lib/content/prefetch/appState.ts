/**
 * Пауза prefetch по `AppState` — без React Native в движке (E2-S5, AC7; AD-54).
 *
 * Правило AD-54/AD-47: в background prefetch встаёт на паузу, а не продолжает
 * работать. Реализация — инъектируемый адаптер `AppStateLike` (`currentState` +
 * `addEventListener`) и одна чистая функция `isAppStatePaused`. Настоящее
 * `AppState` подставляет срез `entities/note`: движок контента не импортирует
 * `react-native`, иначе его нельзя было бы проверить без устройства и он перестал
 * бы быть переносимым (AD-50).
 *
 * Почему детектор сети не используется: его нет в закреплённом стеке, и добавлять
 * его нельзя. Сеть распознаётся по отказу запроса (retry E2-S1) и по состоянию
 * сессии: в `DEGRADED` prefetch не начинается вовсе, потому что токен не
 * обновлён (AC7).
 *
 * Почему `inactive` — тоже пауза. На iOS `inactive` — это переходное состояние
 * (шторка звонка, переключение приложения), в котором сеть и таймеры уже
 * ограничены. Держать запросы в нём — значит гарантированно получить прерванные
 * соединения и потраченные токены лимита.
 */

/** Подписка на смену состояния приложения. */
export type AppStateChangeListener = (state: string) => void;

/**
 * Минимальный адаптер `AppState` (AC7).
 *
 * Структурный тип, а не импорт `react-native`: адаптер устройства живёт в
 * `entities/note`, а тест подставляет объект с этими двумя членами.
 */
export interface AppStateLike {
  /** Текущее состояние приложения; `null` — runtime его ещё не знает. */
  readonly currentState: string | null;
  addEventListener(
    type: 'change',
    listener: AppStateChangeListener,
  ): { remove?: () => void } | undefined;
}

/** Состояния, в которых prefetch стоит на паузе (AC7). */
const PAUSED_STATES: readonly string[] = ['background', 'inactive'];

/**
 * `true`, если в этом состоянии prefetch работать не должен (AC7).
 *
 * Неизвестное состояние (в том числе `null` до первого события) паузой не
 * считается: иначе prefetch не запустился бы на старте, пока `AppState` ещё не
 * отдал `active`.
 */
export function isAppStatePaused(state: string | null): boolean {
  return state !== null && PAUSED_STATES.includes(state);
}
