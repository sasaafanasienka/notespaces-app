/**
 * Чистое ядро экрана списка: «состояние сессии + состояние списка → экран» (AC3).
 *
 * Зачем отдельный модуль, а не ветвления в JSX. Рендерера в закреплённом стеке
 * нет (инвариант 3 эпика 2), поэтому правило «`DEGRADED` не уводит на вход, а
 * `REJECTED` уводит» обязано жить в функции без React и проверяться без рендера.
 * Заодно экран перестаёт решать одно и то же в трёх местах: раньше порядок
 * проверок был размазан по `NotesListPage`, и `DEGRADED` с пустым списком легко
 * становился «ошибкой с уходом на вход».
 *
 * Что здесь важно:
 * - **`DEGRADED` — рабочий экран.** Сессия без обновлённого access-токена
 *   читает локальные данные (AD-36): список остаётся, сверху баннер «нет связи,
 *   доступно только прочитанное», и никакого маршрута на вход.
 * - **`REJECTED` — не пустой список.** Сервер отказал в сессии: экран входа —
 *   единственный корректный ответ (AD-36, UX-DR3). Показывать «заметок нет» в
 *   этом состоянии значит врать про данные, которые просто нельзя прочитать.
 * - **`restoring` — раньше сессии.** Пока vault не прочитан, состояние сессии
 *   ещё не решение о маршруте: показываются скелетоны (их не меньше восьми), а
 *   не экран входа «на мгновение».
 * - **`empty` — не ошибка.** Пустой личный workspace — легальное состояние
 *   нового аккаунта (AC3), у него нет кнопки повтора.
 */

import type {
  NoteProjection,
  NoteSyncConflictState,
  NoteSyncState,
  NotesListFailureKind,
  NotesListMode,
  NotesListStatus,
} from '@/entities/note';
import type { SessionState } from '@/entities/session';
import type { PersonalWorkspaceStatus } from '@/entities/workspace';
import { COPY } from '@/shared/config';
import type { ConflictSheetConflict } from '@/widgets/conflict-sheet';

import type { NotesFolderKind, NotesFolderState } from './folderRoute';

/**
 * Минимум скелетонов на первой загрузке (AC3).
 *
 * Восемь — не «примерно»: экран обязан показать не меньше восьми заглушек той же
 * формы, что и строка, чтобы переход к данным не двигал вёрстку и чтобы пустой
 * кадр нельзя было принять за «заметок нет».
 */
export const NOTES_LIST_MIN_SKELETONS = 8;

/**
 * Заголовок экрана «нужен перезапуск» (E3H-S4, AC2).
 *
 * Имя файла базы новее этой сборки: файл не трогаем и не откатываем, а просим
 * перезапустить процесс — только он начнёт с чистого модуля.
 */
export const NOTES_LIST_RESTART_TITLE = COPY.notes.restartTitle;

/**
 * Текст экрана «нужен перезапуск» (E3H-S4, AC2).
 *
 * Прямо говорит, что нужен перезапуск процесса, и не оставляет иллюзии повтора:
 * кнопки повтора у этого вида нет. Технические `schemaVersion`/`supportedVersion`
 * в текст не попадают — пользователю они ничего не дают, а диагностику на экран
 * не выносим (AD-39).
 */
export const NOTES_LIST_RESTART_MESSAGE = COPY.notes.restartMessage;

/** Что именно видит пользователь (AC3). */
export type NotesListScreenKind =
  /** Читается vault на холодном старте: скелетоны, не экран входа. */
  | 'restoring'
  /** `LOGGED_OUT`/`REJECTED`: маршрут принадлежит gate, страница ничего не рисует. */
  | 'sign-in'
  /** Workspace резолвится или читается первая страница: не менее 8 скелетонов. */
  | 'loading'
  /** Личных workspace нет или их несколько: повтор не поможет. */
  | 'workspace-missing'
  /** Workspace не определён из-за отказа сети/контракта: есть повтор. */
  | 'workspace-error'
  /** Workspace пуст: легальное состояние, не ошибка. */
  | 'empty'
  /** Первая страница не прочиталась: сообщение и повтор. */
  | 'error'
  /**
   * Корзина пуста: легальное состояние, не ошибка (E6-S8, AC6).
   *
   * Отдельный вид, а не `empty`: у корзины свой текст и свой `testID`
   * (`notes-trash-empty`), и путать «заметок нет» с «удалённого нет» нельзя.
   */
  | 'trash-empty'
  /** В корзине есть `TOMBSTONED`: список с `purgeAfter` и «Восстановить». */
  | 'trash-list'
  /**
   * База новее приложения: нужен перезапуск, повтора нет (E3H-S4, AC2).
   *
   * Отдельный вид, а не `error` с другим текстом: у `error` есть рабочая кнопка
   * повтора, и оставить её здесь значило бы обещать то, чего не будет.
   */
  | 'restart-required'
  /** Данные на экране. */
  | 'list';

