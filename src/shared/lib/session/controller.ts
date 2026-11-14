/**
 * Движок сессии: bootstrap, single-flight refresh, epoch, logout + wipe
 * (AC2, AC3, AC5, AC6; AD-36, AD-37).
 *
 * Движок — модульный синглтон (как `openAppDatabase` в Epic 1): ни провайдера,
 * ни глобального стора (AD-41). Состояние читается снимком через
 * `useSyncExternalStore` в `entities/session`, а действия вызываются из
 * `features/auth`. Здесь сходятся три вещи, которые нельзя разделить:
 * - сеть (refresh, `/me`, logout) — через `api.ts` и `shared/api`;
 * - секреты (пара токенов) — только через `vault` (AC4);
 * - локальные данные (wipe, запись под epoch) — через `shared/lib/storage`.
 *
 * Single-flight refresh. Параллельные `401` не должны порождать N refresh:
 * сервер ротирует refresh-токен одноразово, и второй параллельный запрос с тем
 * же токеном отозвал бы семейство (AD-12). Поэтому все ожидающие получают один
 * промис (`refreshPromise`), а `requestId` переиспользуется внутри
 * 30-секундного окна (`REFRESH_RETRY_WINDOW_MS`), если refresh-токен не менялся.
 *
 * Epoch. Каждая операция, начинающаяся до logout, несёт поколение; logout
 * инкрементирует его ровно один раз и очищает данные. Ответ, пришедший после
 * logout, отбрасывается **до** применения: `applyInEpoch` не открывает
 * транзакцию со старым поколением, а транзакция, в которую поколение успело
 * измениться, откатывается.
 */

import { ApiError, type HttpTransport } from '../../api';
import { REFRESH_RETRY_WINDOW_MS } from '../../config';
import type { Db, SqlDriver, SqlValue } from '../storage';
import { createUlid } from '../core';
import { createSessionApi, type SessionApi, type SessionTokenPair, type SessionUser } from './api';
import {
  INITIAL_SESSION_SNAPSHOT,
  reduceSession,
  type SessionEvent,
  type SessionSnapshot,
} from './machine';
import { TOKEN_KEYS, type TokenVault } from './vault/types';
import { wipeSessionData } from './wipe';

/** Пара токенов в памяти. В `console`, SQL и URL она не попадает (AC4, AD-39). */
interface StoredTokens {
  readonly access: string | null;
  readonly refresh: string;
  readonly accessExpiresAt: string | null;
}

/** Последняя попытка refresh: её `requestId` переиспользуется в окне повтора. */
interface RefreshAttempt {
  readonly requestId: string;
  readonly refreshToken: string;
  readonly startedAt: number;
}

/** Почему сессия недоступна: для логов и тестов, не для UI-текста. */
export type SessionFailureReason = 'no-refresh-token' | 'rejected' | 'network';

/**
 * Сессия не может быть обновлена.
 *
 * Класс, а не литерал: `onUnauthorized` клиента пробрасывает ошибку вызывающему
 * запросу, и `instanceof` даёт проверку в рантайме. В сообщении нет ни токена,
 * ни тела ответа (AD-39).
 */
export class SessionUnavailableError extends Error {
  readonly reason: SessionFailureReason;
  readonly origin: unknown;

  constructor(reason: SessionFailureReason, origin?: unknown) {
    super(`Session is unavailable: ${reason}`);
    this.name = 'SessionUnavailableError';
    this.reason = reason;
    this.origin = origin;
  }
}

/**
 * Результат записи под поколением (AC5).
 *
 * Дискриминант нужен, чтобы вызывающий не путал «запись не применена, потому
 * что logout» с «задача вернула `null`». Тест на epoch проверяет именно
 * `applied: false` и отсутствие строк.
 */
export type EpochWriteResult<T> =
  | { readonly applied: true; readonly value: T }
  | { readonly applied: false };

/** Внутренний сигнал «поколение сменилось посреди транзакции»: откат. */
class StaleEpochError extends Error {
  constructor() {
    super('Session epoch changed before the write was applied');
    this.name = 'StaleEpochError';
  }
}

/**
 * Повтор, пока сессия не может открыть сокет.
 *
 * Пять секунд — не меньше: второго, более частого таймера нет (E3H-S1, AD-36).
 * Список этот интервал не держит: размонтирование экрана не должно останавливать
 * восстановление `userId`.
 */
const PRINCIPAL_RETRY_MS = 5000;

