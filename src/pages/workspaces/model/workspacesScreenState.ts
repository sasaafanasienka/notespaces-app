/**
 * Состояние экрана рабочых областей (E8-S1, AC7, AC8; AD-10, AD-38, AD-50).
 *
 * Рендерера в стеке нет, поэтому экран проверяется этой чистой функцией и
 * словарём `testID`. В JSX не остаётся ни одного решения о состоянии: строка
 * списка, пустота, отказ, нераспознанное значение и доступность кнопки
 * «Создать» приходят отсюда.
 *
 * Три вещи, которые здесь зафиксированы:
 * - **`PERSONAL` — отдельная строка с пометкой** (`workspace-row-personal`), а
 *   общие — своими (`workspace-row-shared`): личная область не теряется среди
 *   общих и не переопределяется (AC8).
 * - **`Unsupported` — состояние, а не строка** (`workspace-unsupported`): если
 *   сервер прислал незнакомое значение `kind`/`role`/`lifecycle`, экран говорит
 *   об этом, а не рисует область с угаданными правами (AD-38).
 * - **Никаких действий над областью в этой стори.** Переименование, удаление,
 *   восстановление, участники и приглашения появятся в S2–S5; здесь их нет ни
 *   на одной строке — в том числе для `SHARED`+`OWNER`. Поэтому словарь `testID`
 *   не содержит ни `workspace-delete`, ни `workspace-rename`, ни
 *   `workspace-invite`: страж `workspaceBoundary` проверяет это по разметке.
 *
 * С E8-S6 у строки появились ровно два новых поля разметки: бейдж активной
 * области (`workspace-active-badge`) и действие «сделать активным»
 * (`workspace-activate`). «Активировать» — не действие над областью, а фильтр
 * чтения списка заметок (AD-24, AD-37), поэтому оно доступно и у `PERSONAL`, и у
 * `SHARED` с ролью `MEMBER` — там, где в области можно работать (AC6).
 */

import { COPY } from '@/shared/config';

import type {
  ActiveWorkspace,
  WorkspaceCreateView,
  WorkspaceListState,
  WorkspaceRow,
  WorkspaceSelection,
} from '@/entities/workspace';

/**
 * `testID`-контракт разметки (AC7, AC8).
 *
 * Один словарь на страницу, тест и статический страж: второй список
 * идентификаторов разошёлся бы с разметкой молча.
 */
export const WORKSPACES_SCREEN_TEST_IDS = {
  /** Экран целиком. */
  screen: 'workspaces-screen',
  /** Контейнер списка строк. */
  list: 'workspaces-list',
  /** Общий маркер содержимого строки: имя области. */
  row: 'workspace-row',
  /** Личная область — отдельной строкой (AC8). */
  personalRow: 'workspace-row-personal',
  /** Общая область — своей строкой (AC8). */
  sharedRow: 'workspace-row-shared',
  /** Роль в строке: `OWNER`/`MEMBER` виден, а не угадывается (AD-11). */
  roleBadge: 'workspace-role-badge',
  /** Вход в форму создания. */
  createOpen: 'workspace-create-open',
  /** Поле имени. */
  createName: 'workspace-create-name',
  /** Подтверждение создания. */
  createSubmit: 'workspace-create-submit',
  /** Свернуть форму, ничего не создавая. */
  createCancel: 'workspace-create-cancel',
  /** Отказ создания: код и текст (AC3, AC4). */
  createError: 'workspace-create-error',
  /** Повтор того же намерения: тот же ключ и то же тело (AC4). */
  createRetry: 'workspace-create-retry',
  /** Пустой список — состояние, а не ошибка (AC8). */
  empty: 'workspaces-empty',
  /** Отказ чтения списка. */
  error: 'workspaces-error',
  /** Повтор чтения: только когда он осмыслен (AC1). */
  errorRetry: 'workspaces-error-retry',
  /** Нераспознанное значение enum (AD-38). */
  unsupported: 'workspace-unsupported',
  /** Возврат к списку заметок. */
  back: 'workspaces-back',
  /** Вход в настройки общей области (E8-S2): переименование, удаление, restore. */
  settings: 'workspace-row-settings-open',
  /** Бейдж активной области (E8-S6, AC7): виден ровно у неё. */
  activeBadge: 'workspace-active-badge',
  /** Действие «сделать активным» (E8-S6, AC6, AC7): только у `READY`-области. */
  activate: 'workspace-activate',
  /** Сводка участников в строке списка. */
  members: 'workspace-members-summary',
  /** Кнопка меню строки (три точки). */
  menuOpen: 'workspace-menu-open',
} as const;

