/**
 * Инъектируемый адаптер `AppState` (E3-S3, AC8; AD-54).
 *
 * Движку realtime нельзя импортировать `react-native`: он живёт в
 * `shared/lib`, проверяется без устройства и переносится (AD-50). Поэтому
 * состояние приложения приходит через минимальный структурный интерфейс
 * (`currentState` + `addEventListener`), а настоящий `AppState` подставляет
 * срез `entities/note` — ровно так же, как это уже сделано для prefetch (E2-S5)
 * и проекции (E2-S3).
 *
 * Правило AC8: `background` и `inactive` закрывают сокет и **не** планируют
 * переподключение. `inactive` на iOS — переходное состояние (шторка звонка,
 * переключатель приложений), в котором сеть уже ограничена; держать сокет там
 * значит получить разрыв без нашего участия и лишний тикет. `active` —
 * единственный сигнал «можно снова».
 *
 * `null` (runtime ещё не отдал состояние) активным не считается паузой: иначе
 * движок не открыл бы сокет на старте, пока `AppState` не пришлёт первое
 * событие. Неизвестное состояние ведёт себя как активное — по той же причине.
 */

/** Подписка на смену состояния приложения. */
export type AppStateChangeListener = (state: string) => void;

/**
 * Минимальный адаптер `AppState` (AC8).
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

/** Состояния, в которых realtime-движок закрывает сокет (AC8). */
const SUSPENDED_STATES: readonly string[] = ['background', 'inactive'];

/** `true`, если в этом состоянии сокет должен быть закрыт без переподключения. */
export function isAppStateSuspended(state: string | null): boolean {
  return state !== null && SUSPENDED_STATES.includes(state);
}

/** `true`, если приложение вернулось на экран и сокет можно открывать заново. */
export function isAppStateActive(state: string | null): boolean {
  return state === 'active';
}