/** Планировщик повтора. В приложении — глобальные таймеры, в тестах — ручные. */
export interface SessionRetryTimers {
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(id: unknown): void;
}

/**
 * Минимальный `AppState`.
 *
 * Движок не импортирует `react-native`: адаптер живёт в `entities/session`,
 * тест подставляет объект с этими двумя членами (AD-50).
 */
export interface SessionAppState {
  readonly currentState: string | null;
  addEventListener(
    type: 'change',
    listener: (state: string) => void,
  ): { remove?: () => void } | undefined;
}

const defaultRetryTimers: SessionRetryTimers = {
  setInterval: (callback, ms) => setInterval(callback, ms),
  clearInterval: (id) => {
    clearInterval(id as ReturnType<typeof setInterval>);
  },
};

export interface SessionControllerOptions {
  readonly api: SessionApi;
  readonly vault: TokenVault;
  /** Открытие базы; в тестах — `openTestDatabase()`, в приложении — синглтон. */
  readonly openDatabase: () => Promise<Db>;
  readonly now?: () => number;
  /** Генератор `requestId`; в тестах — предсказуемый. */
  readonly createRequestId?: () => string;
  /** Окно повтора refresh; по умолчанию `REFRESH_RETRY_WINDOW_MS` (30 с). */
  readonly retryWindowMs?: number;
  /**
   * Закрытие всех сокетов в шаге `signOut`.
   *
   * Прямой импорт realtime из этого файла не нужен: синглтон передаёт
   * `closeAllRealtime` (AD-50). `wipe.ts` realtime не видит.
   */
  readonly closeSockets?: () => void;
  /** `active` запускает тот же повтор, не дожидаясь интервала. */
  readonly appState?: SessionAppState;
  /** Таймер повтора; по умолчанию — `setInterval` процесса. */
  readonly timers?: SessionRetryTimers;
}

export interface SessionController {
  /** Подписка для `useSyncExternalStore`. */
  subscribe(listener: () => void): () => void;
  /** Текущий снимок; стабилен между изменениями (важно для React). */
  getSnapshot(): SessionSnapshot;
  /**
   * Холодный старт: читает vault и всегда пытается refresh (AC2).
   * Идемпотентен: повторный вызов ждёт тот же промис.
   */
  bootstrap(): Promise<void>;
  /** Вход существующего пользователя (AC7). */
  signIn(input: { readonly email: string; readonly password: string }): Promise<void>;
  /** Регистрация (AC7). */
  register(input: { readonly email: string; readonly password: string }): Promise<void>;
  /** Явный logout: epoch, best-effort отзыв, удаление токенов, wipe (AC6). */
  signOut(): Promise<void>;
  /** Один заход в single-flight refresh; вызывается и клиентом на `401`. */
  refreshAccess(): Promise<void>;
  /**
   * Тот же повтор, пока сокет открыть нельзя: refresh в `DEGRADED`,
   * `/me` — если пара уже есть, а `userId` ещё нет. Интервала у вызывающего нет.
   */
  ensurePrincipal(): Promise<void>;
  /** Подписка на возврат на экран. Повторный вызов заменяет прошлую. */
  attachAppState(appState: SessionAppState): void;
  /** Access-токен для заголовка `Authorization`; не сохраняется наружу. */
  getAccessToken(): string | null;
  /** Текущее поколение: каждая исходящая операция запоминает его (AC5). */
  getEpoch(): number;
  /** Запись локальных данных, если поколение всё ещё актуально (AC5). */
  applyInEpoch<T>(
    epoch: number,
    task: (driver: SqlDriver) => Promise<T>,
  ): Promise<EpochWriteResult<T>>;
}

/** Сетевая (или прерванная) ошибка: refresh не дошёл до сервера → `DEGRADED`. */
function isOfflineFailure(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.kind === 'network' || error.kind === 'aborted')
  );
}

