/**
 * Решение о том, что показывает экран расписания (E7-S5, AC4, AC5; AD-14, AD-24,
 * AD-38, AD-50).
 *
 * Рендерера в закреплённом стеке нет, поэтому всё, что можно решить без JSX,
 * решается здесь: какое состояние показать, какие действия доступны, какая
 * строка объясняет состояние и какую ошибку видно. Страница только раскладывает
 * готовое решение по компонентам.
 *
 * Модуль импортирует только **типы** срезов: значения (`SCHEDULE_FORM_ISSUE_CODES`,
 * компоненты) потянули бы `shared/ui` и `react-native`, а решение о состоянии
 * обязано проверяться без рендера — как у `pages/notes-list` и `pages/note-view`.
 *
 * Чего здесь нет и почему:
 * - **вычисленных дат.** Описание подтверждённого расписания собирает
 *   `entities/schedule` из полей; «сегодня» и occurrence — E7-S6 (AD-14, AD-40);
 * - **второго словаря `testID`.** Идентификаторы собраны в один объект: разметка
 *   и статический страж читают его, а литерал в JSX разошёлся бы с проверкой;
 * - **логики команд.** Сохранение и удаление — `features/edit-schedule`; страница
 *   не решает, что отправить (AD-49).
 */

import type {
  ChecklistAuthority,
  OccurrenceCalendarRow,
  OccurrenceChecklistPhase,
  OccurrenceListState,
  OccurrenceRange,
  OccurrenceWindowFailure,
  OccurrenceWindowPhase,
} from '@/entities/occurrence';
import type {
  ScheduleAvailability,
  ScheduleState,
} from '@/entities/schedule';

/**
 * `testID`-контракт экрана (AC5).
 *
 * Один объект на всю разметку: страница, статический страж и тесты называют одни
 * и те же строки, поэтому «идентификатор есть в AC, но не в разметке» ловится
 * тестом, а не на устройстве.
 */
export const SCHEDULE_SCREEN_TEST_IDS = {
  open: 'note-schedule-open',
  screen: 'note-schedule-screen',
  summary: 'schedule-summary',
  create: 'schedule-create',
  edit: 'schedule-edit',
  remove: 'schedule-delete',
  startDate: 'schedule-start-date',
  timezone: 'schedule-timezone',
  frequency: 'recurrence-frequency',
  interval: 'recurrence-interval',
  weekdays: 'recurrence-weekdays',
  end: 'recurrence-end',
  save: 'schedule-save',
  error: 'schedule-error',
  unsaved: 'schedule-unsaved',
  /** Резолюция конфликта: действие, которого требует AD-31. */
  resolve: 'schedule-conflict-resolve',
  /** Почему действия недоступны: черновик, корзина, вычищение (AC3). */
  unavailable: 'schedule-unavailable',
  /** Возврат штатным `back` (AC6). */
  back: 'note-schedule-back',
  /** Строка состояния: пусто, ожидание, конфликт. */
  state: 'schedule-state',
  /** Отмена правки формы. */
  cancel: 'schedule-cancel',
  /** Переключатель «одноразовое/повторяющееся». */
  recurringToggle: 'schedule-recurring-toggle',
} as const;

/** Обязательные `testID` из AC5: по этому списку проверяется разметка. */
export const SCHEDULE_SCREEN_REQUIRED_TEST_IDS: readonly string[] = [
  SCHEDULE_SCREEN_TEST_IDS.open,
  SCHEDULE_SCREEN_TEST_IDS.summary,
  SCHEDULE_SCREEN_TEST_IDS.create,
  SCHEDULE_SCREEN_TEST_IDS.edit,
  SCHEDULE_SCREEN_TEST_IDS.remove,
  SCHEDULE_SCREEN_TEST_IDS.startDate,
  SCHEDULE_SCREEN_TEST_IDS.timezone,
  SCHEDULE_SCREEN_TEST_IDS.frequency,
  SCHEDULE_SCREEN_TEST_IDS.interval,
  SCHEDULE_SCREEN_TEST_IDS.weekdays,
  SCHEDULE_SCREEN_TEST_IDS.end,
  SCHEDULE_SCREEN_TEST_IDS.save,
  SCHEDULE_SCREEN_TEST_IDS.error,
  SCHEDULE_SCREEN_TEST_IDS.unsaved,
];

