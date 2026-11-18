/**
 * Поля конструктора повторения (E7-S5, AC1, AC5; AD-14, AD-52, AD-53).
 *
 * Форма — единственное место, где человек задаёт правило, и здесь нет ни одного
 * календаря: дата вводится текстом, дни недели — кнопками, частота и завершение —
 * переключателями. Так выполняется запрет на календарные библиотеки и datepicker
 * (AD-53, «новых зависимостей нет»): существующих примитивов `shared/ui` хватает,
 * и ни один стиль не выходит за токены.
 *
 * Что решает компонент, а что модель. Компонент только передаёт новую форму
 * наверх (`onChange`) и показывает подсказки по путям полей; проверка формы,
 * числа и тексты отказов — в `entities/schedule` и `../model/scheduleFormLabels`.
 * Поэтому валидацию можно проверить тестом без рендера, а здесь остаётся разметка.
 *
 * Почему дни недели скрыты вне `WEEKLY`. Контракт объявляет `weekdays` как
 * `false` для `DAILY`/`MONTHLY`: показать их значило бы предложить значение,
 * которое форма обязана отвергнуть. При переключении частоты список очищается,
 * а не «запоминается» — иначе сохранение унесло бы дни в запрещённом поле.
 */

import {
  RECURRENCE_END_MODES,
  type RecurrenceEndMode,
  type RecurrenceForm,
  type ScheduleFormIssue,
} from '@/entities/schedule';
import { COPY } from '@/shared/config';
import { RECURRENCE_WEEKDAYS, SCHEDULE_VALUE_LIMITS } from '@/shared/lib/sync';
import { Box, Button, Input, Text } from '@/shared/ui';

/** Частоты с подписями: порядок — порядок контракта. */
const FREQUENCY_OPTIONS: ReadonlyArray<{ readonly value: string; readonly label: string }> = [
  { value: 'DAILY', label: COPY.schedule.frequency.daily },
  { value: 'WEEKLY', label: COPY.schedule.frequency.weekly },
  { value: 'MONTHLY', label: COPY.schedule.frequency.monthly },
];

/** Подписи дней недели для кнопок (короткие, как в описании серии). */
const WEEKDAY_OPTIONS: Readonly<Record<string, string>> = COPY.schedule.weekday;

/** Режимы завершения с подписями. */
const END_OPTIONS: Readonly<Record<RecurrenceEndMode, string>> = {
  never: COPY.schedule.end.never,
  untilDate: COPY.schedule.end.untilDate,
  count: COPY.schedule.end.count,
};

/** `testID` полей контракта разметки (AC5). */
export const RECURRENCE_FIELD_TEST_IDS = {
  frequency: 'recurrence-frequency',
  interval: 'recurrence-interval',
  weekdays: 'recurrence-weekdays',
  end: 'recurrence-end',
  untilDate: 'recurrence-until-date',
  count: 'recurrence-count',
} as const;

export type RecurrenceFieldsProps = {
  /** Текущая форма повторения: источник значений полей. */
  readonly form: RecurrenceForm;
  /** Новая форма: компонент не хранит состояние сам (AD-41). */
  readonly onChange: (form: RecurrenceForm) => void;
  /** Отказы формы с путями полей; подсказки не дублируют проверку. */
  readonly issues: readonly ScheduleFormIssue[];
};

/** Переключатель частоты: одно нажатие — одно значение, без «своего» ввода. */
function FrequencyPicker({
  form,
  onChange,
}: Pick<RecurrenceFieldsProps, 'form' | 'onChange'>) {
  return (
    <Box gap="sm" testID={RECURRENCE_FIELD_TEST_IDS.frequency}>
      <Text variant="label" tone="muted">
        {COPY.schedule.path.frequency}
      </Text>
      <Box className="flex-row gap-2">
        {FREQUENCY_OPTIONS.map((option) => (
          <Button
            key={option.value}
            size="sm"
            onPress={() => {
              onChange({
                ...form,
                frequency: option.value,
                // Дни недели живут только у WEEKLY: при смене частоты они
                // очищаются, чтобы запрещённое поле не попало в команду.
                weekdays: option.value === 'WEEKLY' ? form.weekdays : [],
              });
            }}
            className={form.frequency === option.value ? '' : 'opacity-60'}
            testID={`${RECURRENCE_FIELD_TEST_IDS.frequency}-${option.value}`}
            accessibilityLabel={option.label}
          >
            {option.label}
          </Button>
        ))}
      </Box>
    </Box>
  );
}

