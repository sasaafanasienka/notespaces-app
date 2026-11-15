/**
 * Форма расписания: что пользователь ввёл и годится ли это контракту 1.1.0
 * (E7-S5, AC1, AC2; AD-14, AD-38, AD-40).
 *
 * Что здесь есть. Один чистый валидатор трёх вещей, которые вводит человек:
 * `startDate`, `timezone` и `Recurrence`. Он возвращает **типизированные** коды
 * отказов с путём поля, а не исключение и не текст: экран показывает подсказку у
 * поля, а не «команда не поставилась». Проверяется ровно форма — `frequency`,
 * `interval`, `weekdays`, `end`, форма `YYYY-MM-DD` и существование календарной
 * даты; порядок `weekdays` сохраняется, ни одно поле не добавляется и не
 * нормализуется.
 *
 * Чего здесь нет и почему:
 * - **расчёта дат.** Ни одной даты повторения, ни «первых N дат», ни серверного
 *   идентификатора occurrence: календарная семантика серии (`MONTHLY` без 31-го,
 *   недели с понедельника) принадлежит серверу, и клиент, посчитав её, разошёлся
 *   бы с ним на первом же коротком месяце (AD-14);
 * - **`Date`.** `startDate` и `untilDate` не парсятся в момент времени и не
 *   переводятся в таймзону устройства: смена TZ сдвинула бы `YYYY-MM-DD`
 *   (AD-40). Существование даты проверяется целочисленной арифметикой и таблицей
 *   длин месяцев;
 * - **зоны устройства.** `timezone` — часть значения расписания; проверка зоны
 *   никогда не подставляет зону устройства и не «приводит» к ней дату (AC2);
 * - **лейблов.** Тексты подсказок — дело страницы: модель отдаёт код и путь.
 *
 * Числа и enum контракта берутся из движка (`shared/lib/sync`), где форма уже
 * объявлена для команды: второй литерал `365`/`10000`/`64` разошёлся бы с
 * контрактом молча.
 */

import type { Recurrence } from '@/shared/api';
import {
  RECURRENCE_FREQUENCIES,
  RECURRENCE_WEEKDAYS,
  SCHEDULE_DATE_PATTERN,
  SCHEDULE_VALUE_LIMITS,
} from '@/shared/lib/sync';

/**
 * Коды отказов формы (AC1; AD-38).
 *
 * Код машинночитаемый, текст — на странице: второй словарь текстов в модели
 * разошёлся бы с подсказками у полей, а разбор сообщения запрещён (AD-38).
 */
export const SCHEDULE_FORM_ISSUE_CODES = {
  /** `startDate` не `YYYY-MM-DD` или такого дня нет в календаре. */
  invalidStartDate: 'INVALID_START_DATE',
  /** Пустая зона, зона длиннее 64 символов или зона, которой нет в IANA. */
  invalidTimezone: 'INVALID_TIMEZONE',
  /** Частота вне `DAILY|WEEKLY|MONTHLY`. */
  invalidFrequency: 'INVALID_FREQUENCY',
  /** `interval` не целое или вне 1…365. */
  invalidInterval: 'INVALID_INTERVAL',
  /** `WEEKLY` без единого дня недели. */
  weekdaysRequired: 'WEEKDAYS_REQUIRED',
  /** `weekdays` задан при `DAILY`/`MONTHLY` (контракт: `weekdays: false`). */
  weekdaysForbidden: 'WEEKDAYS_FORBIDDEN',
  /** День недели вне `MO…SU` либо `weekdays` не массив дней. */
  invalidWeekday: 'INVALID_WEEKDAY',
  /** Один и тот же день недели дважды (`uniqueItems`). */
  duplicateWeekday: 'DUPLICATE_WEEKDAY',
  /** `end` не `null`, не `{untilDate}` и не `{count}` (например, оба ключа). */
  invalidEnd: 'INVALID_END',
  /** `untilDate` не `YYYY-MM-DD` или такого дня нет в календаре. */
  invalidUntilDate: 'INVALID_UNTIL_DATE',
  /** `count` не целое или вне 1…10000. */
  invalidCount: 'INVALID_COUNT',
  /** Правило повторения — не объект: форма, а не поле. */
  invalidRecurrence: 'INVALID_RECURRENCE',
} as const;

/** Код отказа формы. */
export type ScheduleFormIssueCode =
  (typeof SCHEDULE_FORM_ISSUE_CODES)[keyof typeof SCHEDULE_FORM_ISSUE_CODES];

