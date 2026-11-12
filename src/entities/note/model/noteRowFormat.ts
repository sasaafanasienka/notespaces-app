/**
 * Представление строки списка: заголовок или плейсхолдер, тип и дата (AD-47).
 *
 * Всё здесь — чистые функции без React и React Native: их проверяют тесты, а не
 * рендер (в закреплённом стеке нет рендерера, AC8). Форматирование вынесено из
 * компонента строки ещё и потому, что `Intl.DateTimeFormat` дорог: экземпляр
 * создаётся один раз на таймзону, а не на каждую из 1000 строк при скролле.
 *
 * Дата: `updated_at` — RFC 3339 UTC (AD-40). По умолчанию показывается в
 * таймзоне устройства (так дата на экране совпадает с локальным «когда»), а
 * тесты передают `timeZone: 'UTC'`, чтобы ожидание не зависело от машины.
 * Если `Intl` недоступен (усечённый Hermes) или дата не парсится —
 * детерминированный fallback `дд.мм.гггг`, без исключений и пустых строк.
 */

import type { NoteProjection, NoteTypeValue } from '@/shared/lib/storage';

/** Подпись неизвестного типа: значение enum, которого сборка не знает (AD-38). */
const UNKNOWN_TYPE_LABEL = 'Заметка';

/** Подпись типа в списке и в плейсхолдере (AC2). */
const TYPE_LABELS: Readonly<Record<string, string>> = {
  TEXT: 'Текст',
  CHECKLIST: 'Чек-лист',
};

/** Текст вместо даты, если `updated_at` не разбирается (пустой строки не бывает). */
const INVALID_DATE_LABEL = 'дата неизвестна';

/** Формат `Intl`: «1 янв. 2026» для русской локали (AC2). */
const RU_DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
};

/** Хвост года, который `ru-RU` дописывает к дате: «2026 г.». */
const YEAR_SUFFIX = /\s?г\.$/u;

const formatters = new Map<string, Intl.DateTimeFormat | null>();

/** Тип заметки → подпись для человека; неизвестный тип не притворяется `TEXT`. */
export function formatNoteType(type: NoteTypeValue): string {
  return TYPE_LABELS[type] ?? UNKNOWN_TYPE_LABEL;
}

/**
 * Создаёт (и кэширует) форматтер русской даты.
 *
 * `null` в кэше — «`Intl` в этом runtime нет»: повторные попытки создания на
 * каждую строку были бы дороже самого форматирования.
 */
function getRuDateFormatter(timeZone?: string): Intl.DateTimeFormat | null {
  const key = timeZone ?? '';
  const cached = formatters.get(key);

  if (cached !== undefined) {
    return cached;
  }

  let formatter: Intl.DateTimeFormat | null = null;

  try {
    formatter =
      typeof Intl === 'undefined' || typeof Intl.DateTimeFormat !== 'function'
        ? null
        : new Intl.DateTimeFormat('ru-RU', { ...RU_DATE_OPTIONS, timeZone });
  } catch {
    // Неизвестная таймзона или усечённый ICU — уходим в детерминированный fallback.
    formatter = null;
  }

  formatters.set(key, formatter);
  return formatter;
}

