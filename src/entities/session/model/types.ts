/**
 * Типы читающего слоя сессии (AD-41, AD-50).
 *
 * Срез не переписывает состояние движка, а добавляет два производных флага,
 * которыми пользуется UI: `isAuthenticated` (можно показывать стек) и
 * `needsSignIn` (нужен экран входа). Сами состояния приходят из
 * `shared/lib/session` — второй их копии здесь нет.
 */

import type { SessionSnapshot, SessionState } from '@/shared/lib/session';

/** Состояние сессии: ровно четыре значения AD-36. */
export type { SessionState };

/** Снимок сессии для React-потребителей. */
export interface SessionView extends SessionSnapshot {
  /** `AUTHENTICATED` или `DEGRADED`: приложение доступно. */
  readonly isAuthenticated: boolean;
  /** `LOGGED_OUT` или `REJECTED`: нужен экран входа. */
  readonly needsSignIn: boolean;
}
