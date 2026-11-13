/**
 * Чистое ядро экрана открытой заметки: «сессия + загрузка + соединение → экран»
 * (E3-S6, AC2, AC5; AD-24, AD-33, AD-47, AD-55).
 *
 * Зачем отдельная функция, а не ветвления в JSX. Рендерера в закреплённом
 * стеке нет (инвариант 3), поэтому правило «что именно видит пользователь»
 * обязано жить в функции без React и проверяться на всех комбинациях входов.
 * Заодно экран перестаёт решать одно и то же в трёх местах: раньше порядок
 * проверок легко разъезжался, и офлайн без контента становился «недоступно»
 * вместо «ошибка с повтором».
 *
 * Порядок проверок — часть контракта, а не стиль:
 *
 * 1. `restoring` — сессия ещё не прочитана: показываются скелетоны (их не
 *    меньше восьми), а не экран входа «на мгновение»;
 * 2. сессия не даёт данных (`LOGGED_OUT`, `REJECTED`, неизвестное значение) —
 *    маршрут принадлежит gate, страница ничего не рисует;
 * 3. `unavailable` — терминальное состояние (AC2, E3H-S2): терминальные
 *    `404`/`409`/схема или `EVICTED`, когда скачать нельзя. Повтора нет.
 *    `EVICTED` в `DEGRADED` остаётся этим экраном и не становится `error`;
 * 4. `error` — отказ сети или офлайн без снимка и без `EVICTED`: есть повтор
 *    (`canRetry`). Это не тот же экран, что `unavailable`;
 * 5. `loading` — контента ещё нет и он читается;
 * 6. документ открыт — контент; пустой заголовок скрывается, тело остаётся (AC3).
 *
 * `unavailable` сильнее `error` и сильнее наличия документа: причина
 * терминальна, и показывать её как «повторите» значило бы обещать то, чего не
 * будет (AD-55).
 */

import type {
  NoteSessionDocumentLimit,
  NoteSessionPhase,
  NoteSessionUnavailableReason,
  RealtimeConnectionStatus,
} from '@/entities/note';
import type { SessionState } from '@/entities/session';

/**
 * Минимум скелетонов на первой загрузке (AC2).
 *
 * Восемь — то же число, что у списка: экран без контента не должен выглядеть
 * пустым, и переход «скелетоны → текст» не двигает вёрстку.
 */
export const NOTE_VIEW_MIN_SKELETONS = 8;

/**
 * Подписи четырёх состояний соединения (AC5).
 *
 * Ровно четыре, и каждая — отдельный ответ пользователю: «связь есть»,
 * «связь восстанавливается», «связи нет», «писать нельзя».
 */
export const NOTE_CONNECTION_LABELS = {
  connected: 'Подключено',
  reconnecting: 'Переподключение…',
  offline: 'Нет связи',
  'read-only': 'Только чтение',
} as const satisfies Readonly<Record<RealtimeConnectionStatus, string>>;

/**
 * `testID` четырёх состояний соединения (AC5).
 *
 * По ним `uiautomator dump` отличает состояния на устройстве, поэтому строки
 * подписи и разметки не могут разъехаться: ключи у обоих словарей одни и те же.
 */
export const NOTE_CONNECTION_TEST_IDS = {
  connected: 'note-connection-connected',
  reconnecting: 'note-connection-reconnecting',
  offline: 'note-connection-offline',
  'read-only': 'note-connection-read-only',
} as const satisfies Readonly<Record<RealtimeConnectionStatus, string>>;

/** Состояние экрана: что рисовать (AC2). */
export type NoteViewKind =
  /** Маршрут принадлежит gate: `REJECTED`/`LOGGED_OUT`, страница ничего не рисует. */
  | 'sign-in'
  /** Контента ещё нет: не менее восьми скелетонов. */
  | 'loading'
  /** Документ открыт: заголовок и тело. */
  | 'content'
  /** Отказ с повтором: сеть, `429`/`503`, офлайн без контента. */
  | 'error'
  /** Терминально: контент не загружен, повтора нет. */
  | 'unavailable';

