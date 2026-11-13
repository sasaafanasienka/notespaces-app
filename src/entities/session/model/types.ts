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

/**
 * Доступ к сессии для движков, которым нужен токен (E2-S3, AC6).
 *
 * Отдельный объект, а не хук: сетевой проход проекции — не рендер, ему нужны
 * функции, а не снимок. Форма структурная, поэтому `entities/workspace`
 * объявляет свою совместимую копию и не импортирует этот срез (AD-50).
 */
export interface SessionAuth {
  /** Access-токен для заголовка `Authorization`; наружу не сохраняется. */
  getAccessToken(): string | null;
  /** Single-flight обновление пары по `401` (AD-36). */
  refreshAccess(): Promise<void>;
  /** Поколение сессии: при смене ответы прошлой сессии не применяются. */
  getEpoch(): number;
  /** Повтор, пока `userId` пуст. Интервал принадлежит контроллеру сессии. */
  ensurePrincipal(): Promise<void>;
}
