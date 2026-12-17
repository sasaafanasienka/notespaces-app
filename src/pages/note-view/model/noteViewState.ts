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
 *    У `CHECKLIST` — вид `checklist`: строки пунктов, своё пустое состояние и те же
 *    полоски предела/read-only (E9-S2, AC1, AC5).
 *
 * `unavailable` сильнее `error` и сильнее наличия документа: причина
 * терминальна, и показывать её как «повторите» значило бы обещать то, чего не
 * будет (AD-55).
 */

import type {
  EditAction,
  NoteEditabilityReason,
  NoteSessionDocumentLimit,
  NoteSessionPhase,
  NoteSessionUnavailableReason,
  RealtimeConnectionStatus,
} from '@/entities/note';
import type { SessionState } from '@/entities/session';
import { COPY } from '@/shared/config';

/**
 * Презентация режима, уже посчитанная чистой моделью entities/note
 * (`describeEditSessionPresentation`). Страница не пересчитывает её сама.
 */
export interface NoteEditViewInput {
  readonly action: EditAction | null;
  readonly pendingText: string | null;
  readonly busyText: string | null;
  readonly raceLostText: string | null;
  readonly refusalText: string | null;
  /** Предупреждение явного офлайн-черновика (E11-S7, AC1). */
  readonly offlineDraftText?: string | null;
  /** Уведомление о копии при занятости/потере права (AC3). */
  readonly leaseLostText?: string | null;
  /** Уведомление о копии при расхождении версии (AC3). */
  readonly versionConflictText?: string | null;
  /** Действие «Open copy» для уведомления о копии. */
  readonly openCopy?: {
    readonly label: string;
    readonly testId: string;
  } | null;
  readonly saveStatus?: {
    readonly text: string;
    readonly testId: string;
    readonly tone: 'muted' | 'danger';
  } | null;
  readonly interactive: boolean;
}

const EMPTY_EDIT_VIEW: NoteEditViewInput = {
  action: null,
  pendingText: null,
  busyText: null,
  raceLostText: null,
  refusalText: null,
  offlineDraftText: null,
  leaseLostText: null,
  versionConflictText: null,
  openCopy: null,
  saveStatus: null,
  interactive: false,
};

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
  connected: COPY.noteView.connection.connected,
  reconnecting: COPY.noteView.connection.reconnecting,
  offline: COPY.noteView.connection.offline,
  'read-only': COPY.noteView.connection.readOnly,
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
  /**
   * Документ открыт, но это чек-лист: строки пунктов вместо тела (E9-S2, AC1).
   *
   * Отдельный вид, а не «read-only `content`»: у чек-листа нет блоков тела, зато
   * есть строки, пустое состояние и свои действия. Полоска предела и полоска
   * read-only при этом те же самые (не второй текст и не второй экран).
   */
  | 'checklist'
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
   * (E4-S3, AC5; E4-S4, AC4; UX-DR5).
   *
   * Признак приходит из снимка сессии (`entities/note`) и посчитан предикатом
   * контентного слоя — страница его не выводит и не переписывает (AD-43, AD-50).
   */
  readonly editable: boolean;
  /**
   * Почему правка выключена (E4-S4, AC1, AC3; UX-DR3, UX-DR4).
   *
   * `SCHEMA_UNSUPPORTED` даёт полоску read-only с текстом из существующего
   * словаря причин; `NOTE_TYPE_UNSUPPORTED` (чек-лист) и `null` — не дают:
   * нативный read-only чек-листа — штатное состояние, а не поломка.
   */
  readonly readOnlyReason: NoteEditabilityReason | null;
  /**
   * `notes.type` открытой заметки (E9-S2, AC1).
   *
   * По нему видно, что документ — чек-лист: тогда экран рисует строки пунктов, а
   * не тело (`body`). Чек-лист не становится «недоделанным `TEXT`»: у него свой
   * вид и свой предикат правки, а `TEXT`-редактор на нём не включается.
   */
  readonly noteType: string;
  /**
   * Почему правка пунктов чек-листа выключена (E9-S2, AC5).
   *
   * `SCHEMA_UNSUPPORTED` даёт ту же полоску read-only, что и `TEXT`-редактор:
   * словарь причин один, второй текст не заводится. Читается только у вида
   * `checklist`.
   */
  readonly checklistReadOnlyReason: NoteEditabilityReason | null;
  /**
   * В теле есть хотя бы один блок.
   *
   * Нужен только для пустого состояния: в правке пустой документ — это пустой
   * параграф с курсором, в read-only — надпись «Заметка пуста» (UX-DR4, UX-DR5).
   */
  readonly hasBlocks: boolean;
  /**
   * Код коллизии входящего апдейта; `null` — коллизии нет (E10-S4, AC4).
   *
   * Причина пришла из снимка сессии (`entities/note`), а текст для неё даёт
   * словарь этого модуля (`describeChecklistCollision`): страница не пишет
   * литерал и не выдумывает второй текст. Читается только у вида `checklist`.
   */
  readonly checklistCollisionCode: string | null;
  /**
   * Презентация режима 2.0.0 (E11-S2; AD-56–AD-58).
   *
   * Необязательна для старых тестов: отсутствие — исходный просмотр.
   */
  readonly edit?: NoteEditViewInput;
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
   * Текст полоски «правка выключена: схема не поддерживается»; `null` — полоски нет.
   *
   * Текст не заводится заново: он берётся из того же словаря причин, что и
   * `unavailable` (UX-DR3). Экран не меняется на второй, кнопки повтора нет:
   * заметка открыта на чтение, и она читается (AD-55).
   */
  readonly readOnlyText: string | null;
  /**
   * Текст причины коллизии входящего апдейта; `null` — коллизии нет (E10-S4, AC4).
   *
   * Живёт только у вида `checklist`: это не поломка схемы и не предел документа, а
   * приостановленная совместная правка. Текст приходит из словаря причины этого
   * модуля (`describeChecklistCollision`), а не из литерала в разметке; полоса у
   * него своя — `note-view-checklist-collision`, поэтому `readOnlyText` не
   * подменяется.
   */
  readonly checklistCollisionText: string | null;
  /**
   * Показывать ли надпись «Заметка пуста» (UX-DR4, UX-DR5).
   *
   * Пустой документ в правке — не надпись, а пустой параграф с курсором внутри
   * редактора: надпись стояла бы поверх области ввода и читалась бы как «писать
   * некуда». В нативном read-only надпись остаётся единственным объяснением
   * пустого экрана (E4-S3, AC5).
   */
  readonly showEmptyNote: boolean;
  /**
   * Действие режима в шапке: `Edit`/`Done`/pending или `null` в техническом
   * read-only и вне открытого документа (E11-S2; UX-DR2).
   */
  readonly editAction: EditAction | null;
  /** Статус ожидания права под шапкой; `null` — ожидания нет. */
  readonly editPendingText: string | null;
  /** Статус занятости под шапкой; `null` — занятости нет или показана гонка. */
  readonly editBusyText: string | null;
  /** Уведомление проигравшего гонку; `null` — гонки не было. */
  readonly editRaceLostText: string | null;
  /** Типизированный отказ acquire/иной причины, не маскируемый под busy. */
  readonly editRefusalText: string | null;
  /** Предупреждение явного офлайн-черновика (E11-S7, AC1). */
  readonly offlineDraftText: string | null;
  /** Уведомление о копии при занятости/потере права (E11-S7, AC3). */
  readonly leaseLostText: string | null;
  /** Уведомление о копии при расхождении версии (E11-S7, AC3). */
  readonly versionConflictText: string | null;
  /** Действие «Open copy»; `null` — уведомления о копии нет. */
  readonly openCopy: {
    readonly label: string;
    readonly testId: string;
  } | null;
  /** Честный статус сохранения (S4); `null` — в просмотре не показывается. */
  readonly editSaveStatus: {
    readonly text: string;
    readonly testId: string;
    readonly tone: 'muted' | 'danger';
  } | null;
  /** Монтировать ли редактор `TEXT` (только режим `editing`). */
  readonly showEditor: boolean;
  /** Рендерить ли редакторские контролы чек-листа (только режим `editing`). */
  readonly showChecklistControls: boolean;
}