/** Вид экрана: состояние расписания плюс служебные `loading`/`error`. */
export type ScheduleScreenKind =
  | 'loading'
  | 'error'
  | 'empty'
  | 'ready'
  | 'intent-pending'
  | 'conflict'
  | 'rejected';

/**
 * Режим экрана (E7-S6, E7-S7, AC5).
 *
 * `schedule` — экран расписания (E7-S5), `calendar` — тот же экран с секцией
 * календаря, `occurrence` — календарь с выбранной датой: у неё появляются
 * действия строки и секция пунктов чек-листа (E7-S7). Режим не меняет решение о
 * расписании: он добавляет к нему представление, чтобы «Назначить» и даты жили
 * на одном экране.
 */
export type ScheduleScreenMode = 'schedule' | 'calendar' | 'occurrence';

/**
 * `testID`-контракт календаря (E7-S6, AC7).
 *
 * Отдельный словарь, а не продолжение `SCHEDULE_SCREEN_TEST_IDS`: список из 14
 * идентификаторов E7-S5 остаётся неизменным, и его проверяет прежний тест.
 */
export const CALENDAR_SCREEN_TEST_IDS = {
  list: 'occurrence-list',
  row: 'occurrence-row',
  today: 'occurrence-today',
  date: 'occurrence-date',
  empty: 'calendar-empty',
  noSchedule: 'calendar-no-schedule',
  from: 'calendar-window-from',
  to: 'calendar-window-to',
  refresh: 'calendar-refresh',
} as const;

/** Обязательные `testID` календаря из AC7: по этому списку проверяется разметка. */
export const CALENDAR_SCREEN_REQUIRED_TEST_IDS: readonly string[] = [
  CALENDAR_SCREEN_TEST_IDS.list,
  CALENDAR_SCREEN_TEST_IDS.row,
  CALENDAR_SCREEN_TEST_IDS.today,
  CALENDAR_SCREEN_TEST_IDS.date,
  CALENDAR_SCREEN_TEST_IDS.empty,
  CALENDAR_SCREEN_TEST_IDS.noSchedule,
  CALENDAR_SCREEN_TEST_IDS.from,
  CALENDAR_SCREEN_TEST_IDS.to,
  CALENDAR_SCREEN_TEST_IDS.refresh,
];

/**
 * `testID`-контракт действий occurrence (E7-S7, AC5).
 *
 * Тоже отдельный словарь: девять календарных идентификаторов E7-S6 остаются
 * неизменными, а страница берёт имена из двух словарей — их совпадение
 * проверяет тест модели, а не глаз.
 */
export const OCCURRENCE_SCREEN_TEST_IDS = {
  skip: 'occurrence-skip',
  restore: 'occurrence-restore',
  skipped: 'occurrence-skipped',
  checklist: 'occurrence-checklist',
  checklistItem: 'occurrence-checklist-item',
  unsaved: 'occurrence-unsaved',
  /** Выбор даты для секции пунктов: без него экран не решает «какая дата». */
  select: 'occurrence-select',
  /** Резолюция конфликта ветки occurrence (AC2, AD-31). */
  resolve: 'occurrence-conflict-resolve',
} as const;

/**
 * Обязательные `testID` E7-S7 (AC5): десять имён, из которых шесть — новые.
 *
 * Список собран из двух словарей, потому что `occurrence-list`,
 * `occurrence-row`, `calendar-empty` и `calendar-no-schedule` уже объявлены
 * календарём E7-S6: второй литерал тех же имён разошёлся бы с разметкой.
 */
