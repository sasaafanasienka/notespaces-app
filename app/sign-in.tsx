import { SignInPage } from '@/pages/sign-in';

/**
 * Маршрут `/sign-in` (AC8).
 *
 * Сам маршрут ничего не решает: gate в `app/_layout.tsx` показывает его только
 * при `LOGGED_OUT`/`REJECTED`, а при валидной сессии уводит на главный экран.
 */
export default function SignInScreen() {
  return <SignInPage />;
}
