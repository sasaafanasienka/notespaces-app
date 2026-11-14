/**
 * Публичный API среза `shared/lib/session` (AD-50, E2-S2).
 *
 * Снаружи видны только движок и его типы: `pages` и `widgets` движок не
 * импортируют вовсе, читающий слой — `entities/session`, действия —
 * `features/auth`. `secureStoreVault` здесь экспортируется для сборки движка в
 * `app` (`entities/session` его не трогает), а сам нативный модуль хранилища
 * импортируется ровно одним модулем (AC4).
 *
 * Сборка вынесена в `createAppSession`: тесту композиции нужна та же функция,
 * которой пользуется приложение, а не копия её аргументов. Иначе проводка
 * `closeSockets: closeAllRealtime` доказывается тестом, который сам подставляет
 * `closeSockets` (долг E3-S4), и её удаление из этого файла остаётся незамеченным.
 *
 * Синглтон `session` создаётся здесь же: движок один на процесс (как
 * `openAppDatabase` в Epic 1), и второй экземпляр означал бы два поколения и
 * два single-flight — то есть ровно тот дефект, от которого защищает AD-36.
 */

import type { HttpTransport } from '../../api';
import { closeAllRealtime } from '../realtime';
import { openAppDatabase, type Db } from '../storage';
import {
  createWiredSessionController,
  type SessionAppState,
  type SessionController,
  type SessionRetryTimers,
} from './controller';
import { createSecureStoreVault } from './vault/secureStoreVault';
import type { TokenVault } from './vault/types';

export {
  createSessionController,
  createWiredSessionController,
  SessionUnavailableError,
  type EpochWriteResult,
  type SessionAppState,
  type SessionController,
  type SessionControllerOptions,
  type SessionFailureReason,
  type SessionRetryTimers,
} from './controller';
export {
  INITIAL_SESSION_SNAPSHOT,
  SESSION_STATES,
  isSessionLocked,
  isSessionUsable,
  reduceSession,
  transition,
  type SessionEvent,
  type SessionSnapshot,
  type SessionState,
} from './machine';
export { createSessionApi, type SessionApi, type SessionApiOptions, type SessionTokenPair, type SessionUser } from './api';
export { TOKEN_KEYS, type TokenKey, type TokenVault } from './vault/types';
export { createSecureStoreVault, type SecureStoreAdapter } from './vault/secureStoreVault';
export { SESSION_SCOPED_TABLES, wipeSessionData } from './wipe';

/**
 * Что среда может подменить в собранной сессии.
 *
 * Все поля необязательны: приложение не передаёт ничего, тест подставляет vault,
 * базу, транспорт и таймеры. `closeSockets` тоже переопределяем — но только для
 * сценария «сбой закрытия не отменяет выход»; поведение по умолчанию — настоящее
 * `closeAllRealtime`, и именно его проверяет тест композиции.
 */
export interface AppSessionOverrides {
  readonly vault?: TokenVault;
  readonly openDatabase?: () => Promise<Db>;
  readonly transport?: HttpTransport;
  readonly apiOrigin?: string;
  readonly now?: () => number;
  readonly createRequestId?: () => string;
  readonly retryWindowMs?: number;
  readonly closeSockets?: () => void;
  readonly appState?: SessionAppState;
  readonly timers?: SessionRetryTimers;
}

/**
 * Собирает движок сессии так, как это делает приложение.
 *
 * `openAppDatabase` передаётся функцией, а не открытым соединением: движок не
 * должен открывать базу при импорте модуля — иначе холодный старт платил бы за
 * миграции до первого экрана.
 */
export function createAppSession(overrides: AppSessionOverrides = {}): SessionController {
  return createWiredSessionController({
    vault: overrides.vault ?? createSecureStoreVault(),
    openDatabase: overrides.openDatabase ?? openAppDatabase,
    // Сокеты гаснут в шаге `signOut`, до wipe. `wipe.ts` этот импорт не видит.
    closeSockets: overrides.closeSockets ?? closeAllRealtime,
    transport: overrides.transport,
    apiOrigin: overrides.apiOrigin,
    now: overrides.now,
    createRequestId: overrides.createRequestId,
    retryWindowMs: overrides.retryWindowMs,
    appState: overrides.appState,
    timers: overrides.timers,
  });
}

/**
 * Единственный движок приложения.
 */
export const session: SessionController = createAppSession();
