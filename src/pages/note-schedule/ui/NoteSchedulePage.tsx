/**
 * Экран расписания заметки (E7-S5, AC3–AC6; E7-S7, AC1–AC5; AD-14, AD-20, AD-24,
 * AD-40, AD-49, AD-50).
 *
 * Композиция срезов живёт здесь, потому что только странице разрешено
 * импортировать несколько срезов (AD-50):
 * - `entities/schedule` — снимок «подтверждённое + намерение», форма и её
 *   проверка, описание серии;
 * - `entities/occurrence` — календарь дат, состояние строки и пункты чек-листа;
 * - `entities/note` — состояние синхронизации и коды отказов прогона;
 * - `features/edit-schedule`, `features/skip-occurrence`,
 *   `features/toggle-checklist-item` — жесты пользователя;
 * - `shared/ui` — единственная дверь к разметке (AD-52).
 *
 * Что решает страница, а что — модель: «что показать, что доступно, какая строка
 * объясняет состояние» решают `scheduleScreenState`, `occurrenceScreenState`,
 * `skipOccurrenceState` и `toggleChecklistItemState` (чистые функции), «что уйдёт
 * в команду» — срезы действий и сущности. В JSX не остаётся ни одного решения о
 * состоянии, поэтому проверять экран можно тестом без рендера.
 *
 * Чего здесь нет: сети при открытии (экран рисуется из SQLite и открывается
 * офлайн), записи в `occurrences`/`schedules`, записи в Yjs, расчёта дат
 * повторения и «сегодня» (AD-14, AD-27, AD-40).
 */

import { type Href } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView } from 'react-native';

import {
  OccurrenceChecklist,
  OccurrenceList,
  useNoteOccurrences,
  useOccurrenceChecklist,
} from '@/entities/occurrence';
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
import { useNoteEditContext, useNoteSyncStates, useNoteSyncStatus } from '@/entities/note';
import {
  describeScheduleFormIssues,
  EditScheduleButton,
  RecurrenceFields,
  ScheduleDeleteButton,
  ScheduleSaveButton,
} from '@/features/edit-schedule';
import { SkipOccurrenceButton, skipOccurrenceState } from '@/features/skip-occurrence';
import {
  ChecklistItemRow,
  toggleChecklistItemState,
} from '@/features/toggle-checklist-item';
import { COPY, NOTE_ROUTE } from '@/shared/config';
import {
  Box,
  Button,
  Input,
  PageHeader,
  Screen,
  Text,
  useAppScrollPaddingBottom,
  usePageBack,
} from '@/shared/ui';