export function createSessionController(
  options: SessionControllerOptions,
): SessionController {
  const { api, vault, openDatabase } = options;
  const now = options.now ?? Date.now;
  const createRequestId = options.createRequestId ?? createUlid;
  const retryWindowMs = options.retryWindowMs ?? REFRESH_RETRY_WINDOW_MS;
  const timers = options.timers ?? defaultRetryTimers;

  let snapshot: SessionSnapshot = INITIAL_SESSION_SNAPSHOT;
  let tokens: StoredTokens | null = null;
  let bootstrapPromise: Promise<void> | null = null;
  let refreshPromise: Promise<void> | null = null;
  let lastAttempt: RefreshAttempt | null = null;
  /** Восстановление принципала после DEGRADED → AUTHENTICATED (AD-2, AD-36). */
  let principalRestore: Promise<void> | null = null;
  /** Один повтор на все входы: интервал, `active`, открытая заметка. */
  let recoveryInFlight: Promise<void> | null = null;
  let recoveryTimer: unknown = null;
  /** `signOut` выключает повтор до `signed-out`, чтобы тик не воскресил токены. */
  let acceptRecovery = true;
  let detachAppState: (() => void) | null = null;

  const listeners = new Set<() => void>();

  function clearRecoveryTimer(): void {
    if (recoveryTimer === null) return;
    timers.clearInterval(recoveryTimer);
    recoveryTimer = null;
  }

  /**
   * Повтор нужен, пока сокет открыть нельзя или refresh так и не прошёл.
   *
   * `DEGRADED` с уже известным `userId` тоже: иначе снятие интервала со списка
   * оставило бы сессию деградированной после возврата сети (E2-S3). `REJECTED`
   * не повторяется — семейство отозвано (AD-36).
   */
  function needsSessionRecovery(): boolean {
    if (!acceptRecovery) return false;
    if (snapshot.state === 'DEGRADED') return true;
    return snapshot.state === 'AUTHENTICATED' && snapshot.userId === null;
  }

  function syncRecoveryTimer(): void {
    if (!needsSessionRecovery()) {
      clearRecoveryTimer();
      return;
    }

    if (recoveryTimer !== null) return;

    recoveryTimer = timers.setInterval(() => {
      void ensurePrincipal();
    }, PRINCIPAL_RETRY_MS);
  }

  function notify(): void {
    syncRecoveryTimer();
    // Снимок подписчиков: обработчик может отписаться во время уведомления, и
    // изменение Set прямо в цикле сделало бы набор обхода непредсказуемым.
    for (const listener of Array.from(listeners)) {
      listener();
    }
  }

  function dispatch(event: SessionEvent): void {
    snapshot = reduceSession(snapshot, event);
    notify();
  }

  function setSnapshot(next: SessionSnapshot): void {
    snapshot = next;
    notify();
  }

  // ---------------------------------------------------------------- хранилище

  async function persistTokens(pair: SessionTokenPair): Promise<void> {
    tokens = {
      access: pair.accessToken,
      refresh: pair.refreshToken,
      accessExpiresAt: pair.accessTokenExpiresAt,
    };

    await Promise.all([
      vault.set(TOKEN_KEYS.access, pair.accessToken),
      vault.set(TOKEN_KEYS.refresh, pair.refreshToken),
      vault.set(TOKEN_KEYS.accessExpiresAt, pair.accessTokenExpiresAt),
    ]);
  }

  async function clearTokens(): Promise<void> {
    tokens = null;

    await Promise.all([
      vault.delete(TOKEN_KEYS.access),
      vault.delete(TOKEN_KEYS.refresh),
      vault.delete(TOKEN_KEYS.accessExpiresAt),
    ]);
  }

  // ------------------------------------------------------------------ refresh

  /**
   * `requestId` на попытку: новый — только если refresh-токен сменился или окно
   * истекло (AC3, AD-12). Повтор внутри окна с тем же токеном обязан прийти с
   * тем же `requestId`, иначе сервер увидит replay и отзовёт семейство.
   */
  function reserveRequestId(refreshToken: string): string {
    const timestamp = now();

    if (
      lastAttempt !== null &&
      lastAttempt.refreshToken === refreshToken &&
      timestamp - lastAttempt.startedAt < retryWindowMs
    ) {
      return lastAttempt.requestId;
    }

    const requestId = createRequestId();
    lastAttempt = { requestId, refreshToken, startedAt: timestamp };

    return requestId;
  }

  async function performRefresh(): Promise<void> {
    const epoch = snapshot.epoch;
    const refreshToken = tokens?.refresh ?? null;

    if (refreshToken === null || refreshToken.length === 0) {
      if (epoch !== snapshot.epoch) return;
      dispatch({ type: 'no-session' });
      throw new SessionUnavailableError('no-refresh-token');
    }

    const requestId = reserveRequestId(refreshToken);
    /** До dispatch: на холодном старте `establishSession` сам вызовет `/me`. */
    const wasDegraded = snapshot.state === 'DEGRADED';

    try {
      const pair = await api.refresh({ refreshToken, requestId });

      // Ответ пришёл после logout: токены не возвращаются в vault (AD-36).
      if (epoch !== snapshot.epoch) return;

      await persistTokens(pair);

      if (epoch !== snapshot.epoch) {
        // Стираем только свою пару. Безусловный clear задел бы вход, который
        // успел начаться, пока `vault.set` ещё висел.
        if (
          tokens?.access === pair.accessToken &&
          tokens.refresh === pair.refreshToken
        ) {
          await clearTokens();
        }

        return;
      }

      // Успешная ротация закрывает окно: следующий refresh получит новый id.
      lastAttempt = null;
      // `DEGRADED` → `AUTHENTICATED` на первом успешном refresh (AC1):
      // принципал пока прежний; если его нет (офлайн-холодный старт), `GET /me`
      // обязан его восстановить — иначе realtime-ключ `(userId, noteId)` (AD-2)
      // остаётся без userId и сокет не открывается после возврата сети.
      dispatch({ type: 'refreshed', userId: snapshot.userId, email: snapshot.email });

      if (wasDegraded && snapshot.userId === null) {
        // Вне single-flight: 401 на `/me` не должен ждать сам себя. Микрозадача,
        // а не таймер: тесты и Hermes одинаково её исполняют.
        const restoredEpoch = snapshot.epoch;
        void Promise.resolve().then(() => restorePrincipal(restoredEpoch));
      }
    } catch (error) {
      if (epoch !== snapshot.epoch) return;

      if (isOfflineFailure(error)) {
        // Сеть не ответила: токены и данные остаются, приложение работает
        // локально (AD-36). Повтор внутри окна переиспользует requestId.
        dispatch({ type: 'refresh-network-failed' });
        throw new SessionUnavailableError('network', error);
      }

      // Сервер отказал (`401`/`409`, в том числе `TOKEN_REUSE_DETECTED`):
      // повторять нельзя, семейство отозвано. Токены удаляются, данные нет.
      await clearTokens();
      dispatch({ type: 'refresh-rejected' });
      throw new SessionUnavailableError('rejected', error);
    }
  }

  /**
   * Ровно один refresh на всех ожидающих (AC3).
   *
   * Промис сбрасывается после завершения, поэтому следующий `401` уже после
   * ответа начинает новую попытку — и получит новый `requestId`, если окно
   * истекло или токен сменился.
   */
  function refreshAccess(): Promise<void> {
    if (refreshPromise === null) {
      refreshPromise = performRefresh().finally(() => {
        refreshPromise = null;
      });
    }

    return refreshPromise;
  }

  // --------------------------------------------------------------------- /me

  async function loadUser(epoch: number): Promise<void> {
    const user: SessionUser = await api.currentUser();

    if (epoch !== snapshot.epoch) {
      // Пользователь вышел, пока запрос `/me` летел: ответ устарел, состояние
      // не меняется (AC5).
      return;
    }

    dispatch({ type: 'refreshed', userId: user.id, email: user.email });
  }

  /**
   * Восстанавливает принципала, не вступая в single-flight refresh.
   *
   * Нужен после `DEGRADED → AUTHENTICATED`: refresh обновляет токены, но не
   * знает `userId`. Повторные вызовы схлопываются; смена epoch отменяет запись.
   * Отказ `/me` не переводит сессию в `REJECTED`: токены валидны, а принципал
   * восстановится следующим refresh/foreground.
   */
  function restorePrincipal(epoch: number): Promise<void> {
    if (principalRestore !== null) return principalRestore;
    if (snapshot.userId !== null || epoch !== snapshot.epoch) return Promise.resolve();

    principalRestore = loadUser(epoch)
      .catch(() => {
        // Сеть или отказ `/me`: `userId` остаётся null, сессия — `AUTHENTICATED`.
      })
      .finally(() => {
        principalRestore = null;
      });

    return principalRestore;
  }

  /**
   * Один повтор на интервал, возврат на экран и открытую заметку.
   *
   * `DEGRADED` идёт в refresh (он сам позовёт `/me`, если принципала нет).
   * Уже `AUTHENTICATED` без `userId` не ротирует пару каждые 5 с: дыра — в
   * одноразовом `/me`, и повторяется именно он.
   */
  function ensurePrincipal(): Promise<void> {
    if (!needsSessionRecovery()) return Promise.resolve();
    if (recoveryInFlight !== null) return recoveryInFlight;

    const epoch = snapshot.epoch;

    recoveryInFlight = runRecovery(epoch).finally(() => {
      recoveryInFlight = null;
    });

    return recoveryInFlight;
  }

  async function runRecovery(epoch: number): Promise<void> {
    if (epoch !== snapshot.epoch || !needsSessionRecovery()) return;

    if (snapshot.state === 'DEGRADED') {
      try {
        await refreshAccess();
      } catch {
        // Сеть всё ещё молчит или сервер отказал: состояние уже выставлено.
      }

      return;
    }

    if (snapshot.state === 'AUTHENTICATED' && snapshot.userId === null) {
      await restorePrincipal(epoch);
    }
  }

  function attachAppState(appState: SessionAppState): void {
    detachAppState?.();

    const subscription = appState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      void ensurePrincipal();
    });

    detachAppState = () => {
      subscription?.remove?.();
    };
  }

  async function establishSession(): Promise<void> {
    const epoch = snapshot.epoch;
    await refreshAccess();

    try {
      await loadUser(epoch);
    } catch (error) {
      if (epoch !== snapshot.epoch) return;

      if (isOfflineFailure(error)) {
        dispatch({ type: 'refresh-network-failed' });
        throw new SessionUnavailableError('network', error);
      }

      await clearTokens();
      dispatch({ type: 'refresh-rejected' });
      throw new SessionUnavailableError('rejected', error);
    }
  }

  // ---------------------------------------------------------------- bootstrap

  async function runBootstrap(): Promise<void> {
    const [access, refresh, accessExpiresAt] = await Promise.all([
      vault.get(TOKEN_KEYS.access),
      vault.get(TOKEN_KEYS.refresh),
      vault.get(TOKEN_KEYS.accessExpiresAt),
    ]);

    if (refresh === null || refresh.length === 0) {
      // Токенов нет — это `LOGGED_OUT`, а не «ошибка сети»: refresh не
      // выполняется, wipe не нужен (AC2).
      tokens = null;
      dispatch({ type: 'no-session' });
      return;
    }

    tokens = { access, refresh, accessExpiresAt };

    try {
      await establishSession();
    } catch {
      // Состояние (`DEGRADED`/`REJECTED`) уже выставлено обработчиками выше;
      // bootstrap не бросает: холодный старт не должен ронять layout.
    } finally {
      if (snapshot.restoring) {
        setSnapshot({ ...snapshot, restoring: false });
      }
    }
  }

  function bootstrap(): Promise<void> {
    if (bootstrapPromise === null) {
      bootstrapPromise = runBootstrap().catch(() => {
        // Vault может отказать (например, заблокированный keystore). Сессия
        // тогда не подтверждена, но приложение обязано открыться в
        // `LOGGED_OUT`, а не упасть на старте.
        tokens = null;
        setSnapshot({
          ...reduceSession(snapshot, { type: 'no-session' }),
          restoring: false,
        });
      });
    }

    return bootstrapPromise;
  }

  // -------------------------------------------------------------- вход/выход

  async function startSession(
    request: () => Promise<SessionTokenPair>,
  ): Promise<void> {
    const epoch = snapshot.epoch;
    const pair = await request();

    if (epoch !== snapshot.epoch) {
      // Явный logout случился, пока шёл вход: новую сессию не поднимаем.
      return;
    }

    await persistTokens(pair);

    try {
      await loadUser(epoch);
    } catch (error) {
      if (epoch !== snapshot.epoch) return;

      if (isOfflineFailure(error)) {
        // Пара токенов есть, принципал неизвестен: это рабочее состояние
        // `DEGRADED`, а не ошибка формы — приложение уже авторизовано.
        dispatch({ type: 'refresh-network-failed' });
        return;
      }

      await clearTokens();
      dispatch({ type: 'refresh-rejected' });
      throw error;
    }
  }

  async function signIn(input: {
    readonly email: string;
    readonly password: string;
  }): Promise<void> {
    await startSession(() => api.signIn(input));
  }

  async function register(input: {
    readonly email: string;
    readonly password: string;
  }): Promise<void> {
    await startSession(() => api.register(input));
  }

  async function signOut(): Promise<void> {
    // Поколение инкрементируется ровно один раз и до сети: всё начатое раньше
    // становится недействительным до применения (AC5, AD-36). Сокеты закрываются
    // в этом же шаге и строго до wipe, иначе кадр пишет в уже стёртую базу.
    acceptRecovery = false;
    clearRecoveryTimer();
    setSnapshot({ ...snapshot, epoch: snapshot.epoch + 1 });

    try {
      try {
        options.closeSockets?.();
      } catch {
        // Сбой закрытия не отменяет локальный выход.
      }

      try {
        // Best-effort: отказ сети, `401` или `5xx` не мешают локальному выходу.
        await api.signOut();
      } catch {
        // Отзыв семейства не удался — данные всё равно чистим: logout явный.
      }

      await clearTokens();
      lastAttempt = null;

      const db = await openDatabase();
      await wipeSessionData(db);
    } finally {
      dispatch({ type: 'signed-out' });
      acceptRecovery = true;
      syncRecoveryTimer();
    }
  }

  // ---------------------------------------------------------------- epoch/write

  async function applyInEpoch<T>(
    epoch: number,
    task: (driver: SqlDriver) => Promise<T>,
  ): Promise<EpochWriteResult<T>> {
    if (epoch !== snapshot.epoch) {
      return { applied: false };
    }

    const db = await openDatabase();

    if (epoch !== snapshot.epoch) {
      return { applied: false };
    }

    try {
      return await db.driver.withExclusiveTransaction(async (tx) => {
        if (epoch !== snapshot.epoch) {
          return { applied: false };
        }

        // Задача уже внутри эксклюзивной транзакции, поэтому вложенный
        // `withExclusiveTransaction` (его открывают репозитории вроде
        // `insertMany`) исполняется в этой же транзакции, а не начинает вторую.
        const scoped: SqlDriver = {
          exec: (sql) => tx.exec(sql),
          run: (sql, params) => tx.run(sql, params),
          getAll: <T>(sql: string, params?: readonly SqlValue[]) =>
            tx.getAll<T>(sql, params),
          withExclusiveTransaction: <T>(task2: (nested: SqlDriver) => Promise<T>) =>
            task2(scoped),
        };

        const value = await task(scoped);

        // Поколение могло смениться, пока задача ждала: строки внутри
        // транзакции уже написаны, поэтому её нужно откатить, а не коммитить.
        if (epoch !== snapshot.epoch) {
          throw new StaleEpochError();
        }

        return { applied: true, value };
      });
    } catch (error) {
      if (error instanceof StaleEpochError) {
        return { applied: false };
      }

      throw error;
    }
  }

  if (options.appState !== undefined) {
    attachAppState(options.appState);
  }

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    bootstrap,
    signIn,
    register,
    signOut,
    refreshAccess,
    ensurePrincipal,
    attachAppState,
    getAccessToken: () => tokens?.access ?? null,
    getEpoch: () => snapshot.epoch,
    applyInEpoch,
  };
}