export const OCCURRENCE_SCREEN_REQUIRED_TEST_IDS: readonly string[] = [
  CALENDAR_SCREEN_TEST_IDS.list,
  CALENDAR_SCREEN_TEST_IDS.row,
  OCCURRENCE_SCREEN_TEST_IDS.skip,
  OCCURRENCE_SCREEN_TEST_IDS.restore,
  OCCURRENCE_SCREEN_TEST_IDS.skipped,
  OCCURRENCE_SCREEN_TEST_IDS.checklist,
  OCCURRENCE_SCREEN_TEST_IDS.checklistItem,
  OCCURRENCE_SCREEN_TEST_IDS.unsaved,
  CALENDAR_SCREEN_TEST_IDS.empty,
  CALENDAR_SCREEN_TEST_IDS.noSchedule,
];

/** Вход решателя: снимок, доступность и эфемерное состояние формы. */
export interface ScheduleScreenInput {
  /** Ещё ни одного чтения не было (первый кадр экрана). */
  readonly loading: boolean;
  /** Отказ чтения снимка; `null` — снимок прочитан. */
  readonly error: string | null;
  /** Состояние расписания из `entities/schedule` (AC4). */
  readonly state: ScheduleState;
  /** Доступность действий: `READY`-заметка в проекции (AC3). */
  readonly availability: ScheduleAvailability;
  /** Форма раскрыта (решает страница: `Назначить`/`Изменить`). */
  readonly editing: boolean;
  /** Принимает ли форма значения: `false` выключает «Сохранить». */
  readonly formValid: boolean;
  /** Готовая подсказка формы (текст собирает страница из отказов модели). */
  readonly formError: string | null;
  /** Отказ действия (движок или сервер); `null` — отказа нет. */
  readonly actionError: string | null;
  /**
   * Режим экрана: E7-S5 — `schedule`, E7-S6 — `calendar` (AC6).
   *
   * Отсутствие режима — прежний `schedule`: экран расписания не обязан
   * показывать даты, а календарь добавляется только там, где он объявлен.
   */
  readonly mode?: ScheduleScreenMode;
  /** Модель календаря из `entities/occurrence`; нет — секции нет. */
  readonly calendar?: CalendarScreenInput;
  /**
   * Секция выбранной даты (E7-S7, AC5). Нет — режим без выбора даты: секции
   * пунктов и действий строки на экране не появляется.
   */
  readonly occurrence?: OccurrenceSectionInput;
}

/** Готовое решение секции расписания (без календаря: он приходит режимом). */
export interface ScheduleSectionView {
  readonly kind: ScheduleScreenKind;
  /** Показывать ли подтверждённое расписание (в `intent-pending` — рядом с пометкой). */
  readonly showSummary: boolean;
  /** Пометка «не подтверждено»: намерение ещё не стало проекцией. */
  readonly showUnsaved: boolean;
  /** Кнопка «Назначить» в пустом состоянии. */
  readonly showCreate: boolean;
  /** Кнопка «Изменить» у подтверждённого расписания. */
  readonly showEdit: boolean;
  /** Кнопка «Убрать расписание». */
  readonly showRemove: boolean;
  /** Форма расписания (дата, зона, повторение). */
  readonly showForm: boolean;
  /** Кнопка «Сохранить». */
  readonly showSave: boolean;
  /** Кнопка резолюции конфликта. */
  readonly showResolve: boolean;
  /** Строка, объясняющая состояние (пусто, ожидание, конфликт, отказ). */
  readonly statusText: string | null;
  /** Почему действия недоступны; `null` — доступны. */
  readonly unavailableText: string | null;
  /** Текст ошибки в `schedule-error`; `null` — ошибки нет. */
  readonly errorText: string | null;
  /** `problem.code` отказа как есть (AD-38); `null` — отказа нет. */
  readonly problemCode: string | null;
  /** Версия с сервера у конфликта; `null` — неизвестна. */
  readonly conflictVersion: number | null;
  /** Можно ли сейчас сохранять (форма раскрыта, принята, заметка готова). */
  readonly canSave: boolean;
  /** Есть ли что убирать: подтверждённое расписание либо неотправленное намерение. */
  readonly canRemove: boolean;
}

