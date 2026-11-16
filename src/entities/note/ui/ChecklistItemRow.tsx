/**
 * Строка пункта чек-листа (E9-S2, AC1, AC3, AC4, AC6; AD-50, AD-52, AD-53).
 *
 * Что здесь и чего здесь нет. Строка — это раскладка и `testID`; поле ввода и
 * кнопку удаления она получает готовыми (`text`, `actions`). Так композиция
 * остаётся на странице: `entities` не импортирует `features` (AD-50), а срез
 * действий не знает, где именно нарисована его кнопка. Ни текста, ни стилей
 * строки литералами: только обёртки `shared/ui` и семантические варианты `Box`
 * (`background`, `border`, `radius`, `gap`) — hex и собственные стили живут только
 * в `shared/ui` и токенах (AD-52, AD-53).
 *
 * Строка ничего не решает: пустой текст — такая же строка (поле ввода окажется
 * пустым), а не исчезнувший пункт; `checked` показывается, но не переключается
 * (авторитет режима — S3).
 */

import type { ReactNode } from 'react';

import { Box } from '@/shared/ui';

export type ChecklistItemRowProps = {
  /** `testID` строки: разметку задаёт словарь списка (AC6). */
  readonly testID: string;
  /** Поле ввода текста пункта (срез действий, композиция на странице). */
  readonly text: ReactNode;
  /** Действия строки: удаление (срез действий, композиция на странице). */
  readonly actions?: ReactNode;
};

export function ChecklistItemRow({ testID, text, actions }: ChecklistItemRowProps) {
  return (
    <Box
      className="flex-row justify-between items-center"
      gap="sm"
      padding="sm"
      radius="md"
      border="subtle"
      background="surface"
      testID={testID}
    >
      <Box fill gap="sm">
        {text}
      </Box>
      {actions}
    </Box>
  );
}