/** Входы решения: ровно то, что экран уже знает (AC3). */
export interface NotesListScreenInput {
  /** Холодный старт ещё не закончен (`SessionView.restoring`). */
  readonly restoring: boolean;
  /** Состояние сессии: `AUTHENTICATED` | `DEGRADED` | `REJECTED` | `LOGGED_OUT`. */
  readonly sessionState: SessionState;
  /** Состояние резолва личного workspace (AC5 из E2-S3). */
  readonly workspaceStatus: PersonalWorkspaceStatus;
  /** Состояние чтения списка (AC6 из E1-S6). */
  readonly listStatus: NotesListStatus;
  /**
   * Вид отказа чтения (E3H-S4, AC2); `null`/отсутствие — повторяемый.
   *
   * Смотрится только при `listStatus === 'error'`: у успешного чтения вида
   * отказа нет, и подставлять его туда незачем.
   */
  readonly listFailureKind?: NotesListFailureKind | null;
  /**
   * Режим экрана: обычный список или корзина (E6-S8, AC6).
   *
   * `trash` — тот же экран и та же сессия, другая выборка: корзина читается из
   * SQLite, поэтому недоступная сеть не превращает её в ошибку.
   */
  readonly mode?: NotesListMode;
  /**
   * Состояние папки из справочника (`resolveFolderState`).
   *
   * Отсутствие — то же, что `unknown`: судить нечем, поведение прежнее. `gone`
   * не заводит новый вид экрана — это надстройка над `workspace-missing`
   * (AC1, AC2).
   */
  readonly folderState?: NotesFolderState;
}

/** Решение экрана: что рисовать и что из этого следует (AC3, AC4). */
export interface NotesListScreen {
  readonly kind: NotesListScreenKind;
  /** Сколько скелетонов поставить; для не-загрузочных состояний — 0. */
  readonly skeletonCount: number;
  /** Показывать ли баннер «нет связи, доступно только прочитанное» (AC3). */
  readonly showDegradedBanner: boolean;
  /** Доступен ли явный выход: только `AUTHENTICATED`/`DEGRADED` (AC4). */
  readonly showSignOut: boolean;
  /** Нужен ли повтор: у `error` и `workspace-error` он есть (AC3). */
  readonly canRetry: boolean;
  /**
   * Папка `gone`, а не просто неизвестная (AC1, AC2).
   *
   * Отдельный флаг, а не новый вид: экран тот же `workspace-missing` (у папки нет
   * списка, который можно показать), но текст и действие другие — причина и
   * возврат к списку областей вместо повтора.
   */
  readonly folderGone: boolean;
}

/**
 * Сессия, в которой приложение показывает данные (AD-36).
 *
 * `DEGRADED` здесь намеренно: офлайн-чтение разрешено, запрещена только выгрузка.
 */
function isSessionUsable(state: SessionState): boolean {
  return state === 'AUTHENTICATED' || state === 'DEGRADED';
}

/**
 * Решает, какой экран показать (AC3).
 *
 * Порядок проверок — часть контракта, а не стиль:
 * 1. `restoring` — сессия ещё не прочитана, решать нечего;
 * 2. сессия не даёт данных (`LOGGED_OUT`, `REJECTED`, а также неизвестное
 *    значение) — вход, без баннера и без выхода (AC4: в `REJECTED` экран уже на
 *    входе);
 * 3. корзина — до области: её данные локальные, и `workspaceStatus` к ней
 *    отношения не имеет (E6-S8, AC6);
 * 4. workspace: `missing` → без повтора, `error` → с повтором, остальное —
 *    загрузка;
 * 5. список: `loading` → скелетоны, `empty` → пустое состояние, `error` →
 *    сообщение и повтор (а при виде отказа `restart-required` — текст про
 *    перезапуск без повтора, E3H-S4 AC2), `ready` → список.
 *
 * Неизвестное состояние сессии трактуется как «нужен вход»: типизированный
 * `Unsupported` (AD-38) не должен превращаться в показ данных без сессии.
 */