/** Входы решения: ровно то, что экран уже знает (AC2, AC5). */
export interface NoteViewInput {
  /** Холодный старт сессии ещё не закончен. */
  readonly restoring: boolean;
  /** Состояние сессии: `AUTHENTICATED` | `DEGRADED` | `REJECTED` | `LOGGED_OUT`. */
  readonly sessionState: SessionState;
  /** Фаза загрузки открытой заметки. */
  readonly phase: NoteSessionPhase;
  /** Документ открыт (контент можно показывать). */
  readonly hasDocument: boolean;
  /** Заголовок документа непустой (AC3: пустой скрывается). */
  readonly hasTitle: boolean;
  /** Состояние realtime-соединения из движка (AD-33). */
  readonly connection: RealtimeConnectionStatus;
  /** Причина `unavailable`; `null` — недоступности нет. */
  readonly unavailableReason: NoteSessionUnavailableReason | null;
  /** Последний отказ загрузки; `null` — отказов не было. */
  readonly error: string | null;
  /**
   * Причина «документ стал бы слишком большим» (E3H-S3, AC2).
   *
   * `null` — отказа нет. Причина сильнее ошибки загрузки не бывает: документ уже
   * открыт, поэтому вид остаётся `content`, а причина — полоска внутри него.
   */
  readonly documentLimit: NoteSessionDocumentLimit | null;
  /**
   * Правка включена: документ открыт в редакторе, а не в нативном read-only
   * (E4-S3, AC5; UX-DR5).
   *
   * Признак приходит от гейта `entities/note` (`editor !== null`), а не решается
   * страницей: схема и тип заметки — понятие контентного слоя (AD-43, AD-50).
   */
  readonly editable: boolean;
  /**
   * В теле есть хотя бы один блок.
   *
   * Нужен только для пустого состояния: в правке пустой документ — это пустой
   * параграф с курсором, в read-only — надпись «Заметка пуста» (UX-DR4, UX-DR5).
   */
  readonly hasBlocks: boolean;
}

/** Решение экрана: что рисовать и что из этого следует (AC2, AC3, AC5). */
export interface NoteView {
  readonly kind: NoteViewKind;
  /** Подпись индикатора соединения (AC5). */
  readonly connectionLabel: string;
  /** `testID` индикатора соединения (AC5). */
  readonly connectionTestID: string;
  /** Сколько скелетонов показать; для не-загрузочных состояний — 0. */
  readonly skeletonCount: number;
  /** Показывать ли заголовок (AC3). */
  readonly showTitle: boolean;
  /** Есть ли повтор: только у `error` (AC2). */
  readonly canRetry: boolean;
  /** Текст причины для `unavailable`; `null` — состояния нет. */
  readonly unavailableText: string | null;
  /** Текст отказа для `error`; `null` — состояния нет. */
  readonly errorText: string | null;
  /**
   * Текст причины «правка не принята по пределу документа»; `null` — причины нет.
   *
   * Живёт только у вида `content`: предел не отбирает ни заголовок, ни тело и не
   * превращает экран в `unavailable` или `error` (E3H-S3, AC2).
   */
  readonly documentLimitText: string | null;
  /**
   * Показывать ли надпись «Заметка пуста» (UX-DR4, UX-DR5).
   *
   * Пустой документ в правке — не надпись, а пустой параграф с курсором внутри
   * редактора: надпись стояла бы поверх области ввода и читалась бы как «писать
   * некуда». В нативном read-only надпись остаётся единственным объяснением
   * пустого экрана (E4-S3, AC5).
   */
  readonly showEmptyNote: boolean;
}

/** Подписи причин «контент не загружен» (AC2, UX-DR2). */
const UNAVAILABLE_REASON_TEXT: Readonly<Record<NoteSessionUnavailableReason, string>> = {
  NOT_FOUND: 'заметка не найдена на сервере',
  CONFLICT: 'конфликт версии заметки',
  SCHEMA_UNSUPPORTED: 'схема документа не поддерживается этой сборкой',
  DOCUMENT_SCHEMA_INVALID: 'документ не прошёл проверку схемы',
  TYPE_MISMATCH: 'тип заметки не совпадает с документом',
  GENERATION_MISMATCH: 'поколение заметки устарело',
  CONTENT_TOO_LARGE: 'заметка больше допустимого размера',
  INVALID_CONTENT_BODY: 'сервер вернул некорректный контент',
  EVICTED: 'контент вытеснен с устройства по бюджету',
  NOTE_DELETED: 'заметка удалена на сервере',
};

