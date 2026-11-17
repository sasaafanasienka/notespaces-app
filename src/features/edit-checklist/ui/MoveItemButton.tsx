/**
 * Кнопка перестановки пункта (E9-S3, AC1, AC5, AC6; AD-4, AD-41, AD-50, AD-52).
 *
 * Одно нажатие — одна перестановка: пока запрос в полёте, кнопка выключена, поэтому
 * повторное событие не двигает пункт дважды. Доступность приходит **решением
 * модели** (`canMoveUp`/`canMoveDown` строки: первый пункт не поднимается, последний
 * не опускается), а не выводится из позиции в разметке. `testID` — пропсом из
 * словаря страницы (AC6).
 *
 * Чего здесь нет: документа, `moveItem` и базы. Перестановка уходит в порт сессии
 * через `onMove` — ту же дверь записи, что и остальные правки (AD-5, AD-27), и
 * пересоздание пункта с тем же `id` делает контентный слой, а не этот компонент.
 *
 * Ни drag-and-drop, ни жестов: кнопка на существующем примитиве `shared/ui`
 * (AR10 — новых зависимостей нет).
 */

import { useCallback, useRef, useState } from 'react';

import type { NoteChecklistMutationResult } from '@/entities/note';
import { Box, Button, Text } from '@/shared/ui';

import {
  CHECKLIST_ACTION_TEXTS,
  checklistActionStatus,
  type ChecklistActionStatus,
} from '../model/checklistActionState';

/** Направление перестановки: выше или ниже по списку. */
export type ChecklistMoveDirection = 'up' | 'down';

export type MoveItemButtonProps = {
  /** `testID` кнопки: словарь ведёт страница (AC6). */
  readonly testID: string;
  /** Направление: подпись и `accessibilityLabel` зависят от него. */
  readonly direction: ChecklistMoveDirection;
  /** Решение модели: можно ли двигать этот пункт в эту сторону (AC5). */
  readonly enabled: boolean;
  /**
   * Почему кнопка недоступна (E10-S3, AC2): готовая строка словаря или `null`.
   *
   * Это объяснение недоступности, а не присутствие: текст говорит «перестановка
   * недоступна», а не «кто здесь». Литералов в разметке нет — строку выбирает
   * страница из `CHECKLIST_ACTION_TEXTS` (`checklistReorderReason`).
   */
  readonly reason?: string | null;
  /** Переставляет пункт через порт сессии (AC1). */
  readonly onMove: () => Promise<NoteChecklistMutationResult>;
};

export function MoveItemButton({
  testID,
  direction,
  enabled,
  reason = null,
  onMove,
}: MoveItemButtonProps) {
  const [status, setStatus] = useState<ChecklistActionStatus>('idle');
  const [code, setCode] = useState<string | null>(null);
  const inFlight = useRef(false);

  const label =
    direction === 'up' ? CHECKLIST_ACTION_TEXTS.moveUp : CHECKLIST_ACTION_TEXTS.moveDown;

  const press = useCallback(() => {
    if (inFlight.current || !enabled) {
      return;
    }

    inFlight.current = true;
    setStatus('pending');
    setCode(null);

    void onMove().then(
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
  }, [enabled, onMove]);

  return (
    <Box gap="sm">
      <Button
        size="sm"
        onPress={press}
        isDisabled={!enabled || status === 'pending'}
        testID={testID}
        accessibilityLabel={label}
      >
        {label}
      </Button>
      {enabled || reason === null ? null : (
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
