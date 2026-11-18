import { useCallback, useReducer } from 'react';

import { sessionActions } from '@/entities/session';
import { COPY } from '@/shared/config';
import { Box, Button, Field, InlineLink, Input, Text } from '@/shared/ui';
import {
  EMPTY_SIGN_IN_STATE,
  hasFieldErrors,
  reduceSignIn,
  validateCredentials,
  type AuthAction,
} from '../model/signInState';

/**
 * Форма входа и регистрации (AC7).
 *
 * Компонент — тонкая привязка к чистому ядру `signInState.ts`: он не решает,
 * что показать при `401` или `409`, а только передаёт события в редьюсер.
 * Пароль живёт в состоянии формы до отправки и стирается в момент отправки
 * (AC7); наружу он уходит одним аргументом действия и нигде не сохраняется.
 *
 * Экран собран только из `shared/ui` (AD-52): ни `StyleSheet`, ни hex, ни
 * обращения к киту здесь нет.
 *
 * Почему одна кнопка и ссылка, а не две кнопки. Режим (`вход` / `регистрация`)
 * controlled снаружи (страница владеет заголовком), а не два равноправных
 * действия: главное действие одно, и оно выглядит кнопкой. Переключение
 * режима — текстовая ссылка под кнопкой («Нет аккаунта? Зарегистрироваться» /
 * «Уже есть аккаунт? Войти»), поэтому экран регистрации — тот же экран с
 * другой подписью, а не второй маршрут.
 */

const EMAIL_AUTOCOMPLETE = 'email';
const PASSWORD_AUTOCOMPLETE = 'current-password';

/** Тексты режима: одна кнопка, один вопрос и одна ссылка на состояние. */
const MODE_COPY = {
  'sign-in': {
    submit: COPY.auth.signIn,
    busy: COPY.auth.signingIn,
    question: COPY.auth.noAccount,
    switch: COPY.auth.register,
  },
  register: {
    submit: COPY.auth.register,
    busy: COPY.auth.registering,
    question: COPY.auth.alreadyHaveAccount,
    switch: COPY.auth.signIn,
  },
} as const;

export type SignInFormProps = {
  mode: AuthAction;
  onModeChange: (mode: AuthAction) => void;
};

export function SignInForm({ mode, onModeChange }: SignInFormProps) {
  const [state, dispatch] = useReducer(reduceSignIn, EMPTY_SIGN_IN_STATE);

  const submit = useCallback(
    (action: AuthAction) => {
      if (state.submitting !== null) return;

      const fieldErrors = validateCredentials({
        email: state.email,
        password: state.password,
      });

      if (hasFieldErrors(fieldErrors)) {
        dispatch({ type: 'invalid', fieldErrors });
        return;
      }

      // Учётные данные фиксируются до отправки: событие `submitted` стирает
      // пароль из состояния, но запрос уже несёт его в замыкании.
      const credentials = {
        email: state.email.trim(),
        password: state.password,
      };

      dispatch({ type: 'submitted', action });

      const request =
        action === 'sign-in'
          ? sessionActions.signIn(credentials)
          : sessionActions.register(credentials);

      void request.then(
        () => dispatch({ type: 'succeeded' }),
        (error: unknown) => dispatch({ type: 'failed', action, error }),
      );
    },
    [state.email, state.password, state.submitting],
  );

  const switchMode = useCallback(() => {
    onModeChange(mode === 'sign-in' ? 'register' : 'sign-in');
    dispatch({ type: 'reset' });
  }, [mode, onModeChange]);

  const primary = useCallback(() => submit(mode), [mode, submit]);

  const busy = state.submitting !== null;
  const copy = MODE_COPY[mode];

  return (
    <Box gap="md" testID="sign-in-form">
      <Field
        label={COPY.auth.email}
        error={state.fieldErrors.email}
        errorTestID="sign-in-email-error"
        testID="sign-in-email-field"
      >
        <Input
          value={state.email}
          onChangeText={(value) => dispatch({ type: 'email-changed', value })}
          placeholder="you@example.com"
          keyboardType="email-address"
          autoCapitalize="none"
          autoComplete={EMAIL_AUTOCOMPLETE}
          autoCorrect={false}
          editable={!busy}
          invalid={state.fieldErrors.email !== undefined}
          testID="sign-in-email"
          accessibilityLabel={COPY.auth.email}
        />
      </Field>

      <Field
        label={COPY.auth.password}
        error={state.fieldErrors.password}
        errorTestID="sign-in-password-error"
        testID="sign-in-password-field"
      >
        <Input
          value={state.password}
          onChangeText={(value) => dispatch({ type: 'password-changed', value })}
          placeholder={COPY.auth.passwordPlaceholder}
          secureTextEntry
          autoCapitalize="none"
          autoComplete={PASSWORD_AUTOCOMPLETE}
          autoCorrect={false}
          editable={!busy}
          invalid={state.fieldErrors.password !== undefined}
          returnKeyType="go"
          onSubmitEditing={primary}
          testID="sign-in-password"
          accessibilityLabel={COPY.auth.password}
        />
      </Field>

      <Box gap="md">
        {state.formError === null ? null : (
          <Text variant="hint" tone="danger" testID="sign-in-error">
            {state.formError}
          </Text>
        )}

        <Button
          onPress={primary}
          isDisabled={busy}
          testID="sign-in-submit"
          accessibilityLabel={copy.submit}
        >
          {state.submitting === mode ? copy.busy : copy.submit}
        </Button>

        <Box className="flex-row items-center justify-center gap-1">
          <Text variant="hint" tone="muted">
            {copy.question}
          </Text>
          <InlineLink
            onPress={switchMode}
            testID="sign-in-switch"
            accessibilityLabel={copy.switch}
          >
            {copy.switch}
          </InlineLink>
        </Box>
      </Box>
    </Box>
  );
}