export function resolveNotesListScreen(input: NotesListScreenInput): NotesListScreen {
  if (input.restoring) {
    return {
      kind: 'restoring',
      skeletonCount: NOTES_LIST_MIN_SKELETONS,
      showDegradedBanner: false,
      showSignOut: false,
      canRetry: false,
      folderGone: false,
    };
  }

  if (!isSessionUsable(input.sessionState)) {
    return {
      kind: 'sign-in',
      skeletonCount: 0,
      showDegradedBanner: false,
      showSignOut: false,
      canRetry: false,
      folderGone: false,
    };
  }

  const degraded = input.sessionState === 'DEGRADED';
  const base = {
    skeletonCount: 0,
    showDegradedBanner: degraded,
    showSignOut: true,
    folderGone: false,
  };

  /*
   * Корзина (E6-S8, AC6) решается до области: данные локальные, сеть и резолв
   * workspace к ней отношения не имеют. Поэтому `workspace-missing` здесь не
   * показывается вовсе — иначе корзина не открылась бы в `DEGRADED` с пустой
   * проекцией, хотя читать ей нужно только SQLite.
   */
  if (input.mode === 'trash') {
    if (input.listStatus === 'loading') {
      return {
        ...base,
        kind: 'loading',
        skeletonCount: NOTES_LIST_MIN_SKELETONS,
        canRetry: false,
      };
    }

    if (input.listStatus === 'empty') {
      return { ...base, kind: 'trash-empty', canRetry: false };
    }

    if (input.listStatus === 'error') {
      if (input.listFailureKind === 'restart-required') {
        return { ...base, kind: 'restart-required', canRetry: false };
      }

      return { ...base, kind: 'error', canRetry: true };
    }

    return { ...base, kind: 'trash-list', canRetry: false };
  }

  /*
   * Мёртвая папка (AC1, AC2): справочник прочитан и папка в нём не `READY`.
   * Проверка стоит до области и списка: список мёртвой папки читается локально,
   * но показывать «заметок нет» вместо причины значило бы скрыть, что папки
   * больше нет, а создание в ней уже отменено. Вид экрана не новый —
   * `workspace-missing` с флагом: списка, который можно показать, у папки нет.
   */
  if (input.folderState === 'gone') {
    return { ...base, kind: 'workspace-missing', canRetry: false, folderGone: true };
  }

  if (input.workspaceStatus === 'missing') {
    return { ...base, kind: 'workspace-missing', canRetry: false };
  }

  if (input.workspaceStatus === 'error') {
    return { ...base, kind: 'workspace-error', canRetry: true };
  }

  if (input.workspaceStatus === 'resolving' || input.listStatus === 'loading') {
    return {
      ...base,
      kind: 'loading',
      skeletonCount: NOTES_LIST_MIN_SKELETONS,
      canRetry: false,
    };
  }

  if (input.listStatus === 'empty') {
    return { ...base, kind: 'empty', canRetry: false };
  }

  if (input.listStatus === 'error') {
    // Терминальный отказ: текст про перезапуск и никакого повтора (E3H-S4, AC2).
    if (input.listFailureKind === 'restart-required') {
      return { ...base, kind: 'restart-required', canRetry: false };
    }

    return { ...base, kind: 'error', canRetry: true };
  }

  return { ...base, kind: 'list', canRetry: false };
}

/**
 * Держать ли скелетоны, пока локальный hydrate preview первой страницы не готов.
 *
 * Только `list` + уже готовый экран note-rows: trash без gate, сеть не ждём.
 * Пока `localHydrateReady === false` — те же скелетоны, что на первой загрузке
 * (`NOTES_LIST_MIN_SKELETONS`), без title-only flash.
 */
export function shouldHoldNotesListForLocalHydrate(input: {
  readonly mode: NotesListMode;
  readonly screenKind: NotesListScreenKind;
  readonly localHydrateReady: boolean;
}): boolean {
  return (
    input.mode === 'list' &&
    input.screenKind === 'list' &&
    !input.localHydrateReady
  );
}

/**
 * Элемент FlashList: заметка либо скелетон.
 *
 * Один тип на оба случая нужен, чтобы список оставался смонтированным при
 * переходе «скелетоны → данные».
 */
