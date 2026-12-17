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
 * детерминированный fallback `MM/DD/YYYY`, без исключений и пустых строк.
 */

import { COPY } from '@/shared/config';
import type { NoteProjection, NoteTypeValue } from '@/shared/lib/storage';
import type { EntitySyncState } from '@/shared/lib/sync';
import type { IconName } from '@/shared/ui';

/** Подпись неизвестного типа: значение enum, которого сборка не знает (AD-38). */
const UNKNOWN_TYPE_LABEL = COPY.notes.unknownType;

/** Подпись типа в списке и в плейсхолдере (AC2). */
const TYPE_LABELS: Readonly<Record<string, string>> = {
  TEXT: COPY.notes.textType,
  CHECKLIST: COPY.notes.checklistType,
};

/** Текст вместо даты, если `updated_at` не разбирается (пустой строки не бывает). */
const INVALID_DATE_LABEL = COPY.notes.dateUnknown;

/** Формат `Intl`: «Jan 1, 2026» для английской локали (AC2). */
const DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
};

const formatters = new Map<string, Intl.DateTimeFormat | null>();

/** Тип заметки → подпись для человека; неизвестный тип не притворяется `TEXT`. */
export function formatNoteType(type: NoteTypeValue): string {
  return TYPE_LABELS[type] ?? UNKNOWN_TYPE_LABEL;
}

/**
 * Создаёт (и кэширует) форматтер английской даты.
 *
 * `null` в кэше — «`Intl` в этом runtime нет»: повторные попытки создания на
 * каждую строку были бы дороже самого форматирования.
 */
function getDateFormatter(timeZone?: string): Intl.DateTimeFormat | null {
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
        : new Intl.DateTimeFormat('en-US', { ...DATE_OPTIONS, timeZone });
  } catch {
    // Неизвестная таймзона или усечённый ICU — уходим в детерминированный fallback.
    formatter = null;
  }

  formatters.set(key, formatter);
  return formatter;
}