import {
  CALENDAR_SCREEN_TEST_IDS,
  CALENDAR_SCREEN_TEXTS,
  OCCURRENCE_SCREEN_TEXTS,
  OCCURRENCE_SCREEN_TEST_IDS,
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
        {COPY.schedule.startDateLabel}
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
        accessibilityLabel={COPY.schedule.startDateA11y}
      />
      <Text variant="label" tone="muted">
        {COPY.schedule.timezoneLabel}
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
        accessibilityLabel={COPY.schedule.timezoneA11y}
      />
      <Button
        size="sm"
        onPress={() => {
          onChange({ ...form, recurring: !form.recurring });
        }}
        className={form.recurring ? '' : 'opacity-60'}
        testID={SCHEDULE_SCREEN_TEST_IDS.recurringToggle}
        accessibilityLabel={COPY.schedule.recurringA11y}
      >
        {form.recurring ? COPY.schedule.recurring : COPY.schedule.oneTime}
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
 *
 * Выбранная дата — тоже эфемерное состояние (AD-41): «какая дата открыта» не
 * хранится ни в проекции, ни в outbox-строке.
 */
export function NoteSchedulePage({ noteId }: NoteSchedulePageProps) {
  const syncStatus = useNoteSyncStatus();
  const schedule = useNoteSchedule({ noteId, problemCodes: syncStatus.problemCodes });
  // E11-S5: расписание пишется только в активной сессии с подтверждённым
  // grant/fence. Контекст регистрирует noteSession; без него экран read-only.
  const activeEditContext = useNoteEditContext(noteId);
  const sessionEditable = activeEditContext !== undefined;

  /**
   * Версия локальной проекции: после команды строки и пункты перечитываются.
   *
   * Счётчик, а не содержимое БД: экран не сравнивает снимки, он просит
   * перечитать — ровно так же, как список заметок (AD-41).
   */
  const [revision, setRevision] = useState(0);
  const [selectedOccurrenceId, setSelectedOccurrenceId] = useState<string | null>(null);

  // Снимок синхронизации нужен и строке даты: конфликт ветки occurrence
  // разрешается той же дверью E6-S6, что и у заметки (AC2, AD-31).
  const noteSync = useNoteSyncStates({
    problemCodes: syncStatus.problemCodes,
    revision,
  });

  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<ScheduleForm>(emptyScheduleForm);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!sessionEditable && editing) {
      setEditing(false);
      setActionError(null);
    }
  }, [sessionEditable, editing]);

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

  /**
   * Пункты чек-листа выбранной даты (E7-S7, AC3, AC4).
   *
   * Срез читает строку проекции и документ: для `CHECKLIST` + `RECURRING`
   * `checked` приходит из overlay, для `ONE_TIME` — из Yjs (AD-20, AD-49).
   */
  const checklist = useOccurrenceChecklist({
    occurrenceId: selectedOccurrenceId,
    revision,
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

  /**
   * Перечитывание после команды даты (E7-S7, AC1, AD-24).
   *
   * Сеть не запрашивается: проекция `occurrences` меняется только
   * `OCCURRENCE_UPSERT`, поэтому строка честно покажет «не подтверждено», пока
   * pull не принесёт подтверждение.
   */
  const reloadOccurrences = occurrences.reload;
  const onOccurrenceChanged = useCallback(() => {
    setRevision((current) => current + 1);
    reloadOccurrences();
  }, [reloadOccurrences]);

  const view: ScheduleScreenView = scheduleScreenState({
    loading: schedule.loading,
    error: schedule.error,
    state: schedule.state,
    availability: schedule.availability,
    editing,
    sessionEditable,
    formValid: validation.ok,
    // Подсказку формы собирает срез действия: код и путь поля → текст (AD-38).
    formError: describeScheduleFormIssues(issues),
    actionError,
    mode: selectedOccurrenceId === null ? 'calendar' : 'occurrence',
    calendar: {
      state: occurrences.calendar,
      loading: occurrences.loading,
      error: occurrences.error,
    },
    occurrence: {
      selectedId: selectedOccurrenceId,
      rows: occurrences.calendar.rows,
      checklist: {
        phase: checklist.phase,
        authority: checklist.authority,
        rowCount: checklist.rows.length,
        errorCode: checklist.errorCode,
      },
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

  const resolveOccurrence = noteSync.resolve;
  const selected = view.occurrence?.selected ?? null;

  const scrollBottomPad = useAppScrollPaddingBottom();

  /**
   * Родитель места для «назад» без истории (CAP-2; header-contract.md).
   *
   * Расписание — вложенный маршрут заметки, поэтому возврат ведёт в эту же
   * заметку: `noteId` пришёл из маршрута, а адрес собирает реестр (`NOTE_ROUTE`).
   * Литерал на каждый рендер пересоздавал бы обработчик, поэтому `useMemo`.
   */
  const noteFallback = useMemo<Href>(
    () => ({ pathname: NOTE_ROUTE, params: { noteId } }),
    [noteId],
  );
  const goBack = usePageBack({ fallback: noteFallback });

  return (
    <Screen testID={SCHEDULE_SCREEN_TEST_IDS.screen}>
      {/*
        Шапка вне прокрутки (CAP-1): ряд «back + Schedule» ушёл, заголовок и
        возврат в заметку живут в общей `PageHeader`. Правило «история или
        fallback» — в `usePageBack`, а не в разметке (CAP-2).
      */}
      <PageHeader
        title={COPY.schedule.screen.title}
        onBack={goBack}
        backLabel={COPY.schedule.screen.backA11y}
      />

      <ScrollView className="flex-1" contentContainerStyle={{ paddingBottom: scrollBottomPad }}>
        <Box padding="md" gap="md">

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
              {COPY.schedule.unsaved}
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
                accessibilityLabel={COPY.schedule.screen.resolveA11y}
              >
                {COPY.schedule.screen.resolve}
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
                <Button
                  size="sm"
                  onPress={stopEditing}
                  testID={SCHEDULE_SCREEN_TEST_IDS.cancel}
                  accessibilityLabel={COPY.schedule.screen.cancelA11y}
                >
                  {COPY.common.cancel}
                </Button>
                <ScheduleSaveButton
                  noteId={noteId}
                  value={value}
                  canEdit={sessionEditable && schedule.availability.canEdit}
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
                canEdit={sessionEditable && schedule.availability.canEdit}
                onRemoved={onChanged}
                onFailed={onFailed}
              />
            ) : null}
          </Box>

          {view.calendar === null ? null : (
            <Box gap="sm" padding="sm" radius="md" border="subtle" background="surface">
              <Text variant="label" tone="muted">
                {COPY.schedule.screen.dates}
              </Text>

              {view.calendar.showRangeFields ? (
                <Box gap="sm">
                  <Text variant="label" tone="muted">
                    {COPY.schedule.screen.fromDateLabel}
                  </Text>
                  <Input
                    value={from}
                    onChangeText={setFrom}
                    placeholder="2026-10-01"
                    keyboardType="numbers-and-punctuation"
                    autoCapitalize="none"
                    autoCorrect={false}
                    testID={CALENDAR_SCREEN_TEST_IDS.from}
                    accessibilityLabel={COPY.schedule.screen.fromDateA11y}
                  />
                  <Text variant="label" tone="muted">
                    {COPY.schedule.screen.toDateLabel}
                  </Text>
                  <Input
                    value={to}
                    onChangeText={setTo}
                    placeholder="2026-10-31"
                    keyboardType="numbers-and-punctuation"
                    autoCapitalize="none"
                    autoCorrect={false}
                    testID={CALENDAR_SCREEN_TEST_IDS.to}
                    accessibilityLabel={COPY.schedule.screen.toDateA11y}
                  />
                  {view.calendar.showRefresh ? (
                    <Box className="flex-row justify-end">
                      <Button
                        size="sm"
                        onPress={refreshCalendar}
                        testID={CALENDAR_SCREEN_TEST_IDS.refresh}
                        accessibilityLabel={COPY.schedule.screen.refreshDates}
                      >
                        {COPY.common.refresh}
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
                  renderActions={(row) => (
                    <Box className="flex-row items-center" gap="sm">
                      <SkipOccurrenceButton
                        occurrenceId={row.id}
                        view={skipOccurrenceState(row)}
                        skipTestID={OCCURRENCE_SCREEN_TEST_IDS.skip}
                        restoreTestID={OCCURRENCE_SCREEN_TEST_IDS.restore}
                        skippedTestID={OCCURRENCE_SCREEN_TEST_IDS.skipped}
                        unsavedTestID={OCCURRENCE_SCREEN_TEST_IDS.unsaved}
                        resolveTestID={OCCURRENCE_SCREEN_TEST_IDS.resolve}
                        onChanged={onOccurrenceChanged}
                        onResolve={resolveOccurrence}
                      />
                      <Button
                        size="sm"
                        onPress={() => {
                          setSelectedOccurrenceId(row.id);
                        }}
                        testID={OCCURRENCE_SCREEN_TEST_IDS.select}
                        accessibilityLabel={COPY.schedule.screen.openItemsA11y}
                      >
                        {OCCURRENCE_SCREEN_TEXTS.select}
                      </Button>
                    </Box>
                  )}
                />
              ) : null}
            </Box>
          )}

          {view.occurrence === null || selected === null ? null : (
            <Box gap="sm" padding="sm" radius="md" border="subtle" background="surface">
              <Text variant="label" tone="muted">
                {COPY.schedule.screen.itemsTitle}
              </Text>

              {view.occurrence.statusText === null ? null : (
                <Text variant="caption" tone="muted">
                  {view.occurrence.statusText}
                </Text>
              )}

              {view.occurrence.errorText === null ? null : (
                <Text variant="caption" tone="danger">
                  {view.occurrence.errorText}
                </Text>
              )}

              {view.occurrence.showChecklistEmpty ? (
                <Text variant="caption" tone="muted" testID={OCCURRENCE_SCREEN_TEST_IDS.checklist}>
                  {OCCURRENCE_SCREEN_TEXTS.checklistEmpty}
                </Text>
              ) : null}

              {view.occurrence.showChecklist ? (
                <OccurrenceChecklist
                  rows={checklist.rows}
                  listTestID={OCCURRENCE_SCREEN_TEST_IDS.checklist}
                  renderItem={(row) => (
                    <ChecklistItemRow
                      occurrenceId={selected.id}
                      row={row}
                      itemIds={checklist.itemIds}
                      itemTestID={OCCURRENCE_SCREEN_TEST_IDS.checklistItem}
                      plan={toggleChecklistItemState({
                        noteType: selected.noteType,
                        scheduleKind: selected.scheduleKind,
                        itemId: row.id,
                        checked: row.checked,
                        itemIds: checklist.itemIds,
                      })}
                      onChanged={onOccurrenceChanged}
                    />
                  )}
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