export type NotesListFlashItem =
  | {
      readonly kind: 'note';
      readonly id: string;
      readonly note: NoteProjection;
      /** Черновик из outbox: у него нет версии, удалять нечего (E6-S8, AC1). */
      readonly draft: boolean;
    }
  | { readonly kind: 'skeleton'; readonly id: string };

/** Скелетоны с стабильными id для FlashList. */
export function createNotesListSkeletonItems(
  count: number,
  prefix: string,
): readonly NotesListFlashItem[] {
  return Array.from({ length: count }, (_, index) => ({
    kind: 'skeleton' as const,
    id: `${prefix}-skeleton-${index + 1}`,
  }));
}

/** Вход сборки `data` списка (loading / hydrate-gate / note-rows). */
export interface ResolveNotesListFlashItemsInput {
  readonly screenKind: NotesListScreenKind;
  /** Счётчик скелетонов из `resolveNotesListScreen` (loading/restoring). */
  readonly skeletonCount: number;
  readonly holdForLocalHydrate: boolean;
  readonly mode: NotesListMode;
  readonly drafts: readonly NoteProjection[];
  readonly rows: readonly NoteProjection[];
  readonly loadingMore: boolean;
  /** Сколько скелетонов в хвосте при догрузке. */
  readonly loadMoreSkeletonCount: number;
}

/**
 * Собирает `data` FlashList: hold/loading → скелетоны, иначе note-rows (+ хвост).
 *
 * `holdForLocalHydrate` важнее готового `list`: пока hydrate первой страницы не
 * готов — только `NOTES_LIST_MIN_SKELETONS`, без title-only flash.
 */
export function resolveNotesListFlashItems(
  input: ResolveNotesListFlashItemsInput,
): readonly NotesListFlashItem[] {
  if (
    input.screenKind === 'loading' ||
    input.screenKind === 'restoring' ||
    input.holdForLocalHydrate
  ) {
    return createNotesListSkeletonItems(
      input.holdForLocalHydrate ? NOTES_LIST_MIN_SKELETONS : input.skeletonCount,
      'first',
    );
  }

  const draftRows = input.mode === 'list' ? input.drafts : [];
  const draftIds = new Set(draftRows.map((draft) => draft.id));
  const noteRows = input.mode === 'list' ? [...draftRows, ...input.rows] : input.rows;
  const notes = noteRows.map<NotesListFlashItem>((note) => ({
    kind: 'note',
    id: note.id,
    note,
    draft: draftIds.has(note.id),
  }));

  if (!input.loadingMore) {
    return notes;
  }

  return [
    ...notes,
    ...createNotesListSkeletonItems(input.loadMoreSkeletonCount, 'more'),
  ];
}

/*
 * Папка на экране списка (AD-24, AD-25, AD-41, AD-50).
 *
 * Решения принимаются здесь, а не в JSX: рендерера в стеке нет, поэтому «что
 * подписать в шапке» обязано проверяться без экрана. Порядок состояний
 * `resolveNotesListScreen` этой секцией не трогается: подпись папки — не новое
 * состояние экрана, а данные, которые он показывает поверх существующих.
 */

/**
 * Подписи вида папки (AC1, AC2).
 *
 * Имя папки приходит из справочника папок в SQLite (`useWorkspaceDirectory`,
 * миграция v8); параметр маршрута — запасной вариант для холодного перехода.
 * Если известно только вид (корень `/` — личная папка), подпись называет вид, а
 * не выдуманное имя.
 */
export const NOTES_LIST_FOLDER_TEXTS = {
  personal: COPY.notes.personal,
  shared: COPY.notes.shared,
} as const;

/**
 * Что показывает бейдж папки в шапке списка (AC1–AC3).
 *
 * Размеченное объединение, а не два `null`-поля: `visible: false` означает, что
 * рисовать нечего, и в этой ветке подписи нет вовсе — разметка не решает, что
 * подставить вместо пустой строки.
 */
export type NotesFolderBadgeView =
  | {
      readonly visible: false;
      readonly label: null;
    }
  | {
      readonly visible: true;
      readonly label: string;
      /**
       * Подпись для скринридера (AC4).
       *
       * Есть всегда, когда бейдж нарисован: сама метка — короткое имя или вид, и
       * без слова «папка» незрячему неоткуда узнать, что это шапка папки.
       */
      readonly accessibilityLabel: string;
    };

