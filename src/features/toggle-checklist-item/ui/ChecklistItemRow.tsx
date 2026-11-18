/**
 * Ряд пункта чек-листа выбранной даты (E7-S7, AC3, AC5; AD-20, AD-49, AD-52).
 *
 * Ряд показывает текст пункта, его авторитетное значение и одно действие —
 * «Отметить»/«Снять отметку». Что именно произойдёт, решила чистая функция
 * (`toggleChecklistItemState`): overlay-путь ставит команду, режим документа
 * показывает отказ вместо тихой записи в Yjs.
 *
 * Отметка не оптимистична (AD-24): после постановки команды экран перечитывает
 * проекцию, и до `OCCURRENCE_UPSERT` значение остаётся прежним. Поэтому ряд не
 * переключает `checked` сам.
 *
 * `testID` приходят пропсами: словарь ведёт страница (AC5).
 */

import { useCallback, useState } from 'react';

import type { OccurrenceChecklistRow } from '@/entities/occurrence';
import { COPY } from '@/shared/config';
import { Box, Button, Text } from '@/shared/ui';

import {
  toggleChecklistItemAction,
  type ToggleChecklistItemPlan,
} from '../model/toggleChecklistItemState';

export type ChecklistItemRowProps = {
  /** Серверный `occurrence.id`: клиент его не собирает (AD-14). */
  readonly occurrenceId: string;
  /** Строка пункта: текст и авторитетное `checked` (AC4). */
  readonly row: OccurrenceChecklistRow;
  /** Готовое решение переключателя. */
  readonly plan: ToggleChecklistItemPlan;
  /** `id` всех пунктов документа: по ним движок проверяет карту (AC4). */
  readonly itemIds: readonly string[];
  /** `testID` ряда: разметку задаёт страница (AC5). */
  readonly itemTestID: string;
  /** Секция перечитывается после постановки команды. */
  readonly onChanged?: () => void;
};

export function ChecklistItemRow({
  occurrenceId,
  row,
  plan,
  itemIds,
  itemTestID,
  onChanged,
}: ChecklistItemRowProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const press = useCallback(() => {
    if (busy || !plan.canToggle) return;

    setBusy(true);
    setError(null);

    void toggleChecklistItemAction(occurrenceId, row.id, plan.nextChecked, itemIds).then(
      () => {
        setBusy(false);
        onChanged?.();
      },
      () => {
        setBusy(false);
        setError(COPY.checklist.toggleFailed);
      },
    );
  }, [busy, itemIds, occurrenceId, onChanged, plan.canToggle, plan.nextChecked, row.id]);

  return (
    <Box
      className="flex-row justify-between items-center"
      gap="sm"
      padding="sm"
      radius="md"
      border="subtle"
      background="surface"
      testID={itemTestID}
    >
      <Box gap="sm">
        <Text variant="body">{row.text}</Text>
        {error === null ? null : (
          <Text variant="caption" tone="danger">
            {error}
          </Text>
        )}
        {plan.canToggle || error !== null ? null : (
          <Text variant="caption" tone="muted">
            {plan.reason}
          </Text>
        )}
      </Box>
      <Button
        size="sm"
        onPress={press}
        isDisabled={busy || !plan.canToggle}
        accessibilityLabel={
          plan.canToggle ? plan.actionLabel : (plan.reason ?? COPY.checklist.checkUnavailable)
        }
      >
        {row.checked
          ? COPY.checklist.done
          : plan.canToggle
            ? plan.actionLabel
            : COPY.checklist.notDone}
      </Button>
    </Box>
  );
}