/** Причина недоступности человеческим языком; неизвестная — без подстановки. */
export function describeUnavailableReason(reason: NoteSessionUnavailableReason): string {
  return UNAVAILABLE_REASON_TEXT[reason];
}

/**
 * Байты с разделением разрядов: `524 288` (неразрывный пробел).
 *
 * Число приходит из контракта (`PROTOCOL_LIMITS.maxEncodedDocumentBytes` через
 * `limitBytes` отказа), поэтому второй константы лимита в странице нет — только
 * форматирование значения (E3H-S3, AC1, AC2).
 */
export function formatByteCount(bytes: number): string {
  return String(Math.max(0, Math.trunc(bytes))).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
}

/**
 * Текст причины предела документа (E3H-S3, AC2).
 *
 * Пользователь остаётся на тексте заметки: правка не принята, документ стал бы
 * больше предела. Ни кнопки, ни второго экрана, ни обещания повтора.
 */
export function describeDocumentLimit(limit: NoteSessionDocumentLimit): string {
  const kib = Math.round(limit.limitBytes / 1024);

  return `Правка не принята: документ превысил бы предел ${formatByteCount(limit.limitBytes)} байт (${String(kib)} КиБ)`;
}

/** Текст отказа по умолчанию: пустая строка в ошибке была бы дырой в вёрстке. */
const DEFAULT_ERROR_TEXT = 'Не удалось загрузить контент заметки';

/** Сессия, в которой приложение показывает данные (AD-36). */
function isSessionUsable(state: SessionState): boolean {
  return state === 'AUTHENTICATED' || state === 'DEGRADED';
}

/**
 * Решает, какой экран показать (AC2, AC3, AC5).
 *
 * Функция тотальная: любое неизвестное значение сессии трактуется как «нужен
 * вход» (AD-38), любое неизвестное состояние соединения — как `offline`, а не
 * как «всё хорошо»: показывать «Подключено» без доказательства связи нельзя.
 */
export function resolveNoteView(input: NoteViewInput): NoteView {
  const connectionLabel = NOTE_CONNECTION_LABELS[input.connection] ?? NOTE_CONNECTION_LABELS.offline;
  const connectionTestID =
    NOTE_CONNECTION_TEST_IDS[input.connection] ?? NOTE_CONNECTION_TEST_IDS.offline;

  const base = {
    connectionLabel,
    connectionTestID,
    skeletonCount: 0,
    showTitle: false,
    canRetry: false,
    unavailableText: null,
    errorText: null,
    documentLimitText: null,
    showEmptyNote: false,
  } as const;

  if (input.restoring) {
    return { ...base, kind: 'loading', skeletonCount: NOTE_VIEW_MIN_SKELETONS };
  }

  if (!isSessionUsable(input.sessionState)) {
    return { ...base, kind: 'sign-in' };
  }

  if (input.phase === 'unavailable') {
    return {
      ...base,
      kind: 'unavailable',
      // Причина может отсутствовать только у повреждённого состояния: текст
      // «контент не загружен» остаётся честным и без неё.
      unavailableText:
        input.unavailableReason === null
          ? 'причина неизвестна'
          : describeUnavailableReason(input.unavailableReason),
    };
  }

  if (input.phase === 'error') {
    return {
      ...base,
      kind: 'error',
      canRetry: true,
      errorText:
        input.error === null || input.error.trim() === '' ? DEFAULT_ERROR_TEXT : input.error,
    };
  }

  if (input.phase === 'ready' && input.hasDocument) {
    return {
      ...base,
      kind: 'content',
      showTitle: input.hasTitle,
      // Предел — полоска внутри уже открытого контента (E3H-S3, AC2): вид,
      // заголовок и тело не меняются, кнопки повтора нет.
      documentLimitText:
        input.documentLimit === null ? null : describeDocumentLimit(input.documentLimit),
      // Пустое тело объясняется по-разному: в правке — пустым параграфом с
      // курсором, в read-only — надписью (UX-DR4, UX-DR5; E4-S3, AC5).
      showEmptyNote: !input.hasTitle && !input.hasBlocks && !input.editable,
    };
  }

  // `idle` (заметка ещё не активирована) и `loading` — одно и то же для
  // пользователя: контента пока нет, но он читается.
  return { ...base, kind: 'loading', skeletonCount: NOTE_VIEW_MIN_SKELETONS };
}
