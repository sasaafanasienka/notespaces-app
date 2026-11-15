/**
 * Экран расписания заметки (E7-S5, AC3–AC6; AD-14, AD-24, AD-40, AD-49, AD-50).
 *
 * Композиция четырёх срезов живёт здесь, потому что только странице разрешено
 * импортировать несколько срезов (AD-50):
 * - `entities/schedule` — снимок «подтверждённое + намерение», форма и её
 *   проверка, описание серии;
 * - `features/edit-schedule` — жест сохранения/удаления и поля повторения;
 * - `entities/note` — коды отказов последнего прогона (для `problem.code`);
 * - `shared/ui` — единственная дверь к разметке (AD-52).
 *
 * Что решает страница, а что — модель: «что показать, что доступно, какая строка
 * объясняет состояние» решает `scheduleScreenState` (чистая функция), «что уйдёт
 * в команду» — `entities/schedule`, саму команду ставит `features/edit-schedule`.
 * В JSX не остаётся ни одного решения о состоянии, поэтому проверять экран можно
 * тестом без рендера.
 *
 * Чего здесь нет: сети (экран рисуется из SQLite и открывается офлайн), записи в
 * `schedules`, расчёта дат повторения и «сегодня» (AD-14, AD-40; E7-S6).
 */

import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView } from 'react-native';

import { OccurrenceList, useNoteOccurrences } from '@/entities/occurrence';
import { sessionAuth } from '@/entities/session';
import {
  buildScheduleValue,
  emptyScheduleForm,
  ScheduleSummary,
  scheduleFormFromSchedule,
  useNoteSchedule,
  validateScheduleForm,
  type ScheduleForm,
} from '@/entities/schedule';
import { useNoteSyncStatus } from '@/entities/note';
import {
  describeScheduleFormIssues,
  EditScheduleButton,
  RecurrenceFields,
  ScheduleDeleteButton,
  ScheduleSaveButton,
} from '@/features/edit-schedule';
import { Box, Button, Input, Screen, Text } from '@/shared/ui';

import {
  CALENDAR_SCREEN_TEST_IDS,
  CALENDAR_SCREEN_TEXTS,
  SCHEDULE_SCREEN_TEST_IDS,
  scheduleScreenState,
  type ScheduleScreenView,
} from '../model/scheduleScreenState';

export type NoteSchedulePageProps = {
  /** Заметка из маршрута `note/[noteId]/schedule` — открытие по id, а не по позиции. */
  readonly noteId: string;
};

/** Поля даты и зоны: текст, без datepicker и без календаря (AD-53). */
function ScheduleTargetFields({
  form,
  onChange,
  invalid,
}: {
  readonly form: ScheduleForm;
  readonly onChange: (form: ScheduleForm) => void;
  readonly invalid: { readonly startDate: boolean; readonly timezone: boolean };
}) {
  return (
    <Box gap="sm">
      <Text variant="label" tone="muted">
        Дата начала (ГГГГ-ММ-ДД)
      </Text>
      <Input
        value={form.startDate}
        onChangeText={(startDate) => {
          onChange({ ...form, startDate });
        }}
        placeholder="2026-10-07"
        keyboardType="numbers-and-punctuation"
        autoCapitalize="none"
        autoCorrect={false}
        invalid={invalid.startDate}
        testID={SCHEDULE_SCREEN_TEST_IDS.startDate}
        accessibilityLabel="Дата начала расписания"
      />
      <Text variant="label" tone="muted">
        Часовой пояс (IANA)
      </Text>
      <Input
        value={form.timezone}
        onChangeText={(timezone) => {
          onChange({ ...form, timezone });
        }}
        placeholder="Europe/Warsaw"
        autoCapitalize="none"
        autoCorrect={false}
        invalid={invalid.timezone}
        testID={SCHEDULE_SCREEN_TEST_IDS.timezone}
        accessibilityLabel="Часовой пояс серии"
      />
      <Button
        size="sm"
        onPress={() => {
          onChange({ ...form, recurring: !form.recurring });
        }}
        className={form.recurring ? '' : 'opacity-60'}
        testID={SCHEDULE_SCREEN_TEST_IDS.recurringToggle}
        accessibilityLabel="Повторяющееся расписание"
      >
        {form.recurring ? 'Повторяется' : 'Одноразовое'}
      </Button>
    </Box>
  );
}