/** Подписи причин «контент не загружен» (AC2, UX-DR2). */
const UNAVAILABLE_REASON_TEXT: Readonly<Record<NoteSessionUnavailableReason, string>> = {
  NOT_FOUND: COPY.noteView.unavailable.notFound,
  CONFLICT: COPY.noteView.unavailable.conflict,
  SCHEMA_UNSUPPORTED: COPY.noteView.unavailable.schemaUnsupported,
  DOCUMENT_SCHEMA_INVALID: COPY.noteView.unavailable.documentSchemaInvalid,
  TYPE_MISMATCH: COPY.noteView.unavailable.typeMismatch,
  GENERATION_MISMATCH: COPY.noteView.unavailable.generationMismatch,
  CONTENT_TOO_LARGE: COPY.noteView.unavailable.contentTooLarge,
  INVALID_CONTENT_BODY: COPY.noteView.unavailable.invalidContentBody,
  EVICTED: COPY.noteView.unavailable.evicted,
  NOTE_DELETED: COPY.noteView.unavailable.noteDeleted,
};

/**
 * Тексты причины коллизии входящего апдейта (E10-S4, AC4; AD-38, AD-43).
 *
 * Один словарь на состояние: точный текст у названного кода (дубликат `id`) и
 * общий — у остальных нарушений формы v1. Второй набор на каждый код
 * `CHECKLIST_ERROR_CODES` был бы вторым словарём текстов при одном и том же
 * состоянии экрана, а литерал в JSX — третьим.
 */
export const CHECKLIST_COLLISION_TEXTS = {
  duplicate: COPY.noteView.collisionDuplicate,
  fallback: COPY.noteView.collisionFallback,
} as const;

/**
 * Текст причины коллизии по её коду (E10-S4, AC4).
 *
 * Неизвестный код не маппится в известный (AD-38): он уже назван отказом, и
 * объяснение у него одно — «документ не прошёл проверку формы». Возвращается
 * всегда непустая строка: пустая полоса была бы дырой в вёрстке.
 */
