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