/**
 * Один отказ формы: код и путь поля.
 *
 * Путь намеренно в нотации контракта (`recurrence.end.untilDate`), а не индекс
 * поля в вёрстке: тест и экран обязаны называть одно и то же место.
 */
export interface ScheduleFormIssue {
  readonly code: ScheduleFormIssueCode;
  readonly path: string;
}

/** Режим завершения серии: ровно один из трёх вариантов контракта. */
export const RECURRENCE_END_MODES = ['never', 'untilDate', 'count'] as const;

/** Режим завершения серии. */
export type RecurrenceEndMode = (typeof RECURRENCE_END_MODES)[number];

/**
 * Форма повторения в том виде, в каком её держит экран.
 *
 * Числа хранятся строками: поле ввода не имеет права «догадаться», что `'1.5'` —
 * это `2`, а `''` — это `1`. Приведение к числу делает валидатор и только после
 * проверки, что строка — целое.
 */
export interface RecurrenceForm {
  readonly frequency: string;
  readonly interval: string;
  readonly weekdays: readonly string[];
  readonly endMode: RecurrenceEndMode;
  readonly untilDate: string;
  readonly count: string;
}

/** Форма расписания: дата, зона и (для повторяющегося) правило. */
export interface ScheduleForm {
  readonly startDate: string;
  readonly timezone: string;
  readonly recurring: boolean;
  readonly recurrence: RecurrenceForm;
}

/**
 * Статус проверки зоны (AC2).
 *
 * `valid` — зона разрешается в этом рантайме; `unverified` — рантайм не умеет
 * `timeZone` вовсе (усечённый ICU), поэтому зона принята по форме контракта.
 * Второго значения «зона неверна» здесь нет: это отказ формы.
 */
export const TIMEZONE_STATUS = {
  valid: 'valid',
  unverified: 'unverified',
} as const;

/** Статус проверки зоны. */
export type TimezoneStatus = (typeof TIMEZONE_STATUS)[keyof typeof TIMEZONE_STATUS];

/**
 * Проба «умеет ли рантайм эту зону».
 *
 * Интерфейс, а не прямой `Intl` внутри проверки: ветку `unverified` нельзя
 * получить на Node с полным ICU, а тест обязан пройти без рендера и без подмены
 * глобального `Intl`. В приложении используется `intlTimezoneProbe`.
 */
export interface TimezoneProbe {
  /** `true`, если `Intl.DateTimeFormat` принимает зону без исключения. */
  readonly resolves: (timeZone: string) => boolean;
}

/**
 * Контрольная зона проверки (AC2).
 *
 * Один литерал: именно `'UTC'` разрешается любым рантаймом с `timeZone`, поэтому
 * падение на нём означает «рантайм не умеет `timeZone`», а не «зона неверна».
 */
const CONTROL_TIME_ZONE = 'UTC';

/**
 * Проба по умолчанию: `Intl.DateTimeFormat('en-US', { timeZone })` в `try/catch`.
 *
 * Форма вызова — из AC2 стори и из `epics.md` (`Intl` в `try/catch`): другой
 * способ проверки зоны дал бы другой ответ на той же зоне.
 */
export const intlTimezoneProbe: TimezoneProbe = {
  resolves(timeZone: string): boolean {
    try {
      // Конструктор — проверка; созданный форматтер не используется и не хранится.
      new Intl.DateTimeFormat('en-US', { timeZone });
      return true;
    } catch {
      return false;
    }
  },
};

/**
 * Состояние проверки зоны: `valid`, `unverified` или `invalid` (AC2).
 *
 * Сначала разрешается контрольная зона: если не разрешается и она, рантайм не
 * умеет `timeZone`, и введённая зона принимается по форме (`unverified`), а не
 * отвергается. Только после успешного контроля проверяется сама зона.
 */
export function checkTimezone(
  timezone: string,
  probe: TimezoneProbe = intlTimezoneProbe,
): TimezoneStatus | 'invalid' {
  if (!probe.resolves(CONTROL_TIME_ZONE)) {
    return TIMEZONE_STATUS.unverified;
  }

  return probe.resolves(timezone) ? TIMEZONE_STATUS.valid : 'invalid';
}