/**
 * Состояние календарной секции (E7-S6, AC3, AC6).
 *
 * `hidden` — секции нет (режим `schedule`): экран расписания E7-S5 не обязан
 * показывать даты, и режим решает страница. `loading`/`error` — первое чтение
 * SQLite и отказ **чтения**; отказ сети — это `statusText`, а не `error`: строки
 * остаются видимыми (AC3).
 */
export type CalendarScreenKind =
  | 'hidden'
  | 'loading'
  | 'error'
  | 'calendar'
  | 'calendar-empty'
  | 'calendar-no-schedule';

/**
 * Готовое решение календарной секции.
 *
 * `todayAvailable` — не «подсветка не нарисована», а факт модели: рантайм не
 * умеет `timeZone` либо зона серии неизвестна, поэтому «сегодня» нет (AC5).
 */
export interface CalendarScreenView {
  readonly kind: CalendarScreenKind;
  readonly rows: readonly OccurrenceCalendarRow[];
  readonly today: string | null;
  readonly todayAvailable: boolean;
  readonly windowStatus: OccurrenceWindowPhase;
  readonly windowFailure: OccurrenceWindowFailure | null;
  readonly range: OccurrenceRange;
  readonly rangeReady: boolean;
  /** Строка состояния: пусто, «обновляем», «нет сети», «даты недоступны». */
  readonly statusText: string | null;
  /** Отказ чтения в `calendar-empty`/`error`; `null` — чтение прошло. */
  readonly errorText: string | null;
  readonly showList: boolean;
  readonly showEmpty: boolean;
  /** «Расписания нет» с действием «Назначить» (E7-S5). */
  readonly showNoSchedule: boolean;
  readonly showRefresh: boolean;
  readonly showRangeFields: boolean;
  /** Окно обновляется прямо сейчас. */
  readonly busy: boolean;
}

/** Вход календарной секции: модель списка плюс служебные чтения. */
export interface CalendarScreenInput {
  /** Модель из `entities/occurrence`: строки, «сегодня», состояние окна. */
  readonly state: OccurrenceListState;
  /** Идёт первое чтение SQLite. */
  readonly loading: boolean;
  /** Отказ чтения SQLite; `null` — чтение прошло. */
  readonly error: string | null;
}

/** Итог режима: решение расписания плюс решение календаря и выбранной даты. */
export type ScheduleScreenView = ScheduleSectionView & {
  readonly mode: ScheduleScreenMode;
  /** `null` — режим `schedule`: календарной секции на экране нет. */
  readonly calendar: CalendarScreenView | null;
  /** `null` — дата не выбрана: секции пунктов на экране нет (E7-S7). */
  readonly occurrence: OccurrenceSectionView | null;
};

/** Тексты состояний: один словарь, а не литералы в JSX (AD-38). */
export const SCHEDULE_SCREEN_TEXTS = {
  empty: 'Расписания нет',
  loading: 'Читаем расписание…',
  unsaved: 'Не подтверждено',
  draft: 'Заметка ещё не сохранена на сервере — расписание появится после синхронизации.',
  deleted: 'Заметка в корзине — расписание не редактируется.',
  purging: 'Заметка очищается — расписание недоступно.',
  unknown: 'Состояние заметки неизвестно — расписание недоступно.',
  rejectedWithoutCode: 'Изменение не сохранено на сервере.',
  conflictWithoutVersion: 'Расписание изменилось на сервере — сохранённый конфликт не разобран.',
  conflictResolutionBlocked: 'Резолюция недоступна',
  resolutionReasonUnknown: 'причина неизвестна',
} as const;

/** Текст «почему нельзя» по причине из модели. */
function unavailableTextOf(availability: ScheduleAvailability): string | null {
  if (availability.reason === null) {
    return null;
  }

  switch (availability.reason) {
    case 'note-not-in-projection':
      return SCHEDULE_SCREEN_TEXTS.draft;
    case 'note-tombstoned':
      return SCHEDULE_SCREEN_TEXTS.deleted;
    case 'note-purging':
      return SCHEDULE_SCREEN_TEXTS.purging;
    default:
      return SCHEDULE_SCREEN_TEXTS.unknown;
  }
}