/**
 * Решает, что подписать в шапке (AC1–AC4).
 *
 * Порядок проверок — часть контракта:
 * 1. имя из справочника → оно: это последнее прочитанное имя папки (AD-24);
 * 2. иначе имя из параметра маршрута → оно: ссылка и переход из списка умеют
 *    принести имя до чтения справочника;
 * 3. иначе вид известен (справочник важнее параметра маршрута; у корня `/` —
 *    личная папка) → подпись вида;
 * 4. иначе бейджа нет: папка маршрута без имени и без вида честно не
 *    подписывается, а не называется «Общая» наугад (AC3).
 *
 * Вид из справочника идёт первым: он переживает холодный старт, а `?kind=`
 * приходит из ссылки и служит подсказкой до его чтения. Имя для бейджа берётся
 * даже у `gone`-папки: шапка называет ту папку, в которую пользователь уже
 * вошёл, а причина её состояния — отдельный текст экрана.
 */
export function resolveNotesFolderBadge(input: {
  readonly directoryName: string | null;
  readonly routeName: string | null;
  /** Вид из справочника папок; `null`/отсутствие — справочник вида не дал. */
  readonly directoryKind?: NotesFolderKind | null;
  readonly kind: NotesFolderKind | null;
}): NotesFolderBadgeView {
  const name = input.directoryName ?? input.routeName;

  if (name !== null) {
    return { visible: true, label: name, accessibilityLabel: COPY.notes.folderA11y(name) };
  }

  const kind = input.directoryKind ?? input.kind;

  if (kind === 'PERSONAL') {
    return {
      visible: true,
      label: NOTES_LIST_FOLDER_TEXTS.personal,
      accessibilityLabel: COPY.notes.folderA11y(NOTES_LIST_FOLDER_TEXTS.personal),
    };
  }

  if (kind === 'SHARED') {
    return {
      visible: true,
      label: NOTES_LIST_FOLDER_TEXTS.shared,
      accessibilityLabel: COPY.notes.folderA11y(NOTES_LIST_FOLDER_TEXTS.shared),
    };
  }

  return { visible: false, label: null };
}

/*
 * Конфликты и «не сохранено» на экране списка (E6-S6; AD-31, AD-41, AD-50).
 *
 * Решения принимаются здесь, а не в JSX, потому что рендерера в стеке нет: какое
 * нажатие по строке открывает лист, какой лист виден и что из публичного снимка
 * `entities/note` попадает в срез `widgets`, проверяется без рендера. Ни одного
 * импорта `shared/lib`: страница работает только с публичными API сущностей и
 * виджета (AD-50).
 */

/** Что делает нажатие по строке списка (AC7). */
export type NotesListRowPress = 'open-sheet' | 'open-note';

/**
 * Решает, открыть лист конфликта или заметку (AC7).
 *
 * Конфликт — единственный случай, когда нажатие ведёт не в заметку: отправлять
 * пользователя читать заметку, не сказав, что его изменение не сохранено, значит
 * скрыть от него решение. Отказ (`unsaved`) и очередь — не повод менять навигацию:
 * заметка открывается, а пометка остаётся в строке.
 */
export function resolveRowPress(sync: NoteSyncState | undefined): NotesListRowPress {
  return sync?.kind === 'conflict' ? 'open-sheet' : 'open-note';
}

/** Что рисует экран: лист конфликта или ничего (AC6). */
export interface NotesListConflictSheet {
  /** Виден ли лист. */
  readonly visible: boolean;
  /** Конфликт, который показывает лист; `null` — лист скрыт. */
  readonly conflict: NoteSyncConflictState | null;
}

/** Вход решения о листе: снимок синхронизации и открытая сущность. */
export interface NotesListConflictSheetInput {
  /** Снимок из `entities/note`; пустая карта — конфликтов нет. */
  readonly states: ReadonlyMap<string, NoteSyncState>;
  /** Какая сущность открыта в листе; `null` — лист закрыт. */
  readonly openEntityId: string | null;
}

/**
 * Решает, показывать ли лист (AC6).
 *
 * Лист живёт ровно столько, сколько у сущности есть конфликт: если команду успели
 * разрешить другим путём (или её строку забрал purge), лист закрывается сам, а не
 * показывает устаревший конфликт. Закрытие — это `openEntityId = null`: оно не
 * трогает ни снимок, ни `PARKED` (AC6), поэтому решение остаётся чистым.
 */
export function resolveConflictSheet(
  input: NotesListConflictSheetInput,
): NotesListConflictSheet {
  if (input.openEntityId === null) {
    return { visible: false, conflict: null };
  }

  const state = input.states.get(input.openEntityId);

  if (state === undefined || state.kind !== 'conflict') {
    return { visible: false, conflict: null };
  }

  return { visible: true, conflict: state };
}