/** Значение формы, принятое контрактом: ровно то, что уйдёт в команду. */
export interface ScheduleFormValue {
  /** `YYYY-MM-DD` как введена: ни `Date`, ни зоны устройства (AD-40). */
  readonly startDate: string;
  /** IANA-зона серии как введена. */
  readonly timezone: string;
  /** Результат проверки зоны — часть модели, а не JSX (AC2). */
  readonly timezoneStatus: TimezoneStatus;
  /** `null` — одноразовое расписание; иначе форма контракта без нормализации. */
  readonly recurrence: Recurrence | null;
}

/** Результат проверки формы: принятое значение либо список отказов. */
export type ScheduleFormValidation =
  | { readonly ok: true; readonly value: ScheduleFormValue }
  | { readonly ok: false; readonly issues: readonly ScheduleFormIssue[] };

/** Дни в месяцах обычного года; февраль уточняется правилом високосного. */
const DAYS_IN_MONTH: readonly number[] = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Отказ с путём поля: единственная форма, в которой модель возвращает ошибку. */
function issue(path: string, code: ScheduleFormIssueCode): ScheduleFormIssue {
  return { code, path };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Год високосный: целочисленное правило, без `Date` (AD-40). */
function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

/**
 * Существует ли календарная дата `YYYY-MM-DD`.
 *
 * Проверяется существование, а не момент времени: `2026-02-30` и `2026-13-01`
 * отвергаются, а `2028-02-29` принимается. `Date` не создаётся ни на одном шаге
 * (AD-14, AD-40).
 */
export function isCalendarDate(value: string): boolean {
  if (!SCHEDULE_DATE_PATTERN.test(value)) {
    return false;
  }

  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));

  if (month < 1 || month > 12) {
    return false;
  }

  const longest = DAYS_IN_MONTH[month - 1] ?? 0;
  const limit = month === 2 && isLeapYear(year) ? 29 : longest;

  return day >= 1 && day <= limit;
}

/** Целое из строки ввода: `'2'` да, `'2.0'`, `' 2'`, `''`, `'abc'` нет. */
function readInteger(text: string): number | null {
  if (!/^\d+$/u.test(text)) {
    return null;
  }

  const value = Number(text);

  return Number.isSafeInteger(value) ? value : null;
}

/** Целое в границах контракта либо `null`. */
function readBoundedInteger(text: string, min: number, max: number): number | null {
  const value = readInteger(text);

  return value === null || value < min || value > max ? null : value;
}

/**
 * Проверка правила повторения из формы (AC1).
 *
 * Возвращает отказы и `Recurrence` только при их отсутствии: «частично
 * правильного» значения не бывает, а подставлять `interval: 1` вместо пустого
 * поля значило бы отправить не то, что ввёл пользователь.
 */
function readRecurrenceForm(
  form: RecurrenceForm,
  shape: { readonly weekdaysIsArray?: boolean } = {},
): {
  readonly issues: readonly ScheduleFormIssue[];
  readonly recurrence: Recurrence | null;
} {
  const issues: ScheduleFormIssue[] = [];
  const frequency = form.frequency;

  if (!RECURRENCE_FREQUENCIES.includes(frequency)) {
    issues.push(issue('recurrence.frequency', SCHEDULE_FORM_ISSUE_CODES.invalidFrequency));
  }

  const interval = readBoundedInteger(
    form.interval,
    SCHEDULE_VALUE_LIMITS.intervalMin,
    SCHEDULE_VALUE_LIMITS.intervalMax,
  );

  if (interval === null) {
    issues.push(issue('recurrence.interval', SCHEDULE_FORM_ISSUE_CODES.invalidInterval));
  }

  const weekdays: string[] = [];
  const seen = new Set<string>();

  for (const day of form.weekdays) {
    if (!RECURRENCE_WEEKDAYS.includes(day)) {
      issues.push(issue('recurrence.weekdays', SCHEDULE_FORM_ISSUE_CODES.invalidWeekday));
      continue;
    }

    if (seen.has(day)) {
      issues.push(issue('recurrence.weekdays', SCHEDULE_FORM_ISSUE_CODES.duplicateWeekday));
      continue;
    }

    seen.add(day);
    weekdays.push(day);
  }

  if (frequency === 'WEEKLY') {
    // «Дня нет» и «список дней не массив» — разные отказы: второй уже назван
    // выше, и требовать день поверх него значило бы сообщить о двух разных
    // проблемах одной причины.
    if (shape.weekdaysIsArray !== false && weekdays.length === 0 && form.weekdays.length === 0) {
      issues.push(issue('recurrence.weekdays', SCHEDULE_FORM_ISSUE_CODES.weekdaysRequired));
    }
  } else if (form.weekdays.length > 0) {
    // Контракт: `weekdays` объявлен при `DAILY`/`MONTHLY` как `false` (allOf if/then/else).
    issues.push(issue('recurrence.weekdays', SCHEDULE_FORM_ISSUE_CODES.weekdaysForbidden));
  }

  let end: Recurrence['end'];

  if (form.endMode === 'untilDate') {
    if (!isCalendarDate(form.untilDate)) {
      issues.push(issue('recurrence.end.untilDate', SCHEDULE_FORM_ISSUE_CODES.invalidUntilDate));
    }

    end = { untilDate: form.untilDate };
  } else if (form.endMode === 'count') {
    const count = readBoundedInteger(
      form.count,
      SCHEDULE_VALUE_LIMITS.countMin,
      SCHEDULE_VALUE_LIMITS.countMax,
    );

    if (count === null) {
      issues.push(issue('recurrence.end.count', SCHEDULE_FORM_ISSUE_CODES.invalidCount));
    }

    end = { count: count ?? 0 };
  } else {
    end = null;
  }

  if (issues.length > 0) {
    return { issues, recurrence: null };
  }

  // Значения уже проверены: приведение типов здесь — не нормализация, а запись
  // того же числа в контрактную форму (строка ввода → integer).
  return {
    issues: [],
    recurrence: {
      frequency: frequency as NonNullable<Recurrence['frequency']>,
      interval: interval as number,
      ...(weekdays.length === 0 ? {} : { weekdays }),
      ...(end === undefined ? {} : { end }),
    } as Recurrence,
  };
}

