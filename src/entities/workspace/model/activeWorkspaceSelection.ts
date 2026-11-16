/**
 * Активный workspace — выбор пользователя, живущий в процессе (E8-S6, AC1–AC4;
 * AD-24, AD-37, AD-41, AD-51).
 *
 * Почему модульное хранилище, а не `useState` экрана. Выбор обязан быть один на
 * процесс: экран списка заметок и экран списка областей — разные маршруты, и
 * состояние, живущее в компоненте, терялось бы на каждом переходе. Подписка —
 * `useSyncExternalStore` (см. `useWorkspaceSelection`), поэтому React узнаёт об
 * изменении так же, как об обновлении проекции.
 *
 * Почему НЕ SQLite, НЕ SecureStore и НЕ `globalThis`:
 * - запоминание между запусками потребовало бы вперёд-миграции (таблица или
 *   колонка) ради одного значения, а схема объявлена неизменной (AR7,
 *   Приложение B п. 10 нарезки эпика);
 * - выбор — эфемерное состояние UI (AD-41), а не серверно-производные данные:
 *   кеша серверного состояния здесь нет (AD-51). Хранится ровно то, чем можно
 *   отфильтровать список и подписать заголовок, — идентификатор, имя и вид.
 *   `version`, `role` и `ownerId` в выбор не переезжают: их показывает только
 *   авторитетный список областей.
 *
 * Чего здесь нет: ни одного обращения к сети, базе, сессии и движку синхронизации.
 * Поэтому переключение не может ни сбросить курсор, ни вычистить данные (AC2):
 * этому модулю нечем это сделать.
 */

/** Чем становится выбор при нажатии «сделать активным» (AC6). */
export interface WorkspaceSelection {
  /** Идентификатор области — единственный вход фильтра списка заметок (AC1). */
  readonly workspaceId: string;
  /** Имя на момент выбора: заголовок списка показывает его, а не догадку (AC1). */
  readonly name: string;
  /** Вид области: «Личная» или «Общая» — подпись, пока имя неизвестно (AC7). */
  readonly kind: 'PERSONAL' | 'SHARED';
}

/** Текущий выбор; `null` — пользователь ещё не выбирал (активна PERSONAL). */
let selection: WorkspaceSelection | null = null;

/** Подписчики: оба экрана и любой будущий потребитель одного состояния (AC4). */
const listeners = new Set<() => void>();

/** Уведомляет подписчиков ровно один раз на изменение. */
function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Снимок выбора для `useSyncExternalStore` (AC4).
 *
 * Возвращается та же ссылка, пока выбор не изменился: этого требует React, а не
 * стиль — новая ссылка на каждом рендере означала бы бесконечную перерисовку.
 */
export function getWorkspaceSelection(): WorkspaceSelection | null {
  return selection;
}

/** Подписка на изменение выбора; возвращает отписку. */
export function subscribeWorkspaceSelection(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

/**
 * Запоминает выбор (AC1, AC4).
 *
 * Повторный выбор той же области ничего не меняет и не уведомляет подписчиков:
 * нажатие на уже активную строку — не событие, и лишний рендер двух экранов был
 * бы платой за него. Имя обновляется, если оно изменилось: список областей
 * перечитывается запросом (AD-51) и может принести новое имя той же области.
 */
export function selectWorkspace(next: WorkspaceSelection): void {
  if (
    selection !== null &&
    selection.workspaceId === next.workspaceId &&
    selection.name === next.name &&
    selection.kind === next.kind
  ) {
    return;
  }

  selection = {
    workspaceId: next.workspaceId,
    name: next.name,
    kind: next.kind,
  };
  emit();
}

/**
 * Забывает выбор (AC4).
 *
 * Вызывается ровно в двух случаях: явный выход или отзыв сессии
 * (`ProjectionSessionScope` в `app/_layout.tsx`) и снятие мёртвого выбора
 * (`reconcileWorkspaceSelection`). Переключение эту функцию не зовёт — в этом и
 * смысл AC2: выбор меняется, состояние не теряется.
 */
export function resetWorkspaceSelection(): void {
  if (selection === null) {
    return;
  }

  selection = null;
  emit();
}