/**
 * Текст отказа сервера по `problem.code` (AC4; AD-38).
 *
 * Код показывается как есть, а известные коды получают человеческое пояснение.
 * Неизвестный код не маппится в известный: он и есть ответ сервера, и подменять
 * его «не удалось» значило бы потерять единственную информацию.
 */
export function describeScheduleProblemCode(code: string | null): string {
  if (code === null) {
    return SCHEDULE_SCREEN_TEXTS.rejectedWithoutCode;
  }

  switch (code) {
    case 'METADATA_CONFLICT':
      return 'Расписание изменилось на сервере — нужно решение по конфликту.';
    case 'VALIDATION_FAILED':
      return 'Сервер отклонил расписание: проверьте поля.';
    case 'GONE':
    case 'NOT_FOUND':
      return 'Заметка больше недоступна на сервере.';
    default:
      return `Изменение не сохранено · ${code}`;
  }
}

/** Пустое решение: ничего не показывать и ничего не предлагать. */
const HIDDEN: Omit<ScheduleSectionView, 'kind'> = {
  showSummary: false,
  showUnsaved: false,
  showCreate: false,
  showEdit: false,
  showRemove: false,
  showForm: false,
  showSave: false,
  showResolve: false,
  statusText: null,
  unavailableText: null,
  errorText: null,
  problemCode: null,
  conflictVersion: null,
  canSave: false,
  canRemove: false,
};

/**
 * Тексты календарной секции: один словарь, а не литералы в JSX (AD-38).
 *
 * `empty` — ровно тот текст, который называет AC6. Отказ окна не превращается в
 * «дат нет»: строки остаются видимыми, а состояние объясняется отдельной строкой
 * (AC3).
 */
export const CALENDAR_SCREEN_TEXTS = {
  loading: 'Читаем даты…',
  empty: 'В этом диапазоне дат нет',
  noSchedule: 'Расписания нет — даты появятся после его назначения.',
  rangeHint: 'Укажите диапазон дат в формате ГГГГ-ММ-ДД',
  refreshing: 'Обновляем даты…',
  notFound: 'Даты недоступны: сервер их не отдаёт.',
  offline: 'Нет сети — показаны сохранённые даты.',
  forbidden: 'Сессия истекла — даты не обновлены.',
  unsupported: 'Сервер прислал дату вне контракта — ответ не применён.',
  invalidPage: 'Ответ сервера не соответствует контракту.',
  unknown: 'Не удалось обновить даты.',
} as const;

/** Текст отказа окна; `null` — отказа нет. */
function calendarFailureText(
  failure: OccurrenceWindowFailure | null,
): string | null {
  switch (failure) {
    case null:
      return null;
    case 'not-found':
      return CALENDAR_SCREEN_TEXTS.notFound;
    case 'offline':
      return CALENDAR_SCREEN_TEXTS.offline;
    case 'forbidden':
      return CALENDAR_SCREEN_TEXTS.forbidden;
    case 'unsupported':
      return CALENDAR_SCREEN_TEXTS.unsupported;
    case 'invalid-page':
      return CALENDAR_SCREEN_TEXTS.invalidPage;
    default:
      return CALENDAR_SCREEN_TEXTS.unknown;
  }
}

/**
 * Решает, что видно в календарной секции (E7-S6, AC3, AC5, AC6).
 *
 * Порядок старшинства: отказ чтения SQLite → первое чтение → «расписания нет» →
 * пустой диапазон → список. Отказ **окна** состояния не меняет: он становится
 * строкой состояния, а прочитанные строки остаются (AC3), иначе пропажа сети
 * выглядела бы как «дат нет».
 *
 * `todayAvailable` берётся из модели: подсветка либо есть, либо её нет честно
 * (AC5). Сама модель уже не пересчитала ни одной даты — здесь только выбор
 * текста и видимости.
 */