/** Что показывать в `schedule-error`: пусто, если показывать нечего. */
function ErrorLine({ text }: { readonly text: string | null }) {
  if (text === null) {
    return null;
  }

  return (
    <Text variant="caption" tone="danger" testID={SCHEDULE_SCREEN_TEST_IDS.error}>
      {text}
    </Text>
  );
}

/**
 * Экран расписания.
 *
 * Форма держится в React-состоянии (AD-41): это эфемерный ввод, а не проекция.
 * Подтверждённое значение приходит из снимка и никогда не перезаписывается
 * оптимистично (AD-24): после постановки команды экран перечитывает снимок и
 * показывает «не подтверждено», пока сервер не подтвердит.
 */
export function NoteSchedulePage({ noteId }: NoteSchedulePageProps) {
  const router = useRouter();
  const syncStatus = useNoteSyncStatus();
  const schedule = useNoteSchedule({ noteId, problemCodes: syncStatus.problemCodes });

  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<ScheduleForm>(emptyScheduleForm);
  const [actionError, setActionError] = useState<string | null>(null);

  const confirmed = schedule.snapshot.confirmed;

  /**
   * Календарь дат (E7-S6, AC3–AC6).
   *
   * Срез сам читает SQLite и считает «сегодня» в таймзоне серии; сети при
   * открытии нет, запрос — только по жесту «Обновить». `hasSchedule` берётся из
   * подтверждённого расписания: без него секция честно предлагает «Назначить».
   */
  const occurrences = useNoteOccurrences({
    noteId,
    auth: sessionAuth,
    timezone: confirmed === null ? null : confirmed.timezone,
    hasSchedule: confirmed !== null,
  });

  // Диапазон — эфемерный ввод (AD-41): строки `YYYY-MM-DD` как есть, без
  // datepicker и без вычисления месяца. Начальные значения — из сохранённых
  // дат, поэтому экран открывается на том, что уже пришло с сервера.
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  useEffect(() => {
    setFrom(occurrences.calendar.range.from);
    setTo(occurrences.calendar.range.to);
  }, [occurrences.calendar.range.from, occurrences.calendar.range.to]);

  // Форма начинается с подтверждённого значения: «изменить» — это правка того,
  // что уже есть, а не пустая форма. Пока пользователь редактирует, снимок её не
  // перетирает.
  useEffect(() => {
    if (editing) return;

    setForm(confirmed === null ? emptyScheduleForm() : scheduleFormFromSchedule(confirmed));
  }, [confirmed, editing]);

  const validation = useMemo(() => validateScheduleForm(form), [form]);
  const issues = validation.ok ? [] : validation.issues;

  // Значение для команды собирает сущность: новый ULID при создании,
  // подтверждённый id при замене; даты не вычисляются (AC3).
  const value = useMemo(
    () =>
      validation.ok
        ? buildScheduleValue({ value: validation.value, confirmed })
        : null,
    [validation, confirmed],
  );

  const view: ScheduleScreenView = scheduleScreenState({
    loading: schedule.loading,
    error: schedule.error,
    state: schedule.state,
    availability: schedule.availability,
    editing,
    formValid: validation.ok,
    // Подсказку формы собирает срез действия: код и путь поля → текст (AD-38).
    formError: describeScheduleFormIssues(issues),
    actionError,
    mode: 'calendar',
    calendar: {
      state: occurrences.calendar,
      loading: occurrences.loading,
      error: occurrences.error,
    },
  });

  const startEditing = useCallback(() => {
    setActionError(null);
    setEditing(true);
  }, []);

  const stopEditing = useCallback(() => {
    setActionError(null);
    setEditing(false);
  }, []);

  /**
   * Правка поля снимает прошлый отказ действия.
   *
   * Иначе экран показывал бы ошибку предыдущего сохранения над уже изменённой
   * формой, а поля оставались бы заблокированными — то есть у пользователя не
   * было бы пути исправить значение и повторить жест.
   */
  const updateForm = useCallback((next: ScheduleForm) => {
    setActionError(null);
    setForm(next);
  }, []);

  const refresh = schedule.refresh;

  // Обработчики обязаны быть стабильными: срез действия держит их в зависимостях
  // контроллера, и новая ссылка на каждый рендер пересоздавала бы контроллер
  // посреди уже начатого сохранения. Поэтому зависимость — `refresh`
  // (`useCallback` в хуке), а не объект снимка.
  const onChanged = useCallback(() => {
    setActionError(null);
    setEditing(false);
    refresh();
  }, [refresh]);

  const onFailed = useCallback((text: string) => {
    setActionError(text);
  }, []);

  const invalid = {
    startDate: issues.some((entry) => entry.path === 'startDate'),
    timezone: issues.some((entry) => entry.path === 'timezone'),
  };

  // Жест «Обновить»: диапазон из полей → чтение SQLite → одно окно (AC2, AC3).
  // `setRange` стабилен (`useCallback` в хуке), поэтому ссылка не пересоздаётся
  // на каждый рендер и не запускает запрос сама по себе.
  const setCalendarRange = occurrences.setRange;
  const refreshCalendar = useCallback(() => {
    setCalendarRange({ from, to });
  }, [setCalendarRange, from, to]);

  // Подсказка по полям — та же строка, что видна в `schedule-error`: второй
  // поверхности ошибки нет (AD-38). Отдельного текста под формой не заводится.

  return (
    <Screen testID={SCHEDULE_SCREEN_TEST_IDS.screen}>
      <ScrollView className="flex-1">
        <Box padding="md" gap="md">
          <Box className="flex-row justify-between items-center" gap="sm">
            <Button
              size="sm"
              onPress={() => {
                // Возврат штатным `back`: экран не вводит своих переходов и deep
                // links (AC6).
                router.back();
              }}
              testID={SCHEDULE_SCREEN_TEST_IDS.back}
              accessibilityLabel="Назад к заметке"
            >
              Назад
            </Button>
            <Text variant="subtitle">Расписание</Text>
          </Box>

          {view.unavailableText === null ? null : (
            <Box
              padding="sm"
              radius="md"
              border="subtle"
              background="surface"
              testID={SCHEDULE_SCREEN_TEST_IDS.unavailable}
            >
              <Text variant="caption" tone="muted">
                {view.unavailableText}
              </Text>
            </Box>
          )}

          {view.statusText === null ? null : (
            <Text variant="caption" tone="muted" testID={SCHEDULE_SCREEN_TEST_IDS.state}>
              {view.statusText}
            </Text>
          )}

          {view.showUnsaved ? (
            <Text variant="caption" tone="accent" testID={SCHEDULE_SCREEN_TEST_IDS.unsaved}>
              Не подтверждено
            </Text>
          ) : null}

          {view.showSummary && confirmed !== null ? (
            <ScheduleSummary schedule={confirmed} testID={SCHEDULE_SCREEN_TEST_IDS.summary} />
          ) : null}

          {view.showResolve ? (
            <Box className="flex-row justify-end">
              <Button
                size="sm"
                onPress={() => {
                  schedule.resolve();
                }}
                testID={SCHEDULE_SCREEN_TEST_IDS.resolve}
                accessibilityLabel="Повторить сохранение поверх текущей версии"
              >
                Повторить
              </Button>
            </Box>
          ) : null}

          {view.showForm ? (
            <Box gap="md" padding="sm" radius="md" border="subtle" background="surface">
              <ScheduleTargetFields form={form} onChange={updateForm} invalid={invalid} />
              {form.recurring ? (
                <RecurrenceFields
                  form={form.recurrence}
                  onChange={(recurrence) => {
                    updateForm({ ...form, recurrence });
                  }}
                  issues={issues}
                />
              ) : null}
              <Box className="flex-row justify-end items-center" gap="sm">
                <Button size="sm" onPress={stopEditing} testID={SCHEDULE_SCREEN_TEST_IDS.cancel} accessibilityLabel="Отменить">
                  Отмена
                </Button>
                <ScheduleSaveButton
                  noteId={noteId}
                  value={value}
                  canEdit={schedule.availability.canEdit}
                  onSaved={onChanged}
                  onFailed={onFailed}
                />
              </Box>
            </Box>
          ) : null}

          <Box className="flex-row justify-between items-center" gap="sm">
            {view.showCreate ? (
              <EditScheduleButton mode="create" onPress={startEditing} />
            ) : null}
            {view.showEdit ? <EditScheduleButton mode="edit" onPress={startEditing} /> : null}
            {view.showRemove ? (
              <ScheduleDeleteButton
                noteId={noteId}
                canRemove={view.canRemove}
                canEdit={schedule.availability.canEdit}
                onRemoved={onChanged}
                onFailed={onFailed}
              />
            ) : null}
          </Box>

          {view.calendar === null ? null : (
            <Box gap="sm" padding="sm" radius="md" border="subtle" background="surface">
              <Text variant="label" tone="muted">
                Даты
              </Text>

              {view.calendar.showRangeFields ? (
                <Box gap="sm">
                  <Text variant="label" tone="muted">
                    С даты (ГГГГ-ММ-ДД)
                  </Text>
                  <Input
                    value={from}
                    onChangeText={setFrom}
                    placeholder="2026-10-01"
                    keyboardType="numbers-and-punctuation"
                    autoCapitalize="none"
                    autoCorrect={false}
                    testID={CALENDAR_SCREEN_TEST_IDS.from}
                    accessibilityLabel="Начало диапазона дат"
                  />
                  <Text variant="label" tone="muted">
                    По дату (ГГГГ-ММ-ДД)
                  </Text>
                  <Input
                    value={to}
                    onChangeText={setTo}
                    placeholder="2026-10-31"
                    keyboardType="numbers-and-punctuation"
                    autoCapitalize="none"
                    autoCorrect={false}
                    testID={CALENDAR_SCREEN_TEST_IDS.to}
                    accessibilityLabel="Конец диапазона дат"
                  />
                  {view.calendar.showRefresh ? (
                    <Box className="flex-row justify-end">
                      <Button
                        size="sm"
                        onPress={refreshCalendar}
                        testID={CALENDAR_SCREEN_TEST_IDS.refresh}
                        accessibilityLabel="Обновить даты"
                      >
                        Обновить
                      </Button>
                    </Box>
                  ) : null}
                </Box>
              ) : null}

              {view.calendar.showNoSchedule ? (
                <Text variant="caption" tone="muted" testID={CALENDAR_SCREEN_TEST_IDS.noSchedule}>
                  {CALENDAR_SCREEN_TEXTS.noSchedule}
                </Text>
              ) : null}

              {view.calendar.showEmpty ? (
                <Text variant="caption" tone="muted" testID={CALENDAR_SCREEN_TEST_IDS.empty}>
                  {view.calendar.statusText ?? CALENDAR_SCREEN_TEXTS.empty}
                </Text>
              ) : null}

              {view.calendar.showList || view.calendar.kind === 'loading' ? (
                view.calendar.statusText === null ? null : (
                  <Text variant="caption" tone="muted">
                    {view.calendar.statusText}
                  </Text>
                )
              ) : null}

              {view.calendar.showList ? (
                <OccurrenceList
                  rows={view.calendar.rows}
                  listTestID={CALENDAR_SCREEN_TEST_IDS.list}
                  rowTestID={CALENDAR_SCREEN_TEST_IDS.row}
                  dateTestID={CALENDAR_SCREEN_TEST_IDS.date}
                  todayTestID={CALENDAR_SCREEN_TEST_IDS.today}
                />
              ) : null}
            </Box>
          )}

          <ErrorLine text={view.errorText} />
        </Box>
      </ScrollView>
    </Screen>
  );
}
