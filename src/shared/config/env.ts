/**
 * Build-time конфигурация среды (AD-45).
 *
 * Значения — литералы, а не результат чтения переменных окружения в рантайме:
 * среда переключается сборкой (коммитом этого файла), а не флагом в приложении.
 * Поэтому release- и debug-бандл несут ровно одно значение `API_ORIGIN`, и
 * «переключить staging на production» из UI или из настройки невозможно.
 *
 * Источник значений — закреплённый релиз контракта 1.1.0 и
 * `notespaces-backend/contracts/environments.yaml` (окружение `staging`,
 * `status: ACTIVE`); пин и sha256 артефактов — в `contracts/README.md`.
 *
 * Секретов здесь нет и быть не может: бандл публичен. Токены живут только в
 * SecureStore (AD-36), пароли и staging-креды — только в `.env.local`.
 */

/** Версия контракта, на которую закреплён клиент (`info.version` релиза). */
export const CONTRACT_VERSION = '1.1.0' as const;

/**
 * База REST API вместе с `/v1` — ровно как `apiOrigin` в `environments.yaml`.
 *
 * Хвостового слэша нет намеренно: путь приклеивается как `${API_ORIGIN}/auth/login`,
 * и двойной слэш ломал бы подпись URL на некоторых прокси.
 */
export const API_ORIGIN = 'https://notespaces-backend-staging.afanasienka.workers.dev/v1' as const;

/**
 * Ожидаемый хост realtime закреплённой среды (AD-45, AC7).
 *
 * Это **не** источник URL сокета: URL приходит в `RealtimeTicket.websocketUrl`
 * и используется как есть. Значение нужно ровно для одной проверки — совпадает
 * ли хост из ответа с хостом среды, в которую собрано приложение. Поэтому
 * подставить его вместо ответа («на всякий случай соберём из конфига») нельзя:
 * такая подмена скрыла бы ошибку сервера и увела бы клиента на чужой хост.
 */
export const REALTIME_ORIGIN = 'wss://notespaces-backend-staging.afanasienka.workers.dev/v1/realtime' as const;

/** Issuer закреплённой среды (AD-45); используется как ожидаемое значение в диагностике. */
export const JWT_ISSUER = 'https://notespaces-backend-staging.afanasienka.workers.dev' as const;

/** Audience закреплённой среды (AD-45). */
export const JWT_AUDIENCE = 'notespaces-staging' as const;

/**
 * Лимиты bootstrap-контента, объявленные сервером для этой среды
 * (`contentBootstrapBurst` / `contentBootstrapRefillPerSecond`).
 *
 * Клиент не превышает их: prefetch держит собственный бюджет ≤ 10 запросов/с
 * при burst 30 (AD-54). Здесь они как факт среды, а не как политика клиента.
 */
export const CONTENT_BOOTSTRAP_BURST = 30 as const;

/** Refill серверного token bucket, запросов в секунду (AD-54). */
export const CONTENT_BOOTSTRAP_REFILL_PER_SECOND = 10 as const;
