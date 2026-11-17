/**
 * Публичный API среза `features/auth` (AD-50, AC11).
 *
 * Срез действий пользователя над сессией: форма входа/регистрации и явный
 * выход. Чистое ядро формы экспортируется вместе с компонентами — его
 * используют тесты и, при необходимости, другие экраны (например, повторный
 * вход из `REJECTED`).
 */

export {
  AUTH_MESSAGES,
  EMPTY_SIGN_IN_STATE,
  describeAuthFailure,
  hasFieldErrors,
  reduceSignIn,
  validateCredentials,
  validationFieldPaths,
  type AuthAction,
  type AuthFieldErrors,
  type SignInEvent,
  type SignInState,
} from './model/signInState';
export { SignInForm, type SignInFormProps } from './ui/SignInForm';
export { SignOutButton } from './ui/SignOutButton';
