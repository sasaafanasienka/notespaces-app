/**
 * Переключатель отметки пункта (E9-S3, AC3, AC4, AC5, AC6; AD-20, AD-41, AD-49,
 * AD-50, AD-52).
 *
 * Почему кнопка, а не чекбокс-состояние в строке. Рендерера в стеке нет: решение
 * «доступно ли», «что запишется» и «почему нельзя» принимают модель
 * (`canToggle`/`nextChecked`) и чистая функция режима (`checklistCheckAction`), а
 * компонент только показывает готовое и зовёт обработчик. Текст подписи берётся из
 * словаря среза, а не из литералов в разметке.
 *
 * Чего здесь нет:
 * - **записи в документ.** Компонент не знает ни документа, ни `setItemChecked`: в
 *   документном режиме страница зовёт порт сессии (AC3);
 * - **overlay.** В режиме `overlay` отметка принадлежит дню, и кнопка выключена с
 *   причиной: карту overlay и версию дня собирает движок E7-S4 на экране
 *   расписания, а не срез правки пунктов (AD-29, AD-49);
 * - **оптимистичного значения.** `checked` показывается тем, что пришло с
 *   авторитетом: после записи снимок перечитывается, и до этого кнопка не врёт.
 */

import { useCallback, useRef, useState } from 'react';

import type { NoteChecklistMutationResult } from '@/entities/note';
import { Box, Button, Text } from '@/shared/ui';

import {
  CHECKLIST_ACTION_TEXTS,
  checklistActionStatus,
  type ChecklistActionStatus,
} from '../model/checklistActionState';

export type ToggleItemButtonProps = {
  /** `testID` кнопки: словарь ведёт страница (AC6). */
  readonly testID: string;
  /** Авторитетное значение пункта: подпись зависит от него (AC3, AC4). */
  readonly checked: boolean;
  /** Можно ли переключать здесь: решение модели и режима (AC3, AC4). */
  readonly enabled: boolean;
  /** Почему нельзя; `null` — можно (AD-38: причина текстом, а не догадкой). */
  readonly reason: string | null;
  /** Записывает следующее значение через порт сессии (AC3). */
  readonly onToggle: () => Promise<NoteChecklistMutationResult>;
};

export function ToggleItemButton({
  testID,
  checked,
  enabled,
  reason,
  onToggle,
}: ToggleItemButtonProps) {
  const [status, setStatus] = useState<ChecklistActionStatus>('idle');
  const [code, setCode] = useState<string | null>(null);
  const inFlight = useRef(false);

  const label = checked
    ? CHECKLIST_ACTION_TEXTS.toggleOff
    : CHECKLIST_ACTION_TEXTS.toggleOn;

  const press = useCallback(() => {
    if (inFlight.current || !enabled) {
      return;
    }

    inFlight.current = true;
    setStatus('pending');
    setCode(null);

    void onToggle().then(
      (result) => {
        const next = checklistActionStatus(result);
        inFlight.current = false;
        setStatus(next.status);
        setCode(next.code);
      },
      () => {
        inFlight.current = false;
        setStatus('failed');
        setCode(null);
      },
    );
  }, [enabled, onToggle]);

  return (
    <Box gap="sm">
      <Button
        size="sm"
        onPress={press}
        isDisabled={!enabled || status === 'pending'}
        testID={testID}
        accessibilityLabel={enabled ? label : (reason ?? label)}
      >
        {checked ? CHECKLIST_ACTION_TEXTS.done : CHECKLIST_ACTION_TEXTS.notDone}
      </Button>
      {reason === null || enabled ? null : (
        <Text variant="caption" tone="muted">
          {reason}
        </Text>
      )}
      {status !== 'failed' ? null : (
        <Text variant="caption" tone="danger">
          {code ?? CHECKLIST_ACTION_TEXTS.failed}
        </Text>
      )}
    </Box>
  );
}
