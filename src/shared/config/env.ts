/**
 * Build-time конфигурация среды (AD-45).
 *
 * Значения — литералы, а не результат чтения переменных окружения в рантайме:
 * среда переключается сборкой (коммитом этого файла), а не флагом в приложении.
 * Поэтому release- и debug-бандл несут ровно одно значение origins, и
 * «переключить staging на production» из UI или из настройки невозможно.
 *
 * Источник значений — закреплённый релиз контракта 2.0.0 и
 * `notespaces-backend/contracts/environments.yaml` (окружение `staging`,
 * `status: ACTIVE`); пин и sha256 артефактов — в `contracts/README.md`.
 *
 * Контракт 2.0.0 (AD-59): note-scoped поверхность — `/v2`, а
 * note-unrelated API остаются под `/v1`. Поэтому у клиента два REST-origin:
 * `API_ORIGIN` (retained `/v1`) и `API_V2_ORIGIN` (note-scoped `/v2`); realtime
 * живёт под `/v2/realtime`.
 *
 * Секретов здесь нет и быть не может: бандл публичен. Токены живут только в
 * SecureStore (AD-36), пароли и staging-креды — только в `.env.local`.
 */

/** Версия контракта, на которую закреплён клиент (`info.version` релиза). */
export const CONTRACT_VERSION = '2.0.0' as const;

/**
 * Минимальная версия контракта, которую принимает эта сборка клиента
 * (`clientPin.minimumSupportedVersion` манифеста 2.0.0, AD-45/AD-59).
 *
 * Одно место для значения: потребители импортируют константу, а не повторяют
 * литерал `'2.0.0'`.
 */
export const MINIMUM_SUPPORTED_CONTRACT_VERSION = '2.0.0' as const;

/**
 * База retained `/v1` API вместе с `/v1` — ровно как `apiOrigin + /v1`.
 *
 * Здесь живут только note-unrelated операции: `auth`, `workspaces`, `members`,
 * `invitations`, `/me`. Retired note-scoped `/v1`-пути не используются (AD-59).
 *
 * Хвостового слэша нет намеренно: путь приклеивается как `${API_ORIGIN}/auth/login`,
 * и двойной слэш ломал бы подпись URL на некоторых прокси.
 */
export const API_ORIGIN = 'https://notespaces-backend-staging.afanasienka.workers.dev/v1' as const;

/**
 * База note-scoped REST API вместе с `/v2` — ровно как `apiV2Origin` манифеста
 * 2.0.0. Все операции над заметками, lease, контентом, расписанием, occurrence
 * и sync идут через этот origin (AD-59).
 */
export const API_V2_ORIGIN = 'https://notespaces-backend-staging.afanasienka.workers.dev/v2' as const;

/**
 * Ожидаемый хост realtime закреплённой среды (AD-45, AC7).
 *
 * Это **не** источник URL сокета: URL приходит в `RealtimeTicket.websocketUrl`
 * и используется как есть. Значение нужно ровно для одной проверки — совпадает
 * ли хост из ответа с хостом среды, в которую собрано приложение. Поэтому
 * подставить его вместо ответа («на всякий случай соберём из конфига») нельзя:
 * такая подмена скрыла бы ошибку сервера и увела бы клиента на чужой хост.
 *
 * Путь `/v2/realtime` — часть контракта 2.0.0 (AD-59); сервер обязан вернуть
 * `websocketUrl` под ним же.
 */
export const REALTIME_ORIGIN = 'wss://notespaces-backend-staging.afanasienka.workers.dev/v2/realtime' as const;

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