/**
 * Проверяет форму расписания и возвращает значение либо отказы (AC1, AC2).
 *
 * Порядок отказов — порядок полей на экране; дублей нет. `startDate` и `timezone`
 * проверяются всегда, правило — только у повторяющегося: одноразовое расписание
 * уходит с `recurrence: null` (AC3), и ошибка в невидимых полях была бы ложной.
 * Проба зоны инъектируется, чтобы ветка «рантайм не умеет `timeZone`» была
 * проверяема без подмены глобального `Intl`.
 */
export function validateScheduleForm(
  form: ScheduleForm,
  options: { readonly timezoneProbe?: TimezoneProbe } = {},
): ScheduleFormValidation {
  const issues: ScheduleFormIssue[] = [];

  if (!isCalendarDate(form.startDate)) {
    issues.push(issue('startDate', SCHEDULE_FORM_ISSUE_CODES.invalidStartDate));
  }

  const probe = options.timezoneProbe ?? intlTimezoneProbe;
  // Значение не обрезается и не «чистится»: `' Europe/Warsaw'` — не та зона,
  // которую ввели, и подмена её на обрезанную была бы нормализацией (AC1).
  const timezone = form.timezone;
  let timezoneStatus: TimezoneStatus = TIMEZONE_STATUS.unverified;

  if (
    timezone.length < SCHEDULE_VALUE_LIMITS.timezoneMinLength ||
    timezone.length > SCHEDULE_VALUE_LIMITS.timezoneMaxLength
  ) {
    issues.push(issue('timezone', SCHEDULE_FORM_ISSUE_CODES.invalidTimezone));
  } else {
    const status = checkTimezone(timezone, probe);

    if (status === 'invalid') {
      issues.push(issue('timezone', SCHEDULE_FORM_ISSUE_CODES.invalidTimezone));
    } else {
      timezoneStatus = status;
    }
  }

  let recurrence: Recurrence | null = null;

  if (form.recurring) {
    const result = readRecurrenceForm(form.recurrence);

    issues.push(...result.issues);
    recurrence = result.recurrence;
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  return {
    ok: true,
    value: { startDate: form.startDate, timezone, timezoneStatus, recurrence },
  };
}

/**
 * Проверка уже собранного правила повторения по форме контракта (AC1).
 *
 * Нужна двум потребителям: conformance-тесту фикстур контракта (`recurrence` в
 * `contracts/fixtures.yaml` — это `rule`, то есть `Recurrence`, а не наша форма) и
 * проверке «`end` содержит одновременно `untilDate` и `count`», которую форма с
 * явным `endMode` выразить не может. Правила те же: адаптер перекладывает
 * значение в форму и зовёт единственную реализацию выше, поэтому третьего списка
 * проверок не появляется.
 */
export function validateRecurrenceShape(value: unknown): readonly ScheduleFormIssue[] {
  if (!isRecord(value)) {
    return [issue('recurrence', SCHEDULE_FORM_ISSUE_CODES.invalidRecurrence)];
  }

  const issues: ScheduleFormIssue[] = [];
  const end = value['end'];
  let endMode: RecurrenceEndMode = 'never';
  let untilDate = '';
  let count = '';

  if (end !== undefined && end !== null) {
    if (!isRecord(end)) {
      issues.push(issue('recurrence.end', SCHEDULE_FORM_ISSUE_CODES.invalidEnd));
    } else {
      const hasUntilDate = 'untilDate' in end;
      const hasCount = 'count' in end;

      if (hasUntilDate === hasCount) {
        // `oneOf`: ровно один ключ; `{}` и `{untilDate, count}` — вне формы.
        issues.push(issue('recurrence.end', SCHEDULE_FORM_ISSUE_CODES.invalidEnd));
      } else if (hasUntilDate) {
        endMode = 'untilDate';
        untilDate = String(end['untilDate'] ?? '');
      } else {
        endMode = 'count';
        count = String(end['count'] ?? '');
      }
    }
  }

  const rawWeekdays = value['weekdays'];
  const weekdaysIsArray = rawWeekdays === undefined || Array.isArray(rawWeekdays);
  const weekdays: string[] = [];

  if (!weekdaysIsArray) {
    issues.push(issue('recurrence.weekdays', SCHEDULE_FORM_ISSUE_CODES.invalidWeekday));
  }

  if (Array.isArray(rawWeekdays)) {
    for (const day of rawWeekdays) {
      weekdays.push(typeof day === 'string' ? day : String(day));
    }
  }

  const result = readRecurrenceForm(
    {
      frequency: typeof value['frequency'] === 'string' ? value['frequency'] : '',
      interval: String(value['interval'] ?? ''),
      weekdays,
      endMode,
      untilDate,
      count,
    },
    { weekdaysIsArray },
  );

  return [...issues, ...result.issues];
}

/** Пустая форма повторения: `DAILY`, интервал 1, бессрочно. */
export function emptyRecurrenceForm(): RecurrenceForm {
  return {
    frequency: 'DAILY',
    interval: '1',
    weekdays: [],
    endMode: 'never',
    untilDate: '',
    count: '1',
  };
}

/**
 * Пустая форма расписания.
 *
 * `startDate` и `timezone` пусты намеренно: подставлять «сегодня» и зону
 * устройства запрещено (AD-14, AD-40) — дату выбирает пользователь, а зону он
 * видит в поле.
 */
export function emptyScheduleForm(): ScheduleForm {
  return {
    startDate: '',
    timezone: '',
    recurring: false,
    recurrence: emptyRecurrenceForm(),
  };
}

/**
 * Форма из подтверждённого расписания: «изменить» начинается с текущего значения.
 *
 * Значения копируются как есть: `startDate` остаётся строкой, `recurrence` —
 * ровно теми полями, что пришли с сервера; неизвестная частота не превращается в
 * `DAILY` (тогда пользователь сохранил бы не то, что у него было).
 */
export function scheduleFormFromSchedule(schedule: {
  readonly startDate: string;
  readonly timezone: string;
  readonly recurrence: Recurrence | null;
}): ScheduleForm {
  const recurrence = schedule.recurrence;

  if (recurrence === null) {
    return {
      startDate: schedule.startDate,
      timezone: schedule.timezone,
      recurring: false,
      recurrence: emptyRecurrenceForm(),
    };
  }

  const end = recurrence.end ?? null;
  const weekdays = Array.isArray(recurrence.weekdays) ? [...recurrence.weekdays] : [];

  return {
    startDate: schedule.startDate,
    timezone: schedule.timezone,
    recurring: true,
    recurrence: {
      frequency: String(recurrence.frequency ?? ''),
      interval: String(recurrence.interval ?? ''),
      weekdays,
      endMode:
        end === null || end === undefined
          ? 'never'
          : 'untilDate' in end
            ? 'untilDate'
            : 'count',
      untilDate:
        end !== null && end !== undefined && 'untilDate' in end ? String(end.untilDate) : '',
      count: end !== null && end !== undefined && 'count' in end ? String(end.count) : '1',
    },
  };
}
