import { Redirect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';

import {
  getContentDiagnostics,
  resetContentDiagnostics,
  type PrefetchDiagnosticsSnapshot,
} from '@/shared/lib/content';
import { Box, Button, Screen, Text } from '@/shared/ui';

/**
 * Dev-маршрут счётчиков prefetch и бюджета контента (E2-S5, AC8; E2-S6, AC9).
 *
 * Зачем. Стори требуют, чтобы те же числа, что попали в `measurements.md`, были
 * видны на устройстве: сколько запросов ушло, сколько из них `304`, сколько
 * применено, сколько байт скачано, какой был максимум параллельности и где
 * очередь остановилась (S5), а с E2-S6 — занятые байты, число снапшотов, бюджет
 * устройства и результат последнего вытеснения (AC9). Это инструмент наблюдения,
 * а не продуктовая поверхность: ни одного продуктового элемента здесь нет, и в
 * production-сборке маршрут сразу уводит на главный экран (как `/dev-seed`).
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

/**
 * Открыт ли маршрут диагностики (E2-S6, AC9).
 *
 * В debug-сборке — всегда. В release-сборке — только если она собрана с
 * `EXPO_PUBLIC_DEV_CONTENT_ROUTE=1`: это инструмент приёмки, а не продуктовая
 * поверхность, и обычная production-сборка обязана уводить `/dev-content` на
 * главный экран, как раньше. Значение встраивается на этапе сборки (Metro
 * подставляет `EXPO_PUBLIC_*` в бандл), поэтому включить маршрут из UI или
 * настройки нельзя.
 */
const DEV_CONTENT_ROUTE_ENABLED =
  __DEV__ || process.env.EXPO_PUBLIC_DEV_CONTENT_ROUTE === '1';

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
    // Панель бюджета устройства (E2-S6, AC9): те же числа, что попадают в
    // `measurements.md`, только с устройства.
    `Занято контентом: ${snapshot.contentBytes} байт`,
    `Снапшотов: ${snapshot.snapshotRows}`,
    `Бюджет устройства: ${snapshot.contentBudgetBytes} байт`,
    `Последнее вытеснение: ${
      snapshot.lastEvictedNotes === null
        ? 'не выполнялось'
        : `${snapshot.lastEvictedNotes} заметок`
    }`,
    `Бюджет исчерпан: ${snapshot.budgetExhausted ? 'да (prefetch стоит)' : 'нет'}`,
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
        <Text variant="title">Dev: prefetch и бюджет контента</Text>
        <Text variant="caption" tone="muted">
          Счётчики окна, очереди и бюджета устройства. Обновляются раз в секунду; ни контента, ни
          id заметок здесь нет.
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
  if (!DEV_CONTENT_ROUTE_ENABLED) {
    return <Redirect href="/" />;
  }

  return <DevContentContent />;
}
