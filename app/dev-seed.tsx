import { Redirect } from 'expo-router';
import { useCallback, useState } from 'react';

import { count, openAppDatabase } from '@/shared/lib/storage';
import {
  SEED_SECONDARY_WORKSPACE_ID,
  SEED_WORKSPACE_ID,
  seedDevFixture,
} from '@/shared/lib/storage/seed';
import { Box, Button, Screen, Text } from '@/shared/ui';

/**
 * Dev-маршрут офлайн-сида (AC8).
 *
 * Заполняет базу детерминированной фикстурой Story 1.5: 1000 заметок в
 * workspace A и 10 в workspace B. Ни сети, ни разрешений: работают только
 * локальная база и `insertMany`. Повторный запуск не дублирует строки.
 *
 * С E2-S3 маршрут **не является источником истины для списка** (AC5): экран
 * показывает личный workspace пользователя, найденный на сервере, а сид пишет в
 * синтетический `seed-workspace-a`. Практическое следствие: засеянные строки в
 * реальном списке не видны, а их число живёт только на этом экране и в замерах
 * `measurements.md`.
 *
 * В production-сборке (`!__DEV__`) маршрут сразу уводит на главный экран и не
 * открывает базу: ни одной записи, даже если кто-то откроет `/dev-seed` по
 * deep link.
 */

type SeedState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'running' }
  | {
      readonly kind: 'done';
      readonly rows: number;
      readonly elapsedMs: number;
      readonly primary: number;
      readonly secondary: number;
    }
  | { readonly kind: 'error'; readonly message: string };

function describeState(state: SeedState): string {
  switch (state.kind) {
    case 'idle':
      return 'Сид ещё не запускался';
    case 'running':
      return 'Заполняю базу…';
    case 'done':
      return `Готово: ${state.rows} строк за ${state.elapsedMs} мс; в базе A: ${state.primary}, B: ${state.secondary}`;
    case 'error':
      return `Ошибка: ${state.message}`;
  }
}

function DevSeedContent() {
  const [state, setState] = useState<SeedState>({ kind: 'idle' });

  const runSeed = useCallback(async () => {
    setState({ kind: 'running' });
    // `Date.now()` здесь — замер длительности для текста результата, а не
    // генерация данных: сама фикстура детерминирована и от часов не зависит.
    const startedAt = Date.now();

    try {
      const db = await openAppDatabase();
      const result = await seedDevFixture(db.driver);
      const [primary, secondary] = await Promise.all([
        count(db.driver, SEED_WORKSPACE_ID),
        count(db.driver, SEED_SECONDARY_WORKSPACE_ID),
      ]);

      setState({
        kind: 'done',
        rows: result.rows,
        elapsedMs: Date.now() - startedAt,
        primary,
        secondary,
      });
    } catch (error) {
      setState({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }, []);

  return (
    <Screen>
      <Box padding="md" gap="md">
        <Text variant="title">Dev: сид заметок</Text>
        <Text tone="muted">
          Офлайн-фикстура: 1000 заметок в workspace A и 10 в workspace B. Повторный запуск не
          дублирует строки.
        </Text>
        {/* C E2-S3 список показывает личный workspace пользователя из сервера,
            а сид пишет в отдельный синтетический workspace. Это не регрессия, а
            осознанное ограничение: смешивать фикстуру с настоящими данными в
            staging нельзя (AD-24, AD-51). */}
        <Text variant="caption" tone="muted">
          Сид не участвует в реальном списке заметок: экран показывает личный workspace
          пользователя с сервера, а эта фикстура остаётся только для замеров и отладки.
        </Text>
        <Button onPress={runSeed} isDisabled={state.kind === 'running'}>
          Заполнить 1000 заметок
        </Button>
        <Text variant="caption" tone={state.kind === 'error' ? 'danger' : 'muted'}>
          {describeState(state)}
        </Text>
      </Box>
    </Screen>
  );
}

export default function DevSeedScreen() {
  if (!__DEV__) {
    return <Redirect href="/" />;
  }

  return <DevSeedContent />;
}