/**
 * Переводит публичный снимок конфликта в вход листа (AC6).
 *
 * Единственное место, где снимок `entities/note` превращается в пропсы виджета:
 * страница не собирает поля листа руками, а лист не знает про `commandId` и
 * `resolution`. Испорченный конфликт (`conflict === null`) остаётся видимым: лист
 * показывает причину, а не молчание.
 */
export function toConflictSheetConflict(
  state: NoteSyncConflictState,
): ConflictSheetConflict {
  return {
    entityId: state.entityId,
    currentVersion: state.conflict === null ? null : state.conflict.currentVersion,
    fields: state.conflict === null ? [] : state.conflict.fields,
    resolvable: state.resolution.resolvable,
    blockedReason: state.resolution.resolvable ? null : state.resolution.reason,
  };
}

/*
 * Индикатор прогона синхронизации (E6-S7, AC3).
 *
 * Чистая модель, а не ветвление в JSX: рендерера в стеке нет, а текст индикатора
 * обязан быть проверяемым без него. Вход — публичный снимок `entities/note`
 * (счётчик прогонов, исход последнего, код отказа); ни `payload`, ни текста
 * заметки в нём нет и быть не может (AD-39).
 */

/** Что показывает индикатор. */
export interface NotesSyncStatusView {
  /** Готовая подпись рядом с жестом. */
  readonly label: string;
  /** Тон подписи: обычный или предупреждающий. */
  readonly tone: 'muted' | 'danger';
  /** Подпись кнопки жеста. */
  readonly actionLabel: string;
  /** Доступен ли жест: во время прогона второй не нужен (AD-30). */
  readonly canSync: boolean;
}

/** Вход индикатора: только то, что разрешено печатать (AD-39). */
export interface NotesSyncStatusInput {
  /** Идёт ли прогон сейчас. */
  readonly running: boolean;
  /** Сколько прогонов завершено. */
  readonly runs: number;
  /** Исход последнего прогона; `null` — прогонов не было. */
  readonly lastOutcome: 'completed' | 'skipped' | 'discarded' | 'failed' | null;
  /** Причина пропуска последнего прогона. */
  readonly lastSkip: 'no-principal' | 'not-authenticated' | null;
  /** Код отказа последнего прогона. */
  readonly lastFailureCode: string | null;
}

/**
 * Решает, что видит пользователь.
 *
 * Порядок проверок — от «сейчас» к «когда-то»: идущий прогон важнее прошлого
 * исхода, а прошлый отказ важнее числа завершённых прогонов. Отказ показывается
 * кодом, а не сообщением: сообщение может нести `detail` ответа (AD-39).
 */
export function formatNotesSyncStatus(input: NotesSyncStatusInput): NotesSyncStatusView {
  if (input.running) {
    return {
      label: COPY.notes.syncRunning,
      tone: 'muted',
      actionLabel: COPY.notes.syncRunningAction,
      canSync: false,
    };
  }

  if (input.lastOutcome === 'failed') {
    return {
      label:
        input.lastFailureCode === null
          ? COPY.notes.syncFailed
          : COPY.notes.syncFailedWithCode(input.lastFailureCode),
      tone: 'danger',
      actionLabel: COPY.notes.syncRetry,
      canSync: true,
    };
  }

  if (input.lastOutcome === 'skipped') {
    return input.lastSkip === 'no-principal'
      ? {
          label: COPY.notes.syncUnavailableNoUser,
          tone: 'muted',
          actionLabel: COPY.notes.sync,
          canSync: false,
        }
      : {
          label: COPY.notes.syncUnavailableOffline,
          tone: 'muted',
          actionLabel: COPY.notes.sync,
          canSync: false,
        };
  }

  if (input.lastOutcome === 'discarded') {
    return {
      label: COPY.notes.syncDiscarded,
      tone: 'muted',
      actionLabel: COPY.notes.sync,
      canSync: true,
    };
  }

  if (input.runs > 0) {
    return {
      label: COPY.notes.synced,
      tone: 'muted',
      actionLabel: COPY.notes.sync,
      canSync: true,
    };
  }

  return {
    label: COPY.notes.notSynced,
    tone: 'muted',
    actionLabel: COPY.notes.sync,
    canSync: true,
  };
}