/** `дд.мм.гггг` по UTC: детерминированный fallback без `Intl` и без локали. */
export function formatNoteDateFallback(instant: number): string {
  const date = new Date(instant);
  const day = String(date.getUTCDate()).padStart(2, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const year = String(date.getUTCFullYear()).padStart(4, '0');

  return `${day}.${month}.${year}`;
}

/** Параметры форматирования даты: таймзона нужна только тестам. */
export interface FormatNoteDateOptions {
  readonly timeZone?: string;
}

/**
 * `updated_at` → дата в локали `ru` (AC2).
 *
 * Никогда не бросает и никогда не возвращает пустую строку: непарсящийся
 * инстант даёт «дата неизвестна», отсутствие `Intl` — `дд.мм.гггг`. Пустая
 * дата в строке списка была бы дырой в вёрстке.
 */
export function formatNoteDate(
  updatedAt: string,
  options: FormatNoteDateOptions = {},
): string {
  const instant = Date.parse(updatedAt);

  if (!Number.isFinite(instant)) {
    return INVALID_DATE_LABEL;
  }

  const formatter = getRuDateFormatter(options.timeZone);

  if (formatter === null) {
    return formatNoteDateFallback(instant);
  }

  try {
    // `ru-RU` дописывает «г.» к дате; в строке списка этот хвост лишний.
    return formatter.format(instant).replace(YEAR_SUFFIX, '').trim();
  } catch {
    return formatNoteDateFallback(instant);
  }
}

/**
 * Плейсхолдер заголовка, пока контент не скачан (AD-47, AC2).
 *
 * Строится из типа и даты и всегда непустой — это и есть требование AC2:
 * пустая строка вместо заголовка не появляется ни при каких данных, включая
 * `title: ''`, `title: '   '` и неизвестный тип.
 */
export function formatNotePlaceholder(
  note: Pick<NoteProjection, 'type' | 'updatedAt'>,
  options: FormatNoteDateOptions = {},
): string {
  return `${formatNoteType(note.type)} от ${formatNoteDate(note.updatedAt, options)}`;
}

/**
 * Текст первой строки строки списка: реальный заголовок или плейсхолдер (AC2).
 *
 * Заголовок из одних пробелов считается отсутствующим: `title` — производная
 * колонка (AD-26), и пустая строка в ней означала бы «контент скачан, но пуст»,
 * то есть дыру в списке.
 */
export function formatNoteTitle(
  note: Pick<NoteProjection, 'title' | 'type' | 'updatedAt'>,
  options: FormatNoteDateOptions = {},
): string {
  const title = note.title?.trim() ?? '';

  return title === '' ? formatNotePlaceholder(note, options) : title;
}

/**
 * Состояние контента строки, каким его видит список (AC2, UX-DR2).
 *
 * Значения совпадают с `NoteContentState` контентного слоя, но объявлены здесь
 * заново: `pages` не импортируют `shared/lib`, а строка списка — публичный тип
 * среза `entities/note`. Расхождение поймает `tsc`: `resolveNoteRowContentState`
 * возвращает именно этот тип, а `entities/note/model/useNoteContent` типизирован
 * контентным слоем.
 */
export type NoteRowContentState = 'loaded' | 'missing' | 'unavailable';

/** Пометка под заголовком: текст и `testID` для проверки на устройстве (AC2). */
export interface NoteRowContentNotice {
  /** `testID` пометки: по нему `uiautomator dump` подтверждает состояние (AC7). */
  readonly testID: string;
  /** Текст пометки; пустым не бывает — пустая пометка была бы дырой в вёрстке. */
  readonly text: string;
}

/**
 * Подписи «контент не загружен» (AC2).
 *
 * Две разные подписи, а не одна, потому что причины разные и возможности
 * пользователя разные: `missing` — «ещё не скачано, подождите следующего окна
 * префетча», `unavailable` — «контент вытеснен или недоступен, без сети его не
 * вернуть» (AD-47, AD-55). Различимость закреплена `testID`: проверка на
 * устройстве не должна зависеть от формулировки текста.
 */
export const NOTE_ROW_CONTENT_NOTICES = {
  missing: {
    testID: 'note-row-content-missing',
    text: 'контент не загружен',
  },
  unavailable: {
    testID: 'note-row-content-unavailable',
    text: 'контент не загружен, нужна сеть',
  },
} as const satisfies Readonly<Record<'missing' | 'unavailable', NoteRowContentNotice>>;

/**
 * Пометка для состояния контента; `null` — контент скачан, пометки нет (AC2).
 *
 * Возвращает объект той же ссылки из константы: строка списка перерисовывается
 * на каждом кадре прокрутки, и лишний объект на строку здесь не нужен.
 */
export function formatNoteContentNotice(
  contentState: NoteRowContentState,
): NoteRowContentNotice | null {
  if (contentState === 'loaded') {
    return null;
  }

  return NOTE_ROW_CONTENT_NOTICES[contentState];
}

/**
 * Готовая строка списка: что показать и какую пометку добавить (AC2).
 *
 * Одна чистая функция на оба решения, чтобы у строки не было двух источников
 * правды: заголовок и пометка описывают одно и то же состояние контента.
 */
export interface NoteRowView {
  /** Первая строка: заголовок либо детерминированный плейсхолдер; не пустая. */
  readonly title: string;
  /** Вторая-третья строка: пометка «контент не загружен» или `null`. */
  readonly notice: NoteRowContentNotice | null;
}

/** Собирает вид строки: заголовок по правилам AD-47 и пометку по AC2. */
export function formatNoteRow(
  note: Pick<NoteProjection, 'title' | 'type' | 'updatedAt'>,
  contentState: NoteRowContentState,
  options: FormatNoteDateOptions = {},
): NoteRowView {
  return {
    title: formatNoteTitle(note, options),
    notice: formatNoteContentNotice(contentState),
  };
}

/** Входы разрешения состояния строки: всё, что список уже знает (AC2). */
export interface ResolveNoteRowContentStateInput {
  /**
   * Контент помечен недоступным для текущей generation (AD-55, AD-54).
   *
   * Сильнее любого заголовка: после вытеснения проекция и `title` остаются
   * (AD-55), но контента на устройстве нет — обещать его строке нельзя.
   */
  readonly unavailable: boolean;
  /**
   * Заголовок, записанный контентным слоем в этой сессии префетча.
   *
   * `undefined` — записи не было; пустая строка — запись была, но документ без
   * заголовка. Различие важно: пустой заголовок означает «контент скачан», и
   * показывать «контент не загружен» было бы ложью.
   */
  readonly sessionTitle: string | null | undefined;
  /** `notes.title` из проекции: последнее производное значение (AD-26). */
  readonly projectedTitle: string | null;
}

/**
 * Состояние контента строки из того, что список уже прочитал (AC2).
 *
 * Чистое ядро: ни базы, ни сети, ни React — поэтому различие `missing` и
 * `unavailable` проверяется тестом, а не рендером (инвариант 3 эпика 2).
 *
 * Порядок решений:
 * 1. отметка недоступности — `unavailable` (AD-55: вытеснение, `404`, guard схемы);
 * 2. запись заголовка в этой сессии — `loaded`, даже если заголовок пуст;
 * 3. непустой `notes.title` — `loaded` (контент был скачан в прошлой сессии);
 * 4. иначе — `missing`: «ещё не скачано», нормальный старт списка.
 */
export function resolveNoteRowContentState(
  input: ResolveNoteRowContentStateInput,
): NoteRowContentState {
  if (input.unavailable) {
    return 'unavailable';
  }

  if (input.sessionTitle !== undefined) {
    return 'loaded';
  }

  return (input.projectedTitle?.trim() ?? '') === '' ? 'missing' : 'loaded';
}
