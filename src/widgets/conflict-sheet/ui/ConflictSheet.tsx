/**
 * Лист конфликта metadata (E6-S6, AC6; AD-8, AD-31, AD-50, AD-52).
 *
 * Единственное, что делает разметка: раскладывает готовый вид модели по
 * компонентам `shared/ui` и отдаёт два действия наверх. Ни одного решения здесь
 * нет — доступность резолюции, состав полей и тексты приходят из
 * `model/conflictSheet.ts`, а состояние — пропсами от страницы, которая получила
 * его из публичного API `entities/note`. Поэтому лист не импортирует ни движков,
 * ни слоя ниже (AD-50), не ходит в сеть и не заводит таймеров: закрытие листа —
 * это `onClose` страницы, а не запись в базу.
 *
 * Цвета, отступы и типографика — только через `shared/ui` (AD-52, AD-53): ни hex,
 * ни `StyleSheet`, ни прямых импортов кита.
 */

import { Box, Button, Text } from '@/shared/ui';

import {
  buildConflictSheetView,
  CONFLICT_SHEET_TEST_IDS,
  type ConflictSheetConflict,
} from '../model/conflictSheet';

/** Пропсы листа: конфликт и два действия. Ни базы, ни клиента (AD-50). */
export interface ConflictSheetProps {
  /** Снимок конфликта из `entities/note`; лист его только показывает. */
  readonly conflict: ConflictSheetConflict;
  /** «Повторить на текущей версии»: поставит новую команду в очередь. */
  readonly onResolve: () => void;
  /** «Закрыть»: скрывает лист и ничего не решает за пользователя. */
  readonly onClose: () => void;
}

/**
 * Показывает конфликт: версия на сервере, поля `path/base/local/remote` и действия.
 *
 * `local` и `remote` показываются рядом, но действия «взять remote» нет: AD-31
 * запрещает решать за пользователя, а last-write-wins — это ровно оно. Закрытие
 * листа (`conflict-close`) не меняет `PARKED`: команда остаётся паркованной до
 * явной резолюции.
 */
export function ConflictSheet({ conflict, onResolve, onClose }: ConflictSheetProps) {
  const view = buildConflictSheetView(conflict);

  return (
    <Box
      background="surface"
      border="subtle"
      radius="lg"
      padding="md"
      gap="sm"
      testID={CONFLICT_SHEET_TEST_IDS.sheet}
    >
      <Text variant="subtitle">{view.title}</Text>
      <Text variant="caption" tone="muted">
        {view.subtitle}
      </Text>
      <Text variant="caption" tone="muted" testID={CONFLICT_SHEET_TEST_IDS.currentVersion}>
        {view.versionLabel}
      </Text>

      {view.fields.map((field) => (
        <Box key={field.testID} gap="sm" testID={field.testID}>
          <Text variant="label">{field.path}</Text>
          <Text variant="caption" tone="muted">{`base: ${field.base}`}</Text>
          <Text variant="caption" tone="muted">{`local: ${field.local}`}</Text>
          <Text variant="caption" tone="muted">{`remote: ${field.remote}`}</Text>
        </Box>
      ))}

      {view.blockedReason === null ? null : (
        <Text variant="caption" tone="danger" testID={CONFLICT_SHEET_TEST_IDS.blockedReason}>
          {view.blockedReason}
        </Text>
      )}

      <Box className="flex-row" gap="sm" justify="end">
        <Button
          size="sm"
          testID={view.retry.testID}
          isDisabled={!view.retry.enabled}
          onPress={onResolve}
        >
          {view.retry.label}
        </Button>
        <Button size="sm" testID={view.close.testID} onPress={onClose}>
          {view.close.label}
        </Button>
      </Box>
    </Box>
  );
}
