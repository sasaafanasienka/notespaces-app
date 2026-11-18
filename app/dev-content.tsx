import { Redirect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView } from 'react-native';

import {
  getContentBudgetState,
  getContentDiagnostics,
  readTailCounters,
  resetContentDiagnostics,
  resolveTailCountersView,
  type PrefetchDiagnosticsSnapshot,
  type TailCountersView,
} from '@/shared/lib/content';
import { openAppDatabase } from '@/shared/lib/storage';
import { COPY } from '@/shared/config';
import { Box, Button, Screen, Text } from '@/shared/ui';

/**
 * Dev-маршрут счётчиков prefetch, бюджета контента и хвоста открытой заметки
 * (E2-S5, AC8; E2-S6, AC9; E3H-S4, AC3).
 *
 * Зачем. Стори требуют, чтобы те же числа, что попали в `measurements.md`, были
 * видны на устройстве: сколько запросов ушло, сколько из них `304`, сколько
 * применено, сколько байт скачано, какой был максимум параллельности и где
 * очередь остановилась (S5), а с E2-S6 — занятые байты, число снапшотов, бюджет
 * устройства и результат последнего вытеснения (AC9). С E3H-S4 здесь же видны
 * два числа хвоста `yjs_updates` открытой заметки: сколько строк и сколько
 * байт `length(update)` — на release-сборке файл базы снаружи не прочитать.
 *
 * Это инструмент наблюдения, а не продуктовая поверхность: ни одного
 * продуктового элемента здесь нет, и в production-сборке маршрут сразу уводит на
 * главный экран (как `/dev-seed`).
 *
 * Почему опрос, а не подписка. Счётчики пишет движок из JS-цикла сетевых
 * ответов; `useSyncExternalStore` над ними означал бы ре-рендер на каждый
 * запрос, то есть диагностика начала бы влиять на измеряемое поведение. Раз в
 * секунду — достаточно, чтобы увидеть числа после прогрева списка.
 *
 * Что здесь не показывается: ни `noteId`, ни заголовков, ни байтов контента
 * (AD-39). Только агрегаты; числа хвоста считает SQL, BLOB'ы в JS не попадают.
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
 * настройки нельзя. Имя пакета на это не влияет (AD-45): второй application id
 * не заводится, и маршрут не включается сам по себе на staging-пакете.
 */
const DEV_CONTENT_ROUTE_ENABLED =
  __DEV__ || process.env.EXPO_PUBLIC_DEV_CONTENT_ROUTE === '1';

function formatSnapshot(snapshot: PrefetchDiagnosticsSnapshot): readonly string[] {
  return [
    COPY.dev.requests(snapshot.requests),
    `304: ${snapshot.notModified}`,
    COPY.dev.applied(snapshot.applied),
    COPY.dev.unavailable(snapshot.unavailable),
    COPY.dev.rejected(snapshot.rejected),
    COPY.dev.failed(snapshot.failed),
    COPY.dev.aborted(snapshot.aborted),
    COPY.dev.downloaded(snapshot.downloadedBytes),
    COPY.dev.window(snapshot.windowSize),
    COPY.dev.inFlight(snapshot.inFlight, snapshot.maxInFlight),
    COPY.dev.sessionBudget(snapshot.sessionBytes, snapshot.sessionBudgetBytes),
    COPY.dev.paused(snapshot.paused),
    COPY.dev.stopped(snapshot.stoppedReason),
    // Панель бюджета устройства (E2-S6, AC9): те же числа, что попадают в
    // `measurements.md`, только с устройства.
    COPY.dev.contentBytes(snapshot.contentBytes),
    COPY.dev.snapshots(snapshot.snapshotRows),
    COPY.dev.deviceBudget(snapshot.contentBudgetBytes),
    COPY.dev.lastEviction(snapshot.lastEvictedNotes),
    COPY.dev.exhausted(snapshot.budgetExhausted),
  ];
}

function TailCountersPanel() {
  const [tail, setTail] = useState<TailCountersView>({ kind: 'no-open-note' });

  useEffect(() => {
    let cancelled = false;

    const readTail = async (): Promise<void> => {
      // Открытую заметку знает движок бюджета: её ставит дверь контента на
      // монтирование. Другого источника id здесь нет — и подставлять «первую
      // попавшуюся» заметку запрещено (AC3).
      const openNoteId = getContentBudgetState().openNoteId;

      if (openNoteId === null) {
        if (!cancelled) {
          setTail({ kind: 'no-open-note' });
        }

        return;
      }

      try {
        const db = await openAppDatabase();
        const counters = await readTailCounters(db.driver, openNoteId);

        if (!cancelled) {
          setTail(resolveTailCountersView({ openNoteId, counters }));
        }
      } catch {
        // Причина отказа не печатается: в тексте ошибки может оказаться SQL, а
        // на экране живут только числа (AD-39). Байты апдейта не логируются.
        if (!cancelled) {
          setTail(resolveTailCountersView({ openNoteId, counters: null, failed: true }));
        }
      }
    };

    void readTail();
    const timer = setInterval(() => {
      void readTail();
    }, REFRESH_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  return (
    <Box gap="sm" testID="dev-content-tail">
      <Text variant="subtitle">{COPY.dev.tailTitle}</Text>
      {tail.kind === 'no-open-note' ? (
        <Text variant="caption" tone="muted" testID="dev-content-tail-empty">
          {COPY.dev.tailEmpty}
        </Text>
      ) : tail.kind === 'error' ? (
        <Text variant="caption" tone="danger" testID="dev-content-tail-error">
          {COPY.dev.tailError}
        </Text>
      ) : (
        <Box gap="sm">
          <Text testID="dev-content-tail-rows">{COPY.dev.tailRows(tail.rowsText)}</Text>
          <Text testID="dev-content-tail-bytes">{COPY.dev.tailBytes(tail.bytesText)}</Text>
        </Box>
      )}
    </Box>
  );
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
      <ScrollView className="flex-1">
        <Box padding="md" gap="sm">
          <Text variant="title">{COPY.dev.title}</Text>
          <Text variant="caption" tone="muted">
            {COPY.dev.caption}
          </Text>
          {/* Числа хвоста — первыми: это то, за чем открывают маршрут на release,
              и они не должны уезжать за нижний край экрана. */}
          <TailCountersPanel />
          {formatSnapshot(snapshot).map((line) => (
            <Text key={line}>{line}</Text>
          ))}
          <Button size="sm" onPress={reset} testID="dev-content-reset">
            {COPY.dev.reset}
          </Button>
        </Box>
      </ScrollView>
    </Screen>
  );
}

export default function DevContentScreen() {
  if (!DEV_CONTENT_ROUTE_ENABLED) {
    return <Redirect href="/" />;
  }

  return <DevContentContent />;
}