export function calendarScreenState(
  input: CalendarScreenInput,
): CalendarScreenView {
  const { state } = input;
  const base = {
    rows: state.rows,
    today: state.today,
    todayAvailable: state.todayAvailable,
    windowStatus: state.windowStatus,
    windowFailure: state.windowFailure,
    range: state.range,
    rangeReady: state.rangeReady,
    showRefresh: true,
    showRangeFields: true,
    busy: state.windowStatus === 'loading',
  } as const;

  if (input.error !== null) {
    return {
      ...base,
      kind: 'error',
      statusText: null,
      errorText: input.error,
      showList: false,
      showEmpty: false,
      showNoSchedule: false,
    };
  }

  if (input.loading) {
    return {
      ...base,
      kind: 'loading',
      statusText: CALENDAR_SCREEN_TEXTS.loading,
      errorText: null,
      showList: false,
      showEmpty: false,
      showNoSchedule: false,
      showRefresh: false,
    };
  }

  if (state.kind === 'calendar-no-schedule') {
    return {
      ...base,
      kind: 'calendar-no-schedule',
      statusText: CALENDAR_SCREEN_TEXTS.noSchedule,
      errorText: null,
      showList: false,
      showEmpty: false,
      showNoSchedule: true,
      // Даты без расписания не запрашиваются: сервер их и не отдаст, а поля
      // диапазона без действия были бы ложным приглашением.
      showRefresh: false,
      showRangeFields: false,
    };
  }

  const failureText = calendarFailureText(state.windowFailure);

  if (state.kind === 'calendar-empty') {
    return {
      ...base,
      kind: 'calendar-empty',
      statusText:
        failureText ??
        (state.rangeReady
          ? CALENDAR_SCREEN_TEXTS.empty
          : CALENDAR_SCREEN_TEXTS.rangeHint),
      errorText: null,
      showList: false,
      showEmpty: true,
      showNoSchedule: false,
    };
  }

  return {
    ...base,
    kind: 'calendar',
    statusText:
      failureText ??
      (state.windowStatus === 'loading' ? CALENDAR_SCREEN_TEXTS.refreshing : null),
    errorText: null,
    showList: true,
    showEmpty: false,
    showNoSchedule: false,
  };
}

/**
 * Тексты секции выбранной даты (E7-S7, AC3, AC5).
 *
 * Один словарь, а не литералы в JSX: неизвестный режим и отказ чтения получают
 * честный текст, а не «пунктов нет» (AD-38). Пустой чек-лист — состояние, а не
 * ошибка (AC5).
 */
export const OCCURRENCE_SCREEN_TEXTS = {
  loading: 'Читаем пункты…',
  noOccurrence: 'Выбранной даты ещё нет в проекции — она появится после синхронизации.',
  checklistEmpty: 'В чек-листе нет пунктов',
  document: 'Отметки этой заметки хранятся в документе.',
  unsupported: 'Сервер прислал режим вне контракта — пункты недоступны.',
  readFailed: 'Не удалось прочитать пункты чек-листа',
  select: 'Пункты',
} as const;

/** Состояния секции выбранной даты. */
export const OCCURRENCE_SECTION_KINDS = [
  'none',
  'loading',
  'ready',
  'empty',
  'unsupported',
  'error',
] as const;

/** Состояние секции выбранной даты. */
export type OccurrenceSectionKind = (typeof OCCURRENCE_SECTION_KINDS)[number];

/** Вход секции пунктов: модель `entities/occurrence` без её внутренностей. */
export interface OccurrenceChecklistSectionInput {
  readonly phase: OccurrenceChecklistPhase;
  /** Авторитет `checked`; `null` — значение вне контракта. */
  readonly authority: ChecklistAuthority | null;
  readonly rowCount: number;
  /** Код отказа чтения как есть (AD-38); `null` — отказа нет. */
  readonly errorCode: string | null;
}