/**
 * Обязательный минимум `testID` из AC8 и задачи среза.
 *
 * Массив, а не «сколько вспомнили»: страж проверяет именно его, поэтому
 * потерянный идентификатор — падение теста, а не молчаливая правка разметки.
 */
export const WORKSPACES_SCREEN_REQUIRED_TEST_IDS = [
  'workspaces-screen',
  'workspaces-list',
  'workspace-row',
  'workspace-row-personal',
  'workspace-row-shared',
  'workspace-role-badge',
  'workspace-create-open',
  'workspace-create-name',
  'workspace-create-submit',
  'workspaces-empty',
  'workspaces-error',
  'workspace-unsupported',
  // Вход в настройки общей области (E8-S2, AC9): жизненный цикл живёт на
  // отдельном экране, а не в строке списка.
  'workspace-row-settings-open',
  // Активный workspace (E8-S6, AC7): видно, что читает список заметок, и есть
  // чем переключить.
  'workspace-active-badge',
  'workspace-activate',
] as const;

/**
 * Заголовки и объяснения экрана.
 *
 * Тексты живут здесь, а не в JSX: их проверяет тест состояния, и они не должны
 * меняться от того, как разметка разложена. Ни `Problem.detail`, ни адресов в
 * текстах нет (AD-39).
 */
export const WORKSPACES_SCREEN_TEXTS = {
  title: COPY.workspaces.title,
  personalLabel: COPY.workspaces.personal,
  sharedLabel: COPY.workspaces.shared,
  ownerLabel: COPY.workspaces.owner,
  memberLabel: COPY.workspaces.member,
  createOpen: COPY.workspaces.createOpen,
  createSubmit: COPY.workspaces.create,
  createPending: COPY.workspaces.creating,
  createRetry: COPY.workspaces.createRetry,
  createCancel: COPY.workspaces.createCancel,
  createNameLabel: COPY.workspaces.nameLabel,
  createNamePlaceholder: COPY.workspaces.namePlaceholder,
  listErrorTitle: COPY.workspaces.listErrorTitle,
  listErrorCodeLabel: COPY.workspaces.settings.errorCodeLabel,
  listErrorRetry: COPY.common.retry,
  personalCount: COPY.workspaces.personalCount,
  sharedCount: COPY.workspaces.sharedCount,
  emptyTitle: COPY.workspaces.emptyTitle,
  emptyText: COPY.workspaces.emptyText,
  unsupportedTitle: COPY.workspaces.unsupportedTitle,
  unsupportedKind: COPY.workspaces.unsupportedKind,
  unsupportedRole: COPY.workspaces.unsupportedRole,
  unsupportedLifecycle: COPY.workspaces.unsupportedLifecycle,
  needsNetwork: COPY.workspaces.needsNetwork,
  /**
   * Подпись входа в настройки (E8-S2).
   *
   * Только для общей области: у личной нет ни удаления, ни восстановления, и
   * экран с одними пустыми действиями был бы обещанием, которого нет (AD-10).
   */
  settingsOpen: COPY.workspaces.settingsOpen,
  /**
   * Пометка активной области (E8-S6, AC1, AC7).
   *
   * Слово, а не цвет и не галочка: активность — состояние чтения, и оно обязано
   * читаться без визуального сравнения оттенков.
   */
  activeBadge: COPY.workspaces.activeBadge,
  /** Подпись действия «сделать активным» (E8-S6, AC7). */
  activate: COPY.workspaces.activate,
} as const;

/** Что именно показывает экран. */
export type WorkspacesScreenKind = 'loading' | 'ready' | 'empty' | 'error' | 'unsupported';

