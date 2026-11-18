/**
 * Индикатор соединения открытой заметки (E3-S6, AC5; AD-33).
 *
 * Четыре состояния — ровно четыре ответа пользователю, и они обязаны быть
 * различимы не только цветом: подпись и `testID` приходят из чистого ядра
 * `noteViewState` (`NOTE_CONNECTION_LABELS`/`NOTE_CONNECTION_TEST_IDS`), поэтому
 * по `uiautomator dump` на устройстве видно состояние, а разметка не может
 * разъехаться с подписями.
 *
 * Цвет — только семантический токен (AD-53): `accent` у живого соединения,
 * `danger` у отсутствия связи, `muted` у промежуточного и read-only.
 */

import { COPY } from '@/shared/config';
import { Box, Text } from '@/shared/ui';

import type { RealtimeConnectionStatus } from '@/shared/lib/realtime';

/** Тон подписи по состоянию: смысл важнее оттенка (AD-53). */
const TONE = {
  connected: 'accent',
  reconnecting: 'muted',
  offline: 'danger',
  'read-only': 'muted',
} as const satisfies Readonly<
  Record<RealtimeConnectionStatus, 'accent' | 'muted' | 'danger'>
>;

export type NoteConnectionBadgeProps = {
  /** Состояние движка: `connected`/`reconnecting`/`offline`/`read-only`. */
  readonly status: RealtimeConnectionStatus;
  /** Подпись состояния из ядра экрана («Подключено», «Нет связи», …). */
  readonly label: string;
  /** `testID` состояния из ядра экрана (AC5). */
  readonly testID: string;
};

/**
 * Показывает состояние соединения (AC5).
 *
 * Компонент намеренно не решает, что значит состояние: `connected` выставляет
 * движок только после `open` и отправленного `sync-step-1` (AD-33), а экран
 * лишь отображает то, что видит подписчик статуса.
 */
export function NoteConnectionBadge({ status, label, testID }: NoteConnectionBadgeProps) {
  return (
    <Box testID={testID} accessibilityLabel={COPY.common.connection(label)}>
      <Text variant="caption" tone={TONE[status]}>
        {label}
      </Text>
    </Box>
  );
}
