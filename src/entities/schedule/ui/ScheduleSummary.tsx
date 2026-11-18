/**
 * Подтверждённое расписание заметки (E7-S5, AC4; AD-14, AD-40, AD-50, AD-52).
 *
 * Компонент показывает ровно то, что пришло из проекции: дату начала, зону и
 * описание правила из полей. Ничего не вычисляет: описание собирает чистая
 * модель (`describeSchedule`), а не JSX, — поэтому его проверяет тест без
 * рендера, и оно не может разойтись с тем, что видит пользователь.
 *
 * Второго вида расписания здесь нет: «не подтверждено» и конфликт — состояния
 * экрана (`pages/note-schedule`), а не подпись подтверждённого значения.
 */

import type { Schedule } from '@/shared/api';
import { COPY } from '@/shared/config';
import { Box, Text } from '@/shared/ui';

import { describeRecurrence, formatCalendarDate } from '../model/scheduleSummary';

export type ScheduleSummaryProps = {
  /** Подтверждённое расписание из `schedules` — единственный источник полей. */
  readonly schedule: Schedule;
  /** `testID` контракта разметки: разметку ведёт страница. */
  readonly testID?: string;
};

/**
 * Строки подтверждённого расписания.
 *
 * `startDate` — календарный день серии, показывается как есть (AD-40):
 * пересчёт в таймзону устройства сдвинул бы дату при поездке. Зона показывается
 * рядом с датой, потому что она часть значения: «07.10.2026» без зоны не говорит,
 * в каком календаре эта дата.
 */
export function ScheduleSummary({ schedule, testID }: ScheduleSummaryProps) {
  return (
    <Box gap="sm" padding="sm" radius="md" border="subtle" background="surface" testID={testID}>
      <Text variant="label" tone="muted">
        {COPY.schedule.summaryTitle}
      </Text>
      <Text variant="body">
        {COPY.schedule.summaryFrom(formatCalendarDate(schedule.startDate))}
      </Text>
      <Text variant="caption" tone="muted">
        {schedule.timezone}
      </Text>
      <Text variant="body">{describeRecurrence(schedule.recurrence)}</Text>
    </Box>
  );
}