/** `MM/DD/YYYY` по UTC: детерминированный fallback без `Intl` и без локали. */
export function formatNoteDateFallback(instant: number): string {
  const date = new Date(instant);
  const day = String(date.getUTCDate()).padStart(2, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const year = String(date.getUTCFullYear()).padStart(4, '0');

  return `${month}/${day}/${year}`;
}

/** Параметры форматирования даты: таймзона нужна только тестам. */
export interface FormatNoteDateOptions {
  readonly timeZone?: string;
}

/**
 * `updated_at` → дата в локали `en-US` (AC2).
 *
 * Никогда не бросает и никогда не возвращает пустую строку: непарсящийся
 * инстант даёт «date unknown», отсутствие `Intl` — `MM/DD/YYYY`. Пустая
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

  const formatter = getDateFormatter(options.timeZone);

  if (formatter === null) {
    return formatNoteDateFallback(instant);
  }

  try {
    return formatter.format(instant);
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
  return COPY.notes.placeholder(
    formatNoteType(note.type),
    formatNoteDate(note.updatedAt, options),
  );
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
    text: COPY.notes.contentNotLoaded,
  },
  unavailable: {
    testID: 'note-row-content-unavailable',
    text: COPY.notes.contentNotLoadedOffline,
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
 * Пометка синхронизации строки: «конфликт» или «не сохранено» (E6-S6, AC7).
 *
 * `testID` — контракт проверки на устройстве: он различает две разные причины, а
 * не украшает вёрстку. Тон — часть модели, а не JSX: строка не решает, красная
 * пометка или нет, и не ветвится по `problem`.
 */
export interface NoteRowSyncNotice {
  /** `testID` пометки; стабилен, по нему проверяют состояние. */
  readonly testID: string;
  /** Текст пометки; пустым не бывает. */
  readonly text: string;
  /** Тон текста из `shared/ui`: конфликт — внимание, отказ — опасность. */
  readonly tone: 'accent' | 'danger';
}

/**
 * Подписи синхронизации (E6-S6, AC7).
 *
 * Два разных состояния, а не одно: конфликт разрешим действием пользователя, а
 * терминальный отказ — нет (повтора у него не бывает). Текст кода не
 * переводится: `problem.code` — машинный код контракта, и подменять его
 * «понятным» словом значит врать о причине (AD-38).
 */
export const NOTE_ROW_SYNC_NOTICES = {
  conflict: { testID: 'note-row-conflict', text: COPY.notes.conflict, tone: 'accent' },
  unsaved: { testID: 'note-row-unsaved', text: COPY.notes.unsaved, tone: 'danger' },
  deleteBlocked: {
    testID: 'note-delete-blocked',
    text: COPY.notes.deleteBlockedByEditing,
    tone: 'danger',
  },
} as const satisfies Readonly<
  Record<'conflict' | 'unsaved' | 'deleteBlocked', NoteRowSyncNotice>
>;

/**
 * Пометка по публичному состоянию синхронизации (E6-S6, AC7).
 *
 * `null` — показывать нечего: заметка без проблем и команда в очереди не являются
 * проблемой. Конфликт и «не сохранено» приходят из `entities/note`, а решение —
 * здесь, чистой функцией: JSX не ветвится по `problem` (AC7).
 */
export function formatNoteSyncNotice(
  sync: EntitySyncState | null | undefined,
): NoteRowSyncNotice | null {
  if (sync === null || sync === undefined) {
    return null;
  }

  if (sync.kind === 'conflict') {
    return NOTE_ROW_SYNC_NOTICES.conflict;
  }

  if (sync.kind === 'unsaved') {
    if (sync.code === 'NOTE_BUSY') {
      // E11-S6, AC4: удаление занятой заметки — отдельный понятный отказ в
      // строке, а не общее «не сохранено · NOTE_BUSY».
      return NOTE_ROW_SYNC_NOTICES.deleteBlocked;
    }

    // Код может быть неизвестен (после рестарта): тогда честное «не сохранено» без
    // выдуманного кода, а не `UNSUPPORTED` вместо него (AD-38).
    if (sync.code === null) {
      return NOTE_ROW_SYNC_NOTICES.unsaved;
    }

    return {
      ...NOTE_ROW_SYNC_NOTICES.unsaved,
      text: `${NOTE_ROW_SYNC_NOTICES.unsaved.text} · ${sync.code}`,
    };
  }

  return null;
}

/**
 * Готовая строка списка: что показать и какую пометку добавить (AC2).
 *
 * Одна чистая функция на все решения строки, чтобы у неё не было двух источников
 * правды: заголовок описывает контент, `notice` — состояние контента, `syncNotice`
 * — состояние намерения (E6-S6).
 */
export interface NoteRowView {
  /** Первая строка: заголовок либо детерминированный плейсхолдер; не пустая. */
  readonly title: string;
  /** Вторая-третья строка: пометка «контент не загружен» или `null`. */
  readonly notice: NoteRowContentNotice | null;
  /** Пометка синхронизации: конфликт, «не сохранено» или `null` (E6-S6). */
  readonly syncNotice: NoteRowSyncNotice | null;
}

/** Собирает вид строки: заголовок по правилам AD-47 и обе пометки. */
export function formatNoteRow(
  note: Pick<NoteProjection, 'title' | 'type' | 'updatedAt'>,
  contentState: NoteRowContentState,
  options: FormatNoteDateOptions = {},
  sync: EntitySyncState | null = null,
): NoteRowView {
  return {
    title: formatNoteTitle(note, options),
    notice: formatNoteContentNotice(contentState),
    syncNotice: formatNoteSyncNotice(sync),
  };
}

/**
 * Вид карточки сетки: заголовок, превью, пометки, дата (CAP-3, `page-layouts.md`).
 *
 * Отдельная функция, а не ветвления в разметке: рендерера в закреплённом стеке
 * нет, поэтому «что в первой строке», «есть ли превью», «какая пометка» и
 * «какая дата» обязаны проверяться без экрана. Решения те же, что у строки
 * списка (`formatNoteRow`), но с одним отличием: превью не повторяет заголовок.
 * Если заголовка нет, его место занимает первая строка текста, и показывать её
 * второй раз под собой — дубль на карточке, а не «начало текста».
 */
export interface NoteCardView {
  /** Первая строка: заголовок, начало текста или плейсхолдер; не пустая. */
  readonly title: string;
  /** Начало текста под заголовком; `null` — показывать нечего. */
  readonly preview: string | null;
  /** Пометка «контент не загружен»; `null` — контент прочитан. */
  readonly notice: NoteRowContentNotice | null;
  /** Пометка синхронизации: конфликт, «не сохранено» или `null`. */
  readonly syncNotice: NoteRowSyncNotice | null;
  /** Дата изменения: `formatNoteDate(updated_at)`, всегда непустая. */
  readonly date: string;
}

/** Вход карточки: те же источники, что у строки списка (AC2). */
export interface FormatNoteCardInput {
  /** Строка проекции: тип, `updated_at` и запасной `title`. */
  readonly note: Pick<NoteProjection, 'title' | 'type' | 'updatedAt'>;
  /** Заголовок из контентного окна; `undefined` — окно его не знает. */
  readonly title?: string | null;
  /** Начало текста из контентного окна; `undefined` — превью ещё нет. */
  readonly preview?: string;
  /** Состояние контента строки (AC2). */
  readonly contentState: NoteRowContentState;
  /** Публичный снимок синхронизации (E6-S6, AC7). */
  readonly sync?: EntitySyncState | null;
}

/**
 * Собирает вид карточки: заголовок по правилам AD-47, превью, обе пометки и дату.
 *
 * Порядок заголовка — часть контракта (AD-47): заголовок из окна → строка
 * `notes.title` → начало текста → плейсхолдер «тип и дата». Пустой строки не
 * бывает ни на одном входе, включая `title: '   '` и неизвестный тип.
 */
export function formatNoteCard(input: FormatNoteCardInput): NoteCardView {
  const effectiveTitle = input.title === undefined ? input.note.title : input.title;
  const noteTitle = effectiveTitle?.trim() ?? '';
  const body = input.preview?.trim() ?? '';
  const title =
    noteTitle !== ''
      ? noteTitle
      : body !== ''
        ? body
        : formatNotePlaceholder(input.note);

  return {
    title,
    // Заголовок уже показывает начало текста — второй раз его не повторяем.
    preview: noteTitle !== '' && body !== '' ? body : null,
    notice: body === '' ? formatNoteContentNotice(input.contentState) : null,
    syncNotice: formatNoteSyncNotice(input.sync ?? null),
    date: formatNoteDate(input.note.updatedAt),
  };
}

/**
 * Тон чипа типа в карточке (CAP-3, `page-layouts.md`).
 *
 * Значения — роли цвета, а не классы: решение принимает модель, разметка только
 * переводит роль в семантические токены. `accent` — акцентная заливка с текстом
 * `on-accent`; `success-outline` — нейтральная заливка с контуром `success`;
 * `neutral` — запасной вид для типа, которого сборка не знает (AD-38): чип не
 * притворяется ни текстовой заметкой, ни чек-листом.
 */
export type NoteTypeChipTone = 'accent' | 'success-outline' | 'neutral';

/** Решает тон чипа по типу заметки; неизвестный тип не выдаёт себя за известный. */
export function resolveNoteTypeChipTone(type: NoteTypeValue): NoteTypeChipTone {
  if (type === 'TEXT') {
    return 'accent';
  }

  if (type === 'CHECKLIST') {
    return 'success-outline';
  }

  return 'neutral';
}

/**
 * Входы разрешения состояния строки (E3H-S2, AC1).
 *
 * Заголовок сюда не входит. `notes.title` пишет контентный слой с дебаунсом и
 * может отставать от снимка или пережить вытеснение (AD-26, AD-55). Пустой
 * title при живом снимке — плейсхолдер `formatNotePlaceholder`, а не `missing`.
 */
export interface ResolveNoteRowContentStateInput {
  /**
   * Контент помечен недоступным для текущей generation (AD-55).
   *
   * Сильнее снимка: после вытеснения или `404` строка `yjs_snapshot` может ещё
   * лежать, но обещать её списку нельзя.
   */
  readonly unavailable: boolean;
  /**
   * В `yjs_snapshot` есть строка `(note_id, generation)`.
   *
   * Факт локальный: функция его не читает и в сеть не ходит (AD-54).
   */
  readonly hasSnapshot: boolean;
}

/**
 * Состояние контента строки (E3H-S2, AC1).
 *
 * Чистое ядро: ни базы, ни сети, ни React. Порядок фиксирован:
 * 1. отметка недоступности — `unavailable`, даже если снимок есть;
 * 2. снимок есть — `loaded` (пометки нет; пустой title рисует плейсхолдер);
 * 3. иначе — `missing`.
 *
 * Непустой `notes.title` без снимка сюда не приходит и `loaded` не доказывает.
 */
export function resolveNoteRowContentState(
  input: ResolveNoteRowContentStateInput,
): NoteRowContentState {
  if (input.unavailable) {
    return 'unavailable';
  }

  if (input.hasSnapshot) {
    return 'loaded';
  }

  return 'missing';
}

/**
 * Решение строки списка до пометки (E3H-S2).
 *
 * Title сюда не входит. Пакет чужого workspace и id, чей снимок ещё не попал
 * в последний ответ, не имеют права дать `missing`: это вспышка ложной пометки.
 */
export interface ResolveNoteListContentStateInput {
  /** Отметка недоступности текущей generation. Сильнее ключа и готовности пакета. */
  readonly unavailable: boolean;
  /** Пакет ключей прочитан и принадлежит именно текущему workspace. */
  readonly packReady: boolean;
  /** Запись снимка ещё не попала в последний пакет этого workspace. */
  readonly pending: boolean;
  /** В готовом пакете есть пара `(noteId, noteGeneration)` этой строки. */
  readonly hasKey: boolean;
}

/** `unavailable`, иначе не `missing`, пока пакет не готов или id в pending, иначе ключ generation. */
export function resolveNoteListContentState(
  input: ResolveNoteListContentStateInput,
): NoteRowContentState {
  if (input.unavailable) {
    return 'unavailable';
  }

  if (!input.packReady || input.pending) {
    return 'loaded';
  }

  return resolveNoteRowContentState({ unavailable: false, hasSnapshot: input.hasKey });
}

/**
 * Готовые пропсы бейджа папки в строке списка (AC3).
 *
 * Бейдж рисуется по данным, а не по решению, принятому в разметке: «есть ли
 * подпись», «каким текстом» и «что прочтёт скринридер» — ответы модели строки,
 * поэтому у компонента нет ни обрезки, ни сборки подписи. Тип объявлен в срезе
 * строки, а решение принимает страница: `entities` не имеет права знать
 * `pages` (AD-50).
 */
export type NoteRowWorkspaceBadge =
  | { readonly visible: false }
  | {
      readonly visible: true;
      /** Подпись бейджа: имя, обрезанное по ширине метки. */
      readonly label: string;
      /** Подпись для скринридера: полное имя, а не обрезанное. */
      readonly accessibilityLabel: string;
      /** Иконка вида метки: папка отличается от типа заметки. */
      readonly icon: IconName;
    };

/** Бейджа нет: строке нечего подписывать (обычный список, папка не в справочнике). */
export const HIDDEN_NOTE_ROW_BADGE: NoteRowWorkspaceBadge = { visible: false };
