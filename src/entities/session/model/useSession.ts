/**
 * `useSession` — единственная точка, где UI читает сессию (AD-41, AC8).
 *
 * Подписка идёт через `useSyncExternalStore` над движком, поэтому:
 * - нет провайдера и второго владельца состояния (slicing-report §3.1);
 * - gate в `app/_layout.tsx` читает снимок до первого кадра контента и не
 *   показывает экран входа «на мгновение»;
 * - компонент перерисовывается только при реальной смене снимка: контроллер
 *   отдаёт один и тот же объект, пока ничего не изменилось.
 *
 * `useSessionBootstrap` запускает холодный старт один раз на монтирование
 * layout-а. Сам `bootstrap()` идемпотентен, поэтому строгий режим React и
 * повторное монтирование не приводят ко второму refresh.
 *
 * Действия (вход, регистрация, выход) экспортируются отсюда же: `features/auth`
 * не импортирует движок напрямую, а композиция действий остаётся на слое выше
 * (AD-50).
 */

import { useEffect, useMemo, useSyncExternalStore } from 'react';

import { isSessionLocked, isSessionUsable, session } from '@/shared/lib/session';
import { deviceAppState } from './deviceAppState';
import type { SessionView } from './types';

/** Текущий снимок сессии с производными флагами для UI. */
export function useSession(): SessionView {
  const snapshot = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );

  return useMemo(
    () => ({
      ...snapshot,
      isAuthenticated: isSessionUsable(snapshot.state),
      needsSignIn: isSessionLocked(snapshot.state),
    }),
    [snapshot],
  );
}

/** Только состояние сессии — для компонентов, которым не нужны поля целиком. */
export function useSessionStatus(): SessionView['state'] {
  return useSession().state;
}

/** Запускает холодный старт (refresh на старте) один раз. */
export function useSessionBootstrap(): void {
  useEffect(() => {
    // Подписка живёт в контроллере: эффект только отдаёт порт `AppState`.
    session.attachAppState(deviceAppState);
    void session.bootstrap();
  }, []);
}

/**
 * Действия пользователя над сессией.
 *
 * Пароль передаётся аргументом и не сохраняется здесь: после вызова форма
 * стирает его из своего состояния (AC7).
 */
export const sessionActions = {
  signIn(input: { readonly email: string; readonly password: string }): Promise<void> {
    return session.signIn(input);
  },
  register(input: { readonly email: string; readonly password: string }): Promise<void> {
    return session.register(input);
  },
  signOut(): Promise<void> {
    return session.signOut();
  },
};
