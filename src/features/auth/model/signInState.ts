/**
 * Чистое ядро формы входа (AC7, AC11).
 *
 * Вся логика — валидация, состояния отправки, маппинг ошибок сервера в
 * человекочитаемый текст — живёт здесь и тестируется без рендера: в стеке нет
 * `@testing-library/react-native`, а проверять надо именно решения, а не вёрстку.
 *
 * Маппинг ошибок (AC7):
 * - `401` → «неверный email или пароль»;
 * - `409` при регистрации → «аккаунт уже существует»;
 * - `422` → перечень полей из тела `ValidationProblem`;
 * - сетевой отказ → «нет сети»;
 * - всё остальное → общий текст без деталей сервера (AD-38: неизвестное не
 *   превращается в догадку).
 *
 * Пароль не хранится в состоянии после отправки: событие `submitted` стирает
 * его, и повторная попытка требует ввода заново. Это осознанная цена
 * требования AC7 «стирается из состояния после отправки».
 */

import { ApiError } from '@/shared/api';

/** Какое действие отправляет форму. */
export type AuthAction = 'sign-in' | 'register';

/** Ошибки полей: ключи совпадают с именам полей формы. */
export interface AuthFieldErrors {
  readonly email?: string;
  readonly password?: string;
}

/** Состояние формы. */
export interface SignInState {
  readonly email: string;
  readonly password: string;
  /** Действие в полёте; `null` — кнопки доступны. */
  readonly submitting: AuthAction | null;
  /** Общая ошибка под формой. */
  readonly formError: string | null;
  /** Ошибки конкретных полей. */
  readonly fieldErrors: AuthFieldErrors;
}

/** События формы. */
export type SignInEvent =
  | { readonly type: 'email-changed'; readonly value: string }
  | { readonly type: 'password-changed'; readonly value: string }
  | { readonly type: 'invalid'; readonly fieldErrors: AuthFieldErrors }
  | { readonly type: 'submitted'; readonly action: AuthAction }
  | { readonly type: 'failed'; readonly action: AuthAction; readonly error: unknown }
  | { readonly type: 'reset' }
  | { readonly type: 'succeeded' };

export const EMPTY_SIGN_IN_STATE: SignInState = {
  email: '',
  password: '',
  submitting: null,
  formError: null,
  fieldErrors: {},
};

/** Тексты, которые не содержат ни деталей сервера, ни тела ошибки (AC7). */
export const AUTH_MESSAGES = {
  invalidCredentials: 'Неверный email или пароль.',
  accountExists: 'Аккаунт с таким email уже существует.',
  network: 'Нет сети. Проверьте подключение и повторите.',
  genericSignIn: 'Не удалось войти. Повторите позже.',
  genericRegister: 'Не удалось зарегистрироваться. Повторите позже.',
  emailRequired: 'Введите email.',
  emailInvalid: 'Email должен содержать ровно один символ @ и не содержать пробелов.',
  passwordRequired: 'Введите пароль.',
  invalidFieldsPrefix: 'Проверьте поля:',
} as const;

/**
 * Локальная валидация формы.
 *
 * Проверяется только то, что объявлено контрактом для `AsciiEmail` (ровно один
 * `@`, без пробелов и управляющих байтов) и непустой пароль. Длина и состав
 * пароля — правило сервера: придумывать здесь более строгую политику значило бы
 * отклонять пары, которые сервер принимает.
 */
export function validateCredentials(input: {
  readonly email: string;
  readonly password: string;
}): AuthFieldErrors {
  const errors: { email?: string; password?: string } = {};
  const email = input.email.trim();

  if (email.length === 0) {
    errors.email = AUTH_MESSAGES.emailRequired;
  } else if (email.split('@').length !== 2 || /\s/.test(email)) {
    errors.email = AUTH_MESSAGES.emailInvalid;
  }

  if (input.password.length === 0) {
    errors.password = AUTH_MESSAGES.passwordRequired;
  }

  return errors;
}