/** Вход секции выбранной даты. */
export interface OccurrenceSectionInput {
  /** Выбранная дата; `null` — календарь без выбора. */
  readonly selectedId: string | null;
  readonly rows: readonly OccurrenceCalendarRow[];
  /** Модель пунктов; `null` — секции ещё нет (хук не подключён). */
  readonly checklist: OccurrenceChecklistSectionInput | null;
}

/**
 * Готовое решение секции выбранной даты.
 *
 * `documentMode` — не «переключатель выключен в JSX», а факт модели: `checked`
 * авторитетен в документе, overlay не участвует (AD-20, AD-49), и срез действия
 * получает ровно это значение для типизированного отказа.
 */
export interface OccurrenceSectionView {
  readonly kind: OccurrenceSectionKind;
  readonly selectedId: string | null;
  readonly selected: OccurrenceCalendarRow | null;
  readonly showChecklist: boolean;
  readonly showChecklistEmpty: boolean;
  readonly documentMode: boolean;
  readonly overlayAllowed: boolean;
  readonly statusText: string | null;
  readonly errorText: string | null;
}

/**
 * Решает, что видно у выбранной даты (E7-S7, AC3, AC5).
 *
 * Порядок: дата не выбрана → даты нет в проекции → чтение пунктов → отказ чтения
 * → значение вне контракта → готовые строки (в том числе пустой чек-лист).
 * Пустой чек-лист остаётся состоянием, а не отказом: пунктов может не быть
 * вовсе, и это не ошибка (AC5).
 */
export function occurrenceScreenState(
  input: OccurrenceSectionInput,
): OccurrenceSectionView {
  const empty = {
    selectedId: input.selectedId,
    selected: null,
    showChecklist: false,
    showChecklistEmpty: false,
    documentMode: false,
    overlayAllowed: false,
    statusText: null,
    errorText: null,
  } as const;

  if (input.selectedId === null) {
    return { ...empty, kind: 'none' };
  }

  const selected = input.rows.find((row) => row.id === input.selectedId) ?? null;

  if (selected === null) {
    return {
      ...empty,
      kind: 'empty',
      statusText: OCCURRENCE_SCREEN_TEXTS.noOccurrence,
    };
  }

  const base = { ...empty, selected } as const;
  const checklist = input.checklist;

  if (checklist === null || checklist.phase === 'idle') {
    return { ...base, kind: 'none' };
  }

  if (checklist.phase === 'loading') {
    return { ...base, kind: 'loading', statusText: OCCURRENCE_SCREEN_TEXTS.loading };
  }

  if (checklist.phase === 'error') {
    return {
      ...base,
      kind: 'error',
      errorText: OCCURRENCE_SCREEN_TEXTS.readFailed,
    };
  }

  if (checklist.phase === 'unsupported' || checklist.authority === null) {
    return {
      ...base,
      kind: 'unsupported',
      statusText: OCCURRENCE_SCREEN_TEXTS.unsupported,
    };
  }

  const documentMode = checklist.authority === 'document';

  return {
    ...base,
    kind: 'ready',
    showChecklist: checklist.rowCount > 0,
    showChecklistEmpty: checklist.rowCount === 0,
    documentMode,
    overlayAllowed: !documentMode,
    statusText: documentMode ? OCCURRENCE_SCREEN_TEXTS.document : null,
  };
}

/**
 * Решает, что видно на экране (AC4, AC5).
 *
 * Порядок старшинства: отказ чтения → загрузка → состояние расписания. Форма
 * показывается только при доступных действиях, и только она делает «Сохранить»
 * осмысленным: у неготовой заметки (`черновик`, `TOMBSTONED`, `PURGING`) экран
 * объясняет состояние, а не показывает отказ движка (AC3).
 *
 * У конфликта сохранение выключено намеренно: новая команда с устаревшей базой
 * дала бы второй конфликт на собственное действие. Сначала резолюция (AD-31).
 *
 * С E7-S6 у решения есть режим: `calendar` добавляет к нему календарную секцию,
 * не меняя решения о расписании (AC6). С E7-S7 режим `occurrence` добавляет
 * секцию выбранной даты: пункты чек-листа и действия строки (AC5).
 */