/** Строка списка в терминах разметки. */
export interface WorkspacesScreenRow {
  readonly id: string;
  readonly name: string;
  /** Вид области без маппинга: личная она или общая. */
  readonly kind: 'personal' | 'shared';
  /** `workspace-row-personal` или `workspace-row-shared` (AC8). */
  readonly testID: string;
  /** «Личная»/«Общая» — пометка рядом с именем. */
  readonly kindLabel: string;
  /** «Владелец»/«Участник» — роль из контракта (AD-11). */
  readonly roleLabel: string;
  /**
   * Показывать ли вход в настройки области (E8-S2, AC9).
   *
   * Только у общей: жизненный цикл (rename/delete/restore) у личной не
   * существует, поэтому и экрана для неё нет — действие не «спрятано», его нет
   * (AD-10).
   */
  readonly showSettings: boolean;
  /** `testID` входа в настройки; `null` — входа нет. */
  readonly settingsTestID: string | null;
  /** Подпись входа в настройки; `null` — входа нет. */
  readonly settingsLabel: string | null;
  /**
   * Область — активная: именно её строки читает список заметок (E8-S6, AC1).
   *
   * Решение приходит из `resolveActiveWorkspace`, а не из сравнения в разметке:
   * экран не знает ни правила «выбор → PERSONAL → `null`», ни жизненного цикла.
   */
  readonly isActive: boolean;
  /** `testID` бейджа активной; `null` — область не активна (AC7). */
  readonly activeBadgeTestID: string | null;
  /**
   * Чем станет выбор при нажатии «сделать активным»; `null` — действия нет.
   *
   * Готовое описание выбора, а не строка списка: разметка не собирает поля выбора
   * руками, а хранилище принимает ровно то, что нужно для фильтра и подписи.
   */
  readonly activate: WorkspaceSelection | null;
  /** `testID` действия; `null` — действия не показывается (AC6). */
  readonly activateTestID: string | null;
  /** Подпись действия; `null` — действия нет. */
  readonly activateLabel: string | null;
}

/** Форма создания в терминах разметки (AC3, AC4, AC5). */
export interface WorkspacesScreenCreateView {
  /** Форма раскрыта: `workspace-create-open` нажата. */
  readonly open: boolean;
  readonly name: string;
  /** Кнопка отправляет запрос (сессия и имя позволяют). */
  readonly canSubmit: boolean;
  /**
   * Поле принимает ввод.
   *
   * `false` только во время запроса: в `DEGRADED` имя набирать можно — именно
   * поэтому доступность кнопки и доступность поля — разные флаги.
   */
  readonly editable: boolean;
  /** Сессия `DEGRADED`/`REJECTED`: запрос не начнётся (AC5). */
  readonly needsNetworkText: string | null;
  /** Подпись кнопки: «Создать» | «Создаём…». */
  readonly submitLabel: string;
  /** Код отказа; показывается как есть (AC4: `IDEMPOTENCY_KEY_REUSED`). */
  readonly errorCode: string | null;
  /** Текст отказа; `null` — показывать нечего. */
  readonly errorText: string | null;
  /** Повтор осмыслен: тот же ключ и то же тело (AC4). */
  readonly showRetry: boolean;
}

/** Всё, что решает экран. */
export interface WorkspacesScreenView {
  readonly kind: WorkspacesScreenKind;
  readonly title: string;
  readonly rows: readonly WorkspacesScreenRow[];
  readonly personalCount: number;
  readonly sharedCount: number;
  /** Объяснение пустого списка (AC8); `null` — не пусто. */
  readonly emptyText: string | null;
  /** Текст отказа чтения; `null` — отказа нет. */
  readonly errorText: string | null;
  readonly errorCode: string | null;
  /** Повтор чтения осмыслен (сеть), или бесполезен (зацикленный курсор). */
  readonly showErrorRetry: boolean;
  /** Объяснение нераспознанного значения (AD-38); `null` — всё распознано. */
  readonly unsupportedText: string | null;
  readonly create: WorkspacesScreenCreateView;
}

/** Вход решения: список, форма и активный workspace (E8-S6, AC1, AC6). */
export interface WorkspacesScreenInput {
  readonly list: WorkspaceListState;
  readonly form: WorkspaceCreateView;
  /** Форма создания раскрыта (эфемерное состояние экрана, AD-41). */
  readonly formOpen: boolean;
  /**
   * Активный workspace из `resolveActiveWorkspace`; `null` — не определён.
   *
   * Экран получает готовый ответ, а не список для повторного решения: вторая
   * реализация правила «выбор → PERSONAL → `null`» разошлась бы с первой.
   */
  readonly active: ActiveWorkspace | null;
}