export function describeChecklistCollision(code: string): string {
  return code === 'CHECKLIST_DUPLICATE_ITEM_ID'
    ? CHECKLIST_COLLISION_TEXTS.duplicate
    : CHECKLIST_COLLISION_TEXTS.fallback;
}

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

  return COPY.noteView.documentLimit(formatByteCount(limit.limitBytes), kib);
}

/** Текст отказа по умолчанию: пустая строка в ошибке была бы дырой в вёрстке. */
const DEFAULT_ERROR_TEXT = COPY.errors.noteContentLoad;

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

  const editView = input.edit ?? EMPTY_EDIT_VIEW;
  const editDerived = {
    editAction: editView.action,
    editPendingText: editView.pendingText,
    editBusyText: editView.busyText,
    editRaceLostText: editView.raceLostText,
    editRefusalText: editView.refusalText,
    offlineDraftText: editView.offlineDraftText ?? null,
    leaseLostText: editView.leaseLostText ?? null,
    versionConflictText: editView.versionConflictText ?? null,
    openCopy: editView.openCopy ?? null,
    editSaveStatus: editView.saveStatus ?? null,
    showEditor: input.noteType !== 'CHECKLIST' && editView.interactive,
    showChecklistControls: input.noteType === 'CHECKLIST' && editView.interactive,
  } as const;

  const base = {
    connectionLabel,
    connectionTestID,
    skeletonCount: 0,
    showTitle: false,
    canRetry: false,
    unavailableText: null,
    errorText: null,
    documentLimitText: null,
    readOnlyText: null,
    checklistCollisionText: null,
    showEmptyNote: false,
    editAction: null,
    editPendingText: null,
    editBusyText: null,
    editRaceLostText: null,
    editRefusalText: null,
    offlineDraftText: null,
    leaseLostText: null,
    versionConflictText: null,
    openCopy: null,
    editSaveStatus: null,
    showEditor: false,
    showChecklistControls: false,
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
          ? COPY.noteView.reasonUnknown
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
    // Чек-лист — свой вид (E9-S2, AC1, AC5). Проверка стоит до вида `content`:
    // иначе документ чек-листа попал бы в ветку нативного read-only с пустым
    // телом («Заметка пуста») вместо строк пунктов.
    if (input.noteType === 'CHECKLIST') {
      return {
        ...base,
        ...editDerived,
        kind: 'checklist',
        // Заголовок показывает то же, что и раньше: пустой скрывается (AC3).
        // Правило заголовка чек-листа и его единственный писатель — S4.
        showTitle: input.hasTitle,
        // Предел и read-only — те же полоски, что у `TEXT`: второй не заводится
        // (E3H-S3, AC2; E4-S4, AC1; UX-DR3).
        documentLimitText:
          input.documentLimit === null ? null : describeDocumentLimit(input.documentLimit),
        readOnlyText:
          input.checklistReadOnlyReason === 'SCHEMA_UNSUPPORTED'
            ? describeUnavailableReason('SCHEMA_UNSUPPORTED')
            : null,
        // Коллизия входящего апдейта (E10-S4, AC4): та же полоса read-only, но со
        // своим `testID` и текстом из словаря причины. Вид остаётся `checklist`,
        // строки пунктов — на месте: read-only не значит «пусто».
        checklistCollisionText:
          input.checklistCollisionCode === null
            ? null
            : describeChecklistCollision(input.checklistCollisionCode),
        // «Заметка пуста» — текст тела, а у чек-листа своё состояние
        // «Пунктов пока нет» с действием (AC1): второй пустой экран не нужен.
        showEmptyNote: false,
      };
    }

    return {
      ...base,
      ...editDerived,
      kind: 'content',
      showTitle: input.hasTitle,
      // Предел — полоска внутри уже открытого контента (E3H-S3, AC2): вид,
      // заголовок и тело не меняются, кнопки повтора нет.
      documentLimitText:
        input.documentLimit === null ? null : describeDocumentLimit(input.documentLimit),
      // Read-only по схеме — та же полоска внутри контента (E4-S4, AC1; UX-DR3):
      // текст из существующего словаря причин, второго текста нет. Чек-лист
      // (`NOTE_TYPE_UNSUPPORTED`) полоску не получает: это штатный нативный
      // read-only (UX-DR4).
      readOnlyText:
        input.readOnlyReason === 'SCHEMA_UNSUPPORTED'
          ? describeUnavailableReason('SCHEMA_UNSUPPORTED')
          : null,
      // Пустое тело объясняется по-разному: в правке — пустым параграфом с
      // курсором, в просмотре/read-only — надписью (UX-DR4, UX-DR5; E4-S3, AC5).
      showEmptyNote: !input.hasTitle && !input.hasBlocks && !editDerived.showEditor,
    };
  }

  // `idle` (заметка ещё не активирована) и `loading` — одно и то же для
  // пользователя: контента пока нет, но он читается.
  return { ...base, kind: 'loading', skeletonCount: NOTE_VIEW_MIN_SKELETONS };
}
