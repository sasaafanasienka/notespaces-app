/**
 * Эндпоинты сессии через `shared/api` (E2-S2).
 *
 * Слой не знает про vault, epoch и состояние: он переводит операции сессии в
 * вызовы типизированного клиента E2-S1 и больше ничего. Такое разделение
 * позволяет тестировать движок с `FakeTransport`, не подменяя HTTP-клиент
 * целиком, и не создаёт вторую реализацию заголовков, повторов и разбора
 * `application/problem+json` (AD-38).
 *
 * Токен читается клиентом перед каждой попыткой через `getAccessToken`, поэтому
 * после refresh повторный запрос автоматически уходит с новым access-токеном.
 */

import {
  createApiClient,
  createFetchTransport,
  type ApiClient,
  type AuthTokenPair,
  type AuthUser,
  type HttpTransport,
  type PasswordAuthInput,
  type RefreshTokenInput,
} from '../../api';

/** Пара токенов, которую движок кладёт в SecureStore. */
export type SessionTokenPair = AuthTokenPair;

/** Принципал сессии (`GET /me`). */
export type SessionUser = AuthUser;

/**
 * Операции сессии.
 *
 * `signIn`/`register` — пользовательские действия (их вызывает `features/auth`
 * через `entities/session`); `refresh`/`currentUser` — внутренние шаги движка;
 * `signOut` — best-effort отзыв семейства.
 */
export interface SessionApi {
  signIn(input: PasswordAuthInput): Promise<SessionTokenPair>;
  register(input: PasswordAuthInput): Promise<SessionTokenPair>;
  refresh(input: RefreshTokenInput): Promise<SessionTokenPair>;
  signOut(): Promise<void>;
  currentUser(): Promise<SessionUser>;
}

export interface SessionApiOptions {
  /** Текущий access-токен; движок подставляет его из памяти, а не из vault. */
  readonly getAccessToken: () => string | null;
  /** Single-flight refresh движка: клиент вызывает его на `401` и ждёт. */
  readonly onUnauthorized: () => Promise<void>;
  /**
   * Поколение сессии (`SessionSnapshot.epoch`, AD-36).
   *
   * Необязательно на уровне типа и обязательно на композиционном корне: без
   * него клиент не может отбросить ответ, пришедший после logout, и проверка
   * поколения остаётся недостижимой в production. Передаётся замыканием, чтобы
   * значение читалось в момент ответа, а не при создании клиента.
   */
  readonly getEpoch?: () => number;
  /** Транспорт; в тестах — `FakeTransport`, в приложении — `fetch` (AC10). */
  readonly transport?: HttpTransport;
  /** База API; по умолчанию закреплённая на сборке (AD-45). */
  readonly apiOrigin?: string;
}

/**
 * Создаёт операции сессии поверх одного клиента.
 *
 * Отдельный клиент на сессию (а не глобальный) нужен потому, что `getAccessToken`
 * и `onUnauthorized` принадлежат конкретному движку: в тестах их несколько, и
 * общий клиент смешал бы их состояния.
 */
export function createSessionApi(options: SessionApiOptions): SessionApi {
  const client: ApiClient = createApiClient({
    transport: options.transport ?? createFetchTransport(),
    apiOrigin: options.apiOrigin,
    getAccessToken: options.getAccessToken,
    onUnauthorized: options.onUnauthorized,
    getEpoch: options.getEpoch,
  });

  return {
    signIn: (input) => client.login(input),
    register: (input) => client.register(input),
    refresh: (input) => client.refresh(input),
    signOut: () => client.logout(),
    currentUser: () => client.getCurrentUser(),
  };
}