/**
 * Создаёт движок, у которого `api` смотрит на этот же движок.
 *
 * Цикл неизбежен и узок: клиент спрашивает токен, поколение и single-flight
 * refresh у контроллера, а контроллер вызывает клиент. Замыкания передаются в
 * `api` до создания контроллера, но исполняются только после — на первом
 * HTTP-ответе. Поэтому `getEpoch: () => controller?.getEpoch() ?? 0` читает
 * поколение лениво: к моменту ответа контроллер уже создан, а до этого клиент
 * не делает ни одного запроса.
 */
export function createWiredSessionController(
  options: Omit<SessionControllerOptions, 'api'> & {
    readonly transport?: HttpTransport;
    readonly apiOrigin?: string;
  },
): SessionController {
  let controller: SessionController | null = null;

  const api = createSessionApi({
    transport: options.transport,
    apiOrigin: options.apiOrigin,
    getAccessToken: () => controller?.getAccessToken() ?? null,
    onUnauthorized: () =>
      controller === null
        ? Promise.reject(new SessionUnavailableError('no-refresh-token'))
        : controller.refreshAccess(),
    // Поколение доходит до HTTP-клиента (AD-36, AR6): ответ, пришедший после
    // logout, отбрасывается до разбора и применения, а не только в тестах.
    getEpoch: () => controller?.getEpoch() ?? 0,
  });

  controller = createSessionController({
    api,
    vault: options.vault,
    openDatabase: options.openDatabase,
    now: options.now,
    createRequestId: options.createRequestId,
    retryWindowMs: options.retryWindowMs,
    closeSockets: options.closeSockets,
    appState: options.appState,
    timers: options.timers,
  });

  return controller;
}