/** Дни недели: порядок контракта, каждый день — один раз (`uniqueItems`). */
function WeekdayPicker({
  form,
  onChange,
}: Pick<RecurrenceFieldsProps, 'form' | 'onChange'>) {
  return (
    <Box gap="sm" testID={RECURRENCE_FIELD_TEST_IDS.weekdays}>
      <Text variant="label" tone="muted">
        {COPY.schedule.path.weekdays}
      </Text>
      <Box className="flex-row gap-2">
        {RECURRENCE_WEEKDAYS.map((day) => {
          const selected = form.weekdays.includes(day);

          return (
            <Button
              key={day}
              size="sm"
              onPress={() => {
                onChange({
                  ...form,
                  weekdays: selected
                    ? form.weekdays.filter((value) => value !== day)
                    : // Порядок — порядок контракта, а не порядок нажатий: одно и
                      // то же правило не должно давать разные значения.
                      RECURRENCE_WEEKDAYS.filter(
                        (value) => value === day || form.weekdays.includes(value),
                      ),
                });
              }}
              className={selected ? '' : 'opacity-60'}
              testID={`${RECURRENCE_FIELD_TEST_IDS.weekdays}-${day}`}
              accessibilityLabel={WEEKDAY_OPTIONS[day] ?? day}
            >
              {WEEKDAY_OPTIONS[day] ?? day}
            </Button>
          );
        })}
      </Box>
    </Box>
  );
}

/** Завершение серии: бессрочно | до даты | по числу — ровно один вариант. */
function EndPicker({
  form,
  onChange,
  invalidUntilDate,
  invalidCount,
}: Pick<RecurrenceFieldsProps, 'form' | 'onChange'> & {
  readonly invalidUntilDate: boolean;
  readonly invalidCount: boolean;
}) {
  return (
    <Box gap="sm" testID={RECURRENCE_FIELD_TEST_IDS.end}>
      <Text variant="label" tone="muted">
        {COPY.schedule.path.end}
      </Text>
      <Box className="flex-row gap-2">
        {RECURRENCE_END_MODES.map((mode) => (
          <Button
            key={mode}
            size="sm"
            onPress={() => {
              onChange({ ...form, endMode: mode });
            }}
            className={form.endMode === mode ? '' : 'opacity-60'}
            testID={`${RECURRENCE_FIELD_TEST_IDS.end}-${mode}`}
            accessibilityLabel={END_OPTIONS[mode]}
          >
            {END_OPTIONS[mode]}
          </Button>
        ))}
      </Box>
      {form.endMode === 'untilDate' ? (
        <Input
          value={form.untilDate}
          onChangeText={(untilDate) => {
            onChange({ ...form, untilDate });
          }}
          placeholder={COPY.schedule.placeholderDate}
          keyboardType="numbers-and-punctuation"
          autoCapitalize="none"
          autoCorrect={false}
          invalid={invalidUntilDate}
          testID={RECURRENCE_FIELD_TEST_IDS.untilDate}
          accessibilityLabel={COPY.schedule.untilDateA11y}
        />
      ) : null}
      {form.endMode === 'count' ? (
        <Input
          value={form.count}
          onChangeText={(count) => {
            onChange({ ...form, count });
          }}
          placeholder={`1…${SCHEDULE_VALUE_LIMITS.countMax}`}
          keyboardType="number-pad"
          invalid={invalidCount}
          testID={RECURRENCE_FIELD_TEST_IDS.count}
          accessibilityLabel={COPY.schedule.countA11y}
        />
      ) : null}
    </Box>
  );
}

/**
 * Все поля повторения: частота, интервал, дни недели и завершение.
 *
 * Отказы формы приходят сюда не текстом, а подсветкой (`invalid` у поля) и
 * список берётся по путям: строка ошибки одна и живёт на странице
 * (`schedule-error`), поэтому подсказка не дублируется и не расходится сама с
 * собой.
 */
export function RecurrenceFields({ form, onChange, issues }: RecurrenceFieldsProps) {
  const invalidInterval = issues.some((entry) => entry.path === 'recurrence.interval');
  const invalidWeekdays = issues.some((entry) => entry.path === 'recurrence.weekdays');
  const invalidUntilDate = issues.some((entry) => entry.path === 'recurrence.end.untilDate');
  const invalidCount = issues.some((entry) => entry.path === 'recurrence.end.count');

  return (
    <Box gap="md">
      <FrequencyPicker form={form} onChange={onChange} />
      <Box gap="sm">
        <Text variant="label" tone="muted">
          {COPY.schedule.intervalLabel(
            SCHEDULE_VALUE_LIMITS.intervalMin,
            SCHEDULE_VALUE_LIMITS.intervalMax,
          )}
        </Text>
        <Input
          value={form.interval}
          onChangeText={(interval) => {
            onChange({ ...form, interval });
          }}
          keyboardType="number-pad"
          invalid={invalidInterval}
          testID={RECURRENCE_FIELD_TEST_IDS.interval}
          accessibilityLabel={COPY.schedule.intervalA11y}
        />
      </Box>
      {form.frequency === 'WEEKLY' ? (
        <WeekdayPicker form={form} onChange={onChange} />
      ) : null}
      {invalidWeekdays && form.frequency !== 'WEEKLY' ? (
        <Text variant="caption" tone="danger">
          {COPY.schedule.weekdaysForbiddenInline}
        </Text>
      ) : null}
      <EndPicker
        form={form}
        onChange={onChange}
        invalidUntilDate={invalidUntilDate}
        invalidCount={invalidCount}
      />
    </Box>
  );
}
