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

import type { NotesListFailureKind, NotesListStatus } from '@/entities/note';
import type { SessionState } from '@/entities/session';
import type { ActiveWorkspaceStatus } from '@/entities/workspace';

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
export const NOTES_LIST_RESTART_TITLE = 'Нужен перезапуск приложения';

/**
 * Текст экрана «нужен перезапуск» (E3H-S4, AC2).
 *
 * Прямо говорит, что нужен перезапуск процесса, и не оставляет иллюзии повтора:
 * кнопки повтора у этого вида нет. Технические `schemaVersion`/`supportedVersion`
 * в текст не попадают — пользователю они ничего не дают, а диагностику на экран
 * не выносим (AD-39).
 */
export const NOTES_LIST_RESTART_MESSAGE =
  'База на устройстве новее этой сборки — открыть её этой версией приложения нельзя. ' +
  'Нужен перезапуск процесса: закройте приложение полностью и запустите его снова. ' +
  'Повтор не поможет, данные в базе останутся.';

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
  readonly workspaceStatus: ActiveWorkspaceStatus;
  /** Состояние чтения списка (AC6 из E1-S6). */
  readonly listStatus: NotesListStatus;
  /**
   * Вид отказа чтения (E3H-S4, AC2); `null`/отсутствие — повторяемый.
   *
   * Смотрится только при `listStatus === 'error'`: у успешного чтения вида
   * отказа нет, и подставлять его туда незачем.
   */
  readonly listFailureKind?: NotesListFailureKind | null;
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
 * 3. workspace: `missing` → без повтора, `error` → с повтором, остальное —
 *    загрузка;
 * 4. список: `loading` → скелетоны, `empty` → пустое состояние, `error` →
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
    };
  }

  if (!isSessionUsable(input.sessionState)) {
    return {
      kind: 'sign-in',
      skeletonCount: 0,
      showDegradedBanner: false,
      showSignOut: false,
      canRetry: false,
    };
  }

  const degraded = input.sessionState === 'DEGRADED';
  const base = { skeletonCount: 0, showDegradedBanner: degraded, showSignOut: true };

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