/** Подпись вида области для строки. */
function kindLabel(row: WorkspaceRow): string {
  return row.kind === 'personal'
    ? WORKSPACES_SCREEN_TEXTS.personalLabel
    : WORKSPACES_SCREEN_TEXTS.sharedLabel;
}

/** Подпись роли для строки. */
function roleLabel(row: WorkspaceRow): string {
  return row.role === 'owner'
    ? WORKSPACES_SCREEN_TEXTS.ownerLabel
    : WORKSPACES_SCREEN_TEXTS.memberLabel;
}

/** Текст нераспознанного значения по имени поля (AD-38). */
function unsupportedTextOf(field: WorkspaceListState['unsupportedField']): string | null {
  switch (field) {
    case 'kind':
      return WORKSPACES_SCREEN_TEXTS.unsupportedKind;
    case 'role':
      return WORKSPACES_SCREEN_TEXTS.unsupportedRole;
    case 'lifecycle':
      return WORKSPACES_SCREEN_TEXTS.unsupportedLifecycle;
    default:
      return null;
  }
}

/**
 * Собирает вид экрана (AC7, AC8).
 *
 * Список и форма независимы: `DEGRADED` оставляет список на экране (данные уже
 * прочитаны), но запрещает создание, и это два разных сообщения. Активный
 * workspace не зависит ни от того, ни от другого: он приходит из
 * `resolveActiveWorkspace` и только помечает строку (E8-S6, AC1).
 */
export function workspacesScreenState(
  input: WorkspacesScreenInput,
): WorkspacesScreenView {
  const { list, form, formOpen, active } = input;
  const activeId = active === null ? null : active.id;

  const rows: readonly WorkspacesScreenRow[] = list.rows.map((row) => {
    const isActive = row.id === activeId;
    // Действие «сделать активным» — ровно там, где в области можно работать:
    // `canCreateNotes` — единственный предикат «распознана и `READY`» (AC6).
    // У активной области действия нет: кнопка «выбрать уже выбранное» — шум.
    const canActivate = !isActive && row.capabilities.canCreateNotes;

    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      testID:
        row.kind === 'personal'
          ? WORKSPACES_SCREEN_TEST_IDS.personalRow
          : WORKSPACES_SCREEN_TEST_IDS.sharedRow,
      kindLabel: kindLabel(row),
      roleLabel: roleLabel(row),
      showSettings: row.kind === 'shared',
      settingsTestID:
        row.kind === 'shared' ? WORKSPACES_SCREEN_TEST_IDS.settings : null,
      settingsLabel: row.kind === 'shared' ? WORKSPACES_SCREEN_TEXTS.settingsOpen : null,
      isActive,
      activeBadgeTestID: isActive ? WORKSPACES_SCREEN_TEST_IDS.activeBadge : null,
      activate: canActivate
        ? {
            workspaceId: row.id,
            name: row.name,
            kind: row.kind === 'personal' ? 'PERSONAL' : 'SHARED',
          }
        : null,
      activateTestID: canActivate ? WORKSPACES_SCREEN_TEST_IDS.activate : null,
      activateLabel: canActivate ? WORKSPACES_SCREEN_TEXTS.activate : null,
    };
  });

  const create: WorkspacesScreenCreateView = {
    open: formOpen,
    name: form.name,
    canSubmit: form.canSubmit,
    editable: form.phase !== 'pending',
    needsNetworkText: form.needsNetwork ? WORKSPACES_SCREEN_TEXTS.needsNetwork : null,
    submitLabel:
      form.phase === 'pending'
        ? WORKSPACES_SCREEN_TEXTS.createPending
        : WORKSPACES_SCREEN_TEXTS.createSubmit,
    errorCode: form.errorCode,
    errorText: form.error,
    showRetry: form.phase === 'failed' && form.repeatable,
  };

  return {
    kind: list.phase,
    title: WORKSPACES_SCREEN_TEXTS.title,
    rows,
    personalCount: list.personal.length,
    sharedCount: list.shared.length,
    emptyText: list.phase === 'empty' ? WORKSPACES_SCREEN_TEXTS.emptyText : null,
    errorText: list.error === null ? null : list.error.text,
    errorCode: list.error === null ? null : list.error.code,
    showErrorRetry: list.error !== null && list.error.repeatable,
    unsupportedText:
      list.phase === 'unsupported' ? unsupportedTextOf(list.unsupportedField) : null,
    create,
  };
}
