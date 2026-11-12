import { Redirect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';

import {
  getContentDiagnostics,
  resetContentDiagnostics,
  type PrefetchDiagnosticsSnapshot,
} from '@/shared/lib/content';
import { Box, Button, Screen, Text } from '@/shared/ui';

/**
 * Dev-маршрут счётчиков prefetch (E2-S5, AC8).
 *
 * Зачем. AC8 требует, чтобы те же числа, что попали в `measurements.md`, были
 * видны на устройстве: сколько запросов ушло, сколько из них `304`, сколько
 * применено, сколько байт скачано, какой был максимум параллельности и где
 * очередь остановилась. Это инструмент наблюдения, а не продуктовая
 * поверхность: ни одного продуктового элемента здесь нет, и в production-сборке
 * маршрут сразу уводит на главный экран (как `/dev-seed`).
 *
 * Почему опрос, а не подписка. Счётчики пишет движок из JS-цикла сетевых
 * ответов; `useSyncExternalStore` над ними означал бы ре-рендер на каждый
 * запрос, то есть диагностика начала бы влиять на измеряемое поведение. Раз в
 * секунду — достаточно, чтобы увидеть числа после прогрева списка.
 *
 * Что здесь не показывается: ни `noteId`, ни заголовков, ни байтов контента
 * (AD-39). Только агрегаты.
 */

/** Период обновления счётчиков, мс: чаще — уже влияние на измеряемое. */
const REFRESH_INTERVAL_MS = 1000;

function formatSnapshot(snapshot: PrefetchDiagnosticsSnapshot): readonly string[] {
  return [
    `Запросов: ${snapshot.requests}`,
    `304: ${snapshot.notModified}`,
    `Применено (200): ${snapshot.applied}`,
    `Недоступно: ${snapshot.unavailable}`,
    `Отвергнуто: ${snapshot.rejected}`,
    `Отказов: ${snapshot.failed}`,
    `Прервано: ${snapshot.aborted}`,
    `Байт скачано: ${snapshot.downloadedBytes}`,
    `Окно: ${snapshot.windowSize}`,
    `В полёте: ${snapshot.inFlight} (максимум ${snapshot.maxInFlight})`,
    `Бюджет сессии: ${snapshot.sessionBytes} / ${snapshot.sessionBudgetBytes}`,
    `Пауза: ${snapshot.paused ? 'да' : 'нет'}`,
    `Остановка: ${snapshot.stoppedReason ?? '—'}`,
  ];
}

function DevContentContent() {
  const [snapshot, setSnapshot] = useState<PrefetchDiagnosticsSnapshot>(() =>
    getContentDiagnostics().getSnapshot(),
  );

  useEffect(() => {
    const timer = setInterval(() => {
      setSnapshot(getContentDiagnostics().getSnapshot());
    }, REFRESH_INTERVAL_MS);

    return () => clearInterval(timer);
  }, []);

  const reset = useCallback(() => {
    resetContentDiagnostics();
    setSnapshot(getContentDiagnostics().getSnapshot());
  }, []);

  return (
    <Screen>
      <Box padding="md" gap="sm">
        <Text variant="title">Dev: prefetch контента</Text>
        <Text variant="caption" tone="muted">
          Счётчики окна и очереди. Обновляются раз в секунду; ни контента, ни id заметок здесь нет.
        </Text>
        {formatSnapshot(snapshot).map((line) => (
          <Text key={line}>{line}</Text>
        ))}
        <Button size="sm" onPress={reset} testID="dev-content-reset">
          Сбросить счётчики
        </Button>
      </Box>
    </Screen>
  );
}

export default function DevContentScreen() {
  if (!__DEV__) {
    return <Redirect href="/" />;
  }

  return <DevContentContent />;
}
