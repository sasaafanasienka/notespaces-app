/**
 * Публичный API среза `shared/lib/session` (AD-50, E2-S2).
 *
 * Снаружи видны только движок и его типы: `pages` и `widgets` движок не
 * импортируют вовсе, читающий слой — `entities/session`, действия —
 * `features/auth`. `secureStoreVault` здесь экспортируется для сборки движка в
 * `app` (`entities/session` его не трогает), а сам нативный модуль хранилища
 * импортируется ровно одним модулем (AC4).
 *
 * Синглтон `session` создаётся здесь же: движок один на процесс (как
 * `openAppDatabase` в Epic 1), и второй экземпляр означал бы два поколения и
 * два single-flight — то есть ровно тот дефект, от которого защищает AD-36.
 */

import { closeAllRealtime } from '../realtime';
import { openAppDatabase } from '../storage';
import { createWiredSessionController, type SessionController } from './controller';
import { createSecureStoreVault } from './vault/secureStoreVault';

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
 * Единственный движок приложения.
 *
 * `openAppDatabase` передаётся функцией, а не открытым соединением: движок не
 * должен открывать базу при импорте модуля — иначе холодный старт платил бы за
 * миграции до первого экрана.
 */
export const session: SessionController = createWiredSessionController({
  vault: createSecureStoreVault(),
  openDatabase: openAppDatabase,
  // Сокеты гаснут в шаге `signOut`, до wipe. `wipe.ts` этот импорт не видит.
  closeSockets: closeAllRealtime,
});