export function scheduleScreenState(input: ScheduleScreenInput): ScheduleScreenView {
  return {
    ...scheduleSectionState(input),
    mode: input.mode ?? 'schedule',
    calendar:
      input.calendar === undefined ? null : calendarScreenState(input.calendar),
    occurrence:
      input.occurrence === undefined ? null : occurrenceScreenState(input.occurrence),
  };
}

/** Решение секции расписания (E7-S5): без режима и без календаря. */
function scheduleSectionState(
  input: ScheduleScreenInput,
): ScheduleSectionView {
  const { availability, editing, state } = input;
  const unavailableText = unavailableTextOf(availability);
  const formAllowed = editing && availability.canEdit;
  const canSave = formAllowed && input.formValid;

  if (input.error !== null) {
    return { ...HIDDEN, kind: 'error', errorText: input.error, unavailableText };
  }

  if (input.loading) {
    return { ...HIDDEN, kind: 'loading', statusText: SCHEDULE_SCREEN_TEXTS.loading, unavailableText };
  }

  if (state.kind === 'conflict') {
    const version = state.currentVersion;
    const head =
      version === null
        ? SCHEDULE_SCREEN_TEXTS.conflictWithoutVersion
        : `Расписание изменилось на сервере (версия ${version}).`;

    return {
      ...HIDDEN,
      kind: 'conflict',
      showSummary: state.confirmed !== null,
      showResolve: state.resolvable,
      statusText: state.resolvable
        ? `${head} Нужно решение: повторить сохранение поверх текущей версии.`
        : `${head} ${SCHEDULE_SCREEN_TEXTS.conflictResolutionBlocked}: ${
            state.blockedReason ?? SCHEDULE_SCREEN_TEXTS.resolutionReasonUnknown
          }.`,
      unavailableText: state.resolvable ? null : unavailableText,
      conflictVersion: version,
    };
  }

  if (state.kind === 'rejected') {
    return {
      ...HIDDEN,
      kind: 'rejected',
      showSummary: state.confirmed !== null,
      statusText: describeScheduleProblemCode(state.code),
      unavailableText,
      problemCode: state.code,
      // Новая команда после терминального отказа ставить можно: жест
      // пользователя — это новое намерение, а не ретрай отклонённого. Кнопка
      // называется по факту: у подтверждённого — «Изменить», у пустого —
      // «Назначить».
      showForm: formAllowed,
      showCreate: !editing && availability.canEdit && state.confirmed === null,
      showEdit: !editing && availability.canEdit && state.confirmed !== null,
      showSave: formAllowed,
      canSave,
      canRemove: state.confirmed !== null,
      errorText: input.actionError,
    };
  }

  const errorText = input.actionError ?? (editing ? input.formError : null);

  if (state.kind === 'empty') {
    return {
      ...HIDDEN,
      kind: 'empty',
      statusText: SCHEDULE_SCREEN_TEXTS.empty,
      showCreate: availability.canEdit && !editing,
      showForm: formAllowed,
      showSave: formAllowed,
      canSave,
      canRemove: false,
      unavailableText,
      errorText,
    };
  }

  if (state.kind === 'intent-pending') {
    return {
      ...HIDDEN,
      kind: 'intent-pending',
      showSummary: state.confirmed !== null,
      showUnsaved: true,
      showEdit: !editing && availability.canEdit,
      showRemove: availability.canEdit,
      showForm: formAllowed,
      showSave: formAllowed,
      canSave,
      canRemove: true,
      // Отдельной строки состояния нет: пометка «не подтверждено» и есть
      // состояние (AC4), а второй текст о том же был бы шумом.
      unavailableText,
      errorText,
    };
  }

  return {
    ...HIDDEN,
    kind: 'ready',
    showSummary: true,
    showEdit: !editing && availability.canEdit,
    showRemove: availability.canEdit,
    showForm: formAllowed,
    showSave: formAllowed,
    canSave,
    canRemove: true,
    unavailableText,
    errorText,
  };
}
