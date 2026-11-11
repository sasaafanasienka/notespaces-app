import { useCallback, useReducer } from 'react';

import { sessionActions } from '@/entities/session';
import { Box, Button, Input, Text } from '@/shared/ui';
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
 * обращения к киту здесь нет. Оба действия доступны одновременно и блокируются
 * на время запроса, а не по очереди.
 */

const EMAIL_AUTOCOMPLETE = 'email';
const PASSWORD_AUTOCOMPLETE = 'current-password';

export function SignInForm() {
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

  const signIn = useCallback(() => submit('sign-in'), [submit]);
  const register = useCallback(() => submit('register'), [submit]);

  const busy = state.submitting !== null;

  return (
    <Box gap="md" testID="sign-in-form">
      <Box gap="sm">
        <Text variant="label" tone="muted">
          Email
        </Text>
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
          accessibilityLabel="Email"
        />
        {state.fieldErrors.email === undefined ? null : (
          <Text variant="caption" tone="danger" testID="sign-in-email-error">
            {state.fieldErrors.email}
          </Text>
        )}
      </Box>

      <Box gap="sm">
        <Text variant="label" tone="muted">
          Пароль
        </Text>
        <Input
          value={state.password}
          onChangeText={(value) => dispatch({ type: 'password-changed', value })}
          placeholder="Пароль"
          secureTextEntry
          autoCapitalize="none"
          autoComplete={PASSWORD_AUTOCOMPLETE}
          autoCorrect={false}
          editable={!busy}
          invalid={state.fieldErrors.password !== undefined}
          returnKeyType="go"
          onSubmitEditing={signIn}
          testID="sign-in-password"
          accessibilityLabel="Пароль"
        />
        {state.fieldErrors.password === undefined ? null : (
          <Text variant="caption" tone="danger" testID="sign-in-password-error">
            {state.fieldErrors.password}
          </Text>
        )}
      </Box>

      {state.formError === null ? null : (
        <Text tone="danger" testID="sign-in-error">
          {state.formError}
        </Text>
      )}

      <Button
        onPress={signIn}
        isDisabled={busy}
        testID="sign-in-submit"
        accessibilityLabel="Войти"
      >
        {state.submitting === 'sign-in' ? 'Входим…' : 'Войти'}
      </Button>

      <Button
        size="sm"
        onPress={register}
        isDisabled={busy}
        testID="sign-in-register"
        accessibilityLabel="Зарегистрироваться"
      >
        {state.submitting === 'register' ? 'Создаём аккаунт…' : 'Зарегистрироваться'}
      </Button>
    </Box>
  );
}
