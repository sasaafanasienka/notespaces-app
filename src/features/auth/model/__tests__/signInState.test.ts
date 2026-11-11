import { describe, expect, it } from 'vitest';

import { ApiError } from '@/shared/api';
import {
  AUTH_MESSAGES,
  EMPTY_SIGN_IN_STATE,
  describeAuthFailure,
  hasFieldErrors,
  reduceSignIn,
  validateCredentials,
  validationFieldPaths,
} from '../signInState';

/**
 * Чистое ядро формы входа (AC7, AC11).
 *
 * Проверяются решения, а не вёрстка: какие ошибки считаются ошибками полей,
 * какой текст увидит пользователь на `401`/`409`/`422`/сеть и что происходит с
 * паролем после отправки. Рендера нет — в стеке нет библиотеки для него.
 */

function problem(input: {
  code: 'UNAUTHORIZED' | 'CONFLICT' | 'VALIDATION_FAILED';
  status: number;
  raw?: Readonly<Record<string, unknown>>;
}): ApiError {
  return ApiError.problem({
    code: input.code,
    status: input.status,
    traceId: 'trace-1',
    raw: input.raw,
  });
}

describe('sign-in validation', () => {
  it('requires both fields', () => {
    const errors = validateCredentials({ email: '', password: '' });

    expect(errors.email).toBe(AUTH_MESSAGES.emailRequired);
    expect(errors.password).toBe(AUTH_MESSAGES.passwordRequired);
    expect(hasFieldErrors(errors)).toBe(true);
  });

  it('rejects an email without exactly one @', () => {
    expect(validateCredentials({ email: 'user.example.com', password: 'x' }).email).toBe(
      AUTH_MESSAGES.emailInvalid,
    );
    expect(validateCredentials({ email: 'a@b@c', password: 'x' }).email).toBe(
      AUTH_MESSAGES.emailInvalid,
    );
  });

  it('rejects whitespace inside the email', () => {
    expect(validateCredentials({ email: ' user@example.com ', password: 'x' }).email).toBeUndefined();
    expect(validateCredentials({ email: 'us er@example.com', password: 'x' }).email).toBe(
      AUTH_MESSAGES.emailInvalid,
    );
  });

  it('accepts a plain address and a non-empty password', () => {
    const errors = validateCredentials({ email: 'user@example.com', password: 'secret' });

    expect(errors).toEqual({});
    expect(hasFieldErrors(errors)).toBe(false);
  });
});

describe('sign-in failure mapping', () => {
  it('maps 401 to invalid credentials', () => {
    const failure = describeAuthFailure(
      problem({ code: 'UNAUTHORIZED', status: 401 }),
      'sign-in',
    );

    expect(failure.formError).toBe(AUTH_MESSAGES.invalidCredentials);
    expect(failure.fieldErrors).toEqual({});
  });

  it('maps 409 on registration to an existing account', () => {
    const failure = describeAuthFailure(problem({ code: 'CONFLICT', status: 409 }), 'register');

    expect(failure.formError).toBe(AUTH_MESSAGES.accountExists);
  });

  it('does not claim "account exists" for a 409 on sign-in', () => {
    const failure = describeAuthFailure(problem({ code: 'CONFLICT', status: 409 }), 'sign-in');

    expect(failure.formError).toBe(AUTH_MESSAGES.genericSignIn);
  });

  it('lists fields from a 422 validation problem', () => {
    const error = problem({
      code: 'VALIDATION_FAILED',
      status: 422,
      raw: {
        errors: [
          { path: 'email', code: 'INVALID_EMAIL', message: 'invalid email' },
          { path: '/password', code: 'TOO_SHORT', message: 'too short' },
        ],
      },
    });

    expect(validationFieldPaths(error)).toEqual(['email', 'password']);

    const failure = describeAuthFailure(error, 'register');

    expect(failure.fieldErrors.email).toBe(AUTH_MESSAGES.emailInvalid);
    expect(failure.fieldErrors.password).toBe(AUTH_MESSAGES.passwordRequired);
    expect(failure.formError).toBe(`${AUTH_MESSAGES.invalidFieldsPrefix} email, password`);
  });

  it('handles a 422 problem without a parsable field list', () => {
    const error = problem({ code: 'VALIDATION_FAILED', status: 422 });

    expect(validationFieldPaths(error)).toEqual([]);
    expect(describeAuthFailure(error, 'sign-in').fieldErrors).toEqual({});
  });

  it('maps network and aborted errors to a network message', () => {
    expect(describeAuthFailure(ApiError.network(), 'sign-in').formError).toBe(
      AUTH_MESSAGES.network,
    );
    expect(describeAuthFailure(ApiError.aborted(), 'register').formError).toBe(
      AUTH_MESSAGES.network,
    );
  });

  it('never leaks server detail for an unknown failure', () => {
    const failure = describeAuthFailure(new Error('INTERNAL_ERROR trace-42'), 'sign-in');

    expect(failure.formError).toBe(AUTH_MESSAGES.genericSignIn);
    expect(failure.formError).not.toContain('trace-42');
    expect(failure.formError).not.toContain('INTERNAL_ERROR');
  });

  it('uses the register-specific generic text', () => {
    expect(describeAuthFailure(problem({ code: 'UNAUTHORIZED', status: 500 }), 'register').formError).toBe(
      AUTH_MESSAGES.genericRegister,
    );
  });
});

describe('sign-in reducer', () => {
  it('keeps typing state and clears the field error', () => {
    const invalid = reduceSignIn(EMPTY_SIGN_IN_STATE, {
      type: 'invalid',
      fieldErrors: { email: 'Введите email.' },
    });
    const typed = reduceSignIn(invalid, { type: 'email-changed', value: 'u' });

    expect(typed.email).toBe('u');
    expect(typed.fieldErrors.email).toBeUndefined();
  });

  it('clears the password as soon as the request is sent (AC7)', () => {
    const filled = reduceSignIn(
      reduceSignIn(EMPTY_SIGN_IN_STATE, { type: 'email-changed', value: 'user@example.com' }),
      { type: 'password-changed', value: 'secret' },
    );

    const submitted = reduceSignIn(filled, { type: 'submitted', action: 'sign-in' });

    expect(submitted.password).toBe('');
    expect(submitted.submitting).toBe('sign-in');
    expect(submitted.formError).toBeNull();
  });

  it('blocks both actions while a request is in flight', () => {
    const submitted = reduceSignIn(EMPTY_SIGN_IN_STATE, { type: 'submitted', action: 'register' });

    expect(submitted.submitting).toBe('register');
  });

  it('shows a typed failure and re-enables the buttons', () => {
    const submitted = reduceSignIn(EMPTY_SIGN_IN_STATE, { type: 'submitted', action: 'sign-in' });
    const failed = reduceSignIn(submitted, {
      type: 'failed',
      action: 'sign-in',
      error: problem({ code: 'UNAUTHORIZED', status: 401 }),
    });

    expect(failed.submitting).toBeNull();
    expect(failed.formError).toBe(AUTH_MESSAGES.invalidCredentials);
  });

  it('drops the password on success too', () => {
    const filled = reduceSignIn(EMPTY_SIGN_IN_STATE, {
      type: 'password-changed',
      value: 'secret',
    });
    const succeeded = reduceSignIn(filled, { type: 'succeeded' });

    expect(succeeded.password).toBe('');
    expect(succeeded.submitting).toBeNull();
  });
});
