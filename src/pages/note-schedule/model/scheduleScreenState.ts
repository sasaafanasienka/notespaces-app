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
}

/** Готовое решение экрана. */
export interface ScheduleScreenView {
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
const HIDDEN: Omit<ScheduleScreenView, 'kind'> = {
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
 * Решает, что видно на экране (AC4, AC5).
 *
 * Порядок старшинства: отказ чтения → загрузка → состояние расписания. Форма
 * показывается только при доступных действиях, и только она делает «Сохранить»
 * осмысленным: у неготовой заметки (`черновик`, `TOMBSTONED`, `PURGING`) экран
 * объясняет состояние, а не показывает отказ движка (AC3).
 *
 * У конфликта сохранение выключено намеренно: новая команда с устаревшей базой
 * дала бы второй конфликт на собственное действие. Сначала резолюция (AD-31).
 */
export function scheduleScreenState(input: ScheduleScreenInput): ScheduleScreenView {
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