/** Есть ли ошибки полей. */
export function hasFieldErrors(errors: AuthFieldErrors): boolean {
  return errors.email !== undefined || errors.password !== undefined;
}

interface ValidationIssue {
  readonly path?: unknown;
}

/**
 * Пути полей из `ValidationProblem.errors` (`application/problem+json`, 422).
 *
 * Документ лежит в `raw` типизированной ошибки (AD-38: неизвестные поля не
 * теряются). Путь может быть `email` или `/email` — берётся последний сегмент.
 */
export function validationFieldPaths(error: ApiError): readonly string[] {
  const raw = error.raw;
  if (raw === undefined) return [];

  const issues = raw['errors'];
  if (!Array.isArray(issues)) return [];

  const paths: string[] = [];

  for (const issue of issues as readonly ValidationIssue[]) {
    const path = issue?.path;
    if (typeof path !== 'string' || path.length === 0) continue;

    const field = path.split('/').filter((part) => part.length > 0).pop() ?? path;
    if (!paths.includes(field)) paths.push(field);
  }

  return paths;
}

/**
 * Переводит ошибку операции в текст и ошибки полей.
 *
 * Возвращает готовый результат: форма не разбирает классы ошибок повторно и не
 * показывает `error.message` (там могут быть детали сервера и `traceId`).
 */
export function describeAuthFailure(
  error: unknown,
  action: AuthAction,
): { readonly formError: string; readonly fieldErrors: AuthFieldErrors } {
  if (error instanceof ApiError) {
    if (error.kind === 'network' || error.kind === 'aborted') {
      return { formError: AUTH_MESSAGES.network, fieldErrors: {} };
    }

    if (error.status === 401) {
      return { formError: AUTH_MESSAGES.invalidCredentials, fieldErrors: {} };
    }

    if (error.status === 409 && action === 'register') {
      return { formError: AUTH_MESSAGES.accountExists, fieldErrors: {} };
    }

    if (error.status === 422) {
      const paths = validationFieldPaths(error);
      const fieldErrors: { email?: string; password?: string } = {};

      for (const path of paths) {
        if (path === 'email') fieldErrors.email = AUTH_MESSAGES.emailInvalid;
        if (path === 'password') fieldErrors.password = AUTH_MESSAGES.passwordRequired;
      }

      const formError =
        paths.length === 0
          ? `${AUTH_MESSAGES.invalidFieldsPrefix} —`
          : `${AUTH_MESSAGES.invalidFieldsPrefix} ${paths.join(', ')}`;

      return { formError, fieldErrors };
    }
  }

  return {
    formError: action === 'register' ? AUTH_MESSAGES.genericRegister : AUTH_MESSAGES.genericSignIn,
    fieldErrors: {},
  };
}

/** Редьюсер формы: единственное место, где меняется состояние. */
export function reduceSignIn(state: SignInState, event: SignInEvent): SignInState {
  switch (event.type) {
    case 'email-changed':
      return {
        ...state,
        email: event.value,
        formError: null,
        fieldErrors: { ...state.fieldErrors, email: undefined },
      };
    case 'password-changed':
      return {
        ...state,
        password: event.value,
        formError: null,
        fieldErrors: { ...state.fieldErrors, password: undefined },
      };
    case 'invalid':
      return { ...state, submitting: null, formError: null, fieldErrors: event.fieldErrors };
    case 'submitted':
      // Пароль стирается из состояния сразу после отправки (AC7).
      return { ...state, password: '', submitting: event.action, formError: null, fieldErrors: {} };
    case 'failed': {
      const failure = describeAuthFailure(event.error, event.action);
      return {
        ...state,
        submitting: null,
        formError: failure.formError,
        fieldErrors: failure.fieldErrors,
      };
    }
    case 'reset':
      // Переключение «вход ↔ регистрация»: email остаётся, пароль и ошибки — нет.
      return { ...state, password: '', submitting: null, formError: null, fieldErrors: {} };
    case 'succeeded':
      return { ...state, password: '', submitting: null, formError: null, fieldErrors: {} };
  }
}
