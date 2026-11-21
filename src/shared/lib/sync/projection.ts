/**
 * Обновление проекции заметок из сервера (E2-S3; AD-24, AD-25, AD-41, AD-51).
 *
 * Модуль отвечает ровно за три вещи и не знает ничего лишнего:
 * - находит личный workspace пользователя (`GET /workspaces`, ровно один
 *   `kind = PERSONAL` с `lifecycle = READY`, AC1);
 * - выгружает его заметки страницами по 100 и материализует каждую страницу в
 *   таблицу `notes` одной эксклюзивной транзакцией (AC2, AD-25);
 * - держит single-flight и триггеры (вход, возврат из background) — два
 *   одновременных триггера не запускают два параллельных обновления (AC6);
 * - скоупит своё состояние поколением сессии: смена `getEpoch()` — это смена
 *   пользователя, и найденный workspace забывается до первого запроса (AD-37).
 *   Сброс не может жить только в эффекте экрана: на `LOGGED_OUT`/`REJECTED`
 *   экран уже размонтирован gate'ом, а движок — синглтон процесса.
 *
 * Чего здесь нет и не должно быть:
 * - сессии. Движок проекции не импортирует `shared/lib/session`: он получает
 *   готовые зависимости (клиент, открытие базы, `getEpoch`) и запрет на запуск
 *   флагом `enabled`. Композиция «сессия → проекция» живёт слоем выше
 *   (`entities/workspace` + страница, AD-50);
 * - кэша ответов. Серверные страницы сразу материализуются в SQLite; второго
 *   хранилища серверного состояния рядом с проекцией нет (AD-51, AD-24);
 * - удаления. Заметка, которую сервер больше не отдаёт, локально **не**
 *   удаляется: tombstone и change feed появятся в sync-эпике (AC8, известное
 *   ограничение эпика 2).
 */

import {
  PROJECTION_PAGE_SIZE,
  type ApiClient,
  type NoteMetadata,
  type Workspace,
} from '../../api';
import { COPY } from '../../config';
import {
  upsertMany,
  upsertWorkspaceDirectory,
  type Db,
  type NoteInput,
  type SqlDriver,
  type WorkspaceDirectoryInput,
} from '../storage';

/**
 * Предохранитель от бесконечного прохода по курсору.
 *
 * Курсор серверный и непрозрачный; если сервер вернёт его же на последней
 * странице, процесс обновления не должен крутиться вечно на глазах у
 * пользователя. Тысяча страниц по сто — это сто тысяч заметок, много больше
 * любого реального личного workspace'а.
 */
export const PROJECTION_MAX_PAGES = 1000;

/**
 * Сколько раз проверяется видимость строк читателю перед публикацией версии
 * проекции (AC6). 20 попыток по 25 мс — верхняя граница ожидания 500 мс.
 */
const VISIBILITY_ATTEMPTS = 20;

/** Пауза между проверками видимости строк, мс. */
const VISIBILITY_RETRY_MS = 25;

/** Коды семантических отказов резолва личного workspace (AC1). */
export const WORKSPACE_ERROR_CODES = ['WORKSPACE_MISSING', 'WORKSPACE_AMBIGUOUS'] as const;

/** Причина, по которой личный workspace не найден (AC1). */
export type WorkspaceErrorCode = (typeof WORKSPACE_ERROR_CODES)[number];

/**
 * Личный workspace не определён (AC1).
 *
 * Типизированная ошибка, а не строка: `entities/workspace` различает «ноль
 * найденных» и «больше одного» и показывает разные состояния, а не общий текст
 * «что-то пошло не так». `AMBIGUOUS` терминален — «взять первый» запрещено.
 */
export class WorkspaceResolutionError extends Error {
  readonly code: WorkspaceErrorCode;

  constructor(code: WorkspaceErrorCode) {
    super(`Personal workspace is not resolvable: ${code}`);
    this.name = 'WorkspaceResolutionError';
    this.code = code;
  }
}

/** Поколение сессии сменилось посреди обновления: страница не применяется (AD-36). */
class StaleProjectionError extends Error {
  constructor() {
    super('Session epoch changed before the projection page was applied');
    this.name = 'StaleProjectionError';
  }
}

/** Фаза обновления проекции; `ready`/`missing` терминальны до следующего запуска. */
export type ProjectionPhase =
  | 'idle'
  | 'resolving'
  | 'refreshing'
  | 'ready'
  | 'missing'
  | 'error';

/** Откуда взят личный workspace: из `GET /workspaces` или из локальной проекции. */
export type WorkspaceSource = 'server' | 'local';

/** Снимок состояния обновления: единственный источник для `entities/workspace`. */
export interface ProjectionSnapshot {
  readonly phase: ProjectionPhase;
  /** Найденный личный workspace; `null` — ещё не найден или не определён. */
  readonly workspaceId: string | null;
  /**
   * Источник найденного workspace (AD-24).
   *
   * `local` — id восстановлен из уже материализованной проекции, когда сети нет
   * или резолв не удался: экран обязан отрисоваться из базы без сети, и
   * отказываться от известного `workspace_id` только потому, что сервер сейчас
   * недоступен, — значит показать пустой экран там, где данные есть.
   */
  readonly workspaceSource: WorkspaceSource | null;
  /** Код семантического отказа резолва; `null`, если workspace найден. */
  readonly workspaceError: WorkspaceErrorCode | null;
  /** Текст последнего отказа обновления (сеть, контракт); `null` — отказов не было. */
  readonly error: string | null;
  /**
   * Версия локальной проекции: растёт, когда в базу применены строки.
   *
   * Список читает SQLite постранично и не подписан на таблицу; счётчик —
   * единственный сигнал «данные изменились, перечитай» (AD-41).
   */
  readonly revision: number;
  /** Сколько строк применено за последнее обновление (диагностика и тесты). */
  readonly appliedRows: number;
}

/** Вход одного запуска обновления (AC6). */
export interface ProjectionRefreshInput {
  /** Запускать ли обновление; `false` — `DEGRADED`/`REJECTED`/`LOGGED_OUT` (AD-36). */
  readonly enabled: boolean;
  /**
   * Текущее поколение сессии.
   *
   * Смена поколения — смена пользователя (AD-37): найденный workspace и снимок
   * забываются до первого запроса, а проход, начатый раньше, теряет право
   * писать строки и публиковать снимок. Поэтому ответ, пришедший после logout,
   * не воскрешает строки в очищенной базе (AD-36, AD-37).
   */
  readonly getEpoch?: () => number;
  /** Отмена всего прохода (уход с экрана, logout). */
  readonly signal?: AbortSignal;
}

/** Подписка на `AppState` без импорта `react-native` в движке (AC6). */
export type AppStateChangeListener = (state: string) => void;

/** Минимальный адаптер `AppState`: `active` — триггер обновления (AC6). */
export interface AppStateLike {
  /** Текущее состояние приложения; движок триггера не зависит от него. */
  readonly currentState: string | null;
  addEventListener(
    type: 'change',
    listener: AppStateChangeListener,
  ): { remove?: () => void } | undefined;
}

/** Клиент, которого достаточно движку проекции (две операции чтения). */
export type ProjectionClient = Pick<ApiClient, 'listWorkspaces' | 'listNotes'>;

export interface ProjectionRefresherOptions {
  readonly client: ProjectionClient;
  /** Открытие базы; в приложении — `openAppDatabase`, в тестах — `openTestDatabase`. */
  readonly openDatabase: () => Promise<Db>;
  readonly appState?: AppStateLike;
  /** Размер страницы выгрузки; по умолчанию `PROJECTION_PAGE_SIZE` (100). */
  readonly pageSize?: number;
}

export interface ProjectionRefresher {
  getSnapshot(): ProjectionSnapshot;
  subscribe(listener: () => void): () => void;
  /**
   * Полное обновление: резолв личного workspace (если ещё не известен) и все
   * страницы заметок. Во время уже идущего обновления возвращает его промис,
   * а не начинает второе (single-flight, AC6).
   */
  refresh(input: ProjectionRefreshInput): Promise<void>;
  /**
   * Восстанавливает личный workspace из уже материализованной проекции (AD-24).
   *
   * Сети не касается: если в `notes` строки ровно одного workspace'а, они и есть
   * проекция текущего пользователя (после logout база очищается, AD-37). Ровно
   * один — потому что «взять первый из двух» означало бы показать чужие или
   * смешанные строки (то же правило, что у AC1).
   *
   * Возвращает `true`, если workspace стал известен.
   */
  restoreFromLocalProjection(): Promise<boolean>;
  /**
   * Забывает найденный workspace **и** поколение, к которому он относился.
   *
   * Вызывается слоем выше на явный выход и отзыв сессии. Движок не остаётся
   * без защиты, если сброс пропущен: смена `getEpoch()` забывает состояние сама
   * (см. `refresh`).
   */
  reset(): void;
  /**
   * Подписка на `AppState`: переход в `active` запускает обновление с теми же
   * входными данными, что отдаёт `getInput` (AC6). Возвращает отписку.
   */
  start(getInput: () => ProjectionRefreshInput): () => void;
}

/** Начальный снимок: обновление ещё не начиналось. */
export const INITIAL_PROJECTION_SNAPSHOT: ProjectionSnapshot = {
  phase: 'idle',
  workspaceId: null,
  workspaceSource: null,
  workspaceError: null,
  error: null,
  revision: 0,
  appliedRows: 0,
};

/** Текст отказа по умолчанию: пустая строка в состоянии ошибки запрещена. */
const UNKNOWN_ERROR = COPY.errors.notesRefresh;

/**
 * Выбирает личный workspace из страницы `GET /workspaces` (AC1).
 *
 * Правила ровно те, что в AC: только `kind = PERSONAL` и
 * `lifecycle = READY`; `SHARED` игнорируется, `DELETING`/`TOMBSTONED` тоже.
 * Ноль подходящих — `WORKSPACE_MISSING`; больше одного —
 * `WORKSPACE_AMBIGUOUS` и никакого «взять первый»: молчаливый выбор одного из
 * двух личных workspace показал бы пользователю чужие (или пустые) заметки.
 */
export function selectPersonalWorkspace(workspaces: readonly Workspace[]): Workspace {
  const personal = workspaces.filter(
    (workspace) => workspace.kind === 'PERSONAL' && workspace.lifecycle === 'READY',
  );

  if (personal.length === 0) {
    throw new WorkspaceResolutionError('WORKSPACE_MISSING');
  }

  if (personal.length > 1) {
    throw new WorkspaceResolutionError('WORKSPACE_AMBIGUOUS');
  }

  // `personal.length === 1` проверено выше, но `noUncheckedIndexedAccess`
  // требует явной проверки, а не утверждения типа.
  const [workspace] = personal;
  if (workspace === undefined) {
    throw new WorkspaceResolutionError('WORKSPACE_MISSING');
  }

  return workspace;
}

/**
 * Читает **все** страницы `GET /workspaces` до конца (AC1).
 *
 * Собираются все страницы, а не первая подходящая: личный workspace может
 * оказаться на любой из них, а решение «ровно один» принимается по полному
 * списку. Предел `PROJECTION_MAX_PAGES` защищает от зацикленного курсора.
 *
 * Отдельно от выбора личного workspace (`selectPersonalWorkspace`), потому что
 * прочитанный список нужен дважды: чтобы найти личную область **и** чтобы
 * записать справочник имён (`upsertWorkspaceDirectory`). Ранний выход по двум
 * найденным личным областям остаётся: дальше решать нечего, но тогда справочник
 * не пишется вовсе — при `WORKSPACE_AMBIGUOUS` проход всё равно терминален, а
 * половина списка имён хуже, чем отсутствие записи.
 */
export async function collectWorkspaces(
  client: ProjectionClient,
  options: { readonly pageSize?: number; readonly signal?: AbortSignal } = {},
): Promise<readonly Workspace[]> {
  const pageSize = options.pageSize ?? PROJECTION_PAGE_SIZE;
  const collected: Workspace[] = [];
  let cursor: string | null = null;
  let pages = 0;

  for (;;) {
    const page = await client.listWorkspaces({ cursor, limit: pageSize, signal: options.signal });
    collected.push(...page.items);
    pages += 1;

    // Ранний выход: два личных READY уже неразрешимы, дочитывать нечего.
    if (countPersonalReady(collected) > 1) {
      throw new WorkspaceResolutionError('WORKSPACE_AMBIGUOUS');
    }

    if (page.nextCursor === null) {
      break;
    }

    if (pages >= PROJECTION_MAX_PAGES) {
      throw new Error(`Workspace list exceeds ${PROJECTION_MAX_PAGES} pages`);
    }

    cursor = page.nextCursor;
  }

  return collected;
}

/**
 * Находит личный workspace, проходя страницы `GET /workspaces` до конца (AC1).
 *
 * Собираются все страницы, а не первая подходящая: личный workspace может
 * оказаться на любой из них, а решение «ровно один» принимается по полному
 * списку. Предел `PROJECTION_MAX_PAGES` защищает от зацикленного курсора.
 */
export async function resolvePersonalWorkspace(
  client: ProjectionClient,
  options: { readonly pageSize?: number; readonly signal?: AbortSignal } = {},
): Promise<Workspace> {
  return selectPersonalWorkspace(await collectWorkspaces(client, options));
}

/**
 * Прочитанные области → вход справочника (AD-38).
 *
 * Перевод один и в одном месте: справочник хранит `kind`/`lifecycle` строками,
 * и второй такой перевод (в странице, в хуке) разошёлся бы с этим при первом же
 * изменении контракта. Неизвестные значения не отбрасываются: они доезжают до
 * таблицы как есть, а `Unsupported` решается слоем выше.
 *
 * `updatedAt` — метка записи, одна на весь снятый список: часы живут здесь, а не
 * в репозитории (в хранилище даты не разбираются и не форматируются).
 */
export function toWorkspaceDirectoryInputs(
  workspaces: readonly Workspace[],
  updatedAt: string = new Date().toISOString(),
): readonly WorkspaceDirectoryInput[] {
  return workspaces.map((workspace) => ({
    id: workspace.id,
    name: workspace.name,
    kind: workspace.kind,
    lifecycle: workspace.lifecycle,
    updatedAt,
  }));
}

function countPersonalReady(workspaces: readonly Workspace[]): number {
  return workspaces.filter(

    (workspace) => workspace.kind === 'PERSONAL' && workspace.lifecycle === 'READY',
  ).length;
}

/**
 * Метаданные контракта → вход проекции (AC4, AD-38).
 *
 * Копия ответа целиком: `contentSchemaVersion`, `createdBy`, `createdAt`,
 * `schedule`, `deletedAt` и любые неизвестные поля этой сборки уезжают в
 * `raw_json` и не теряются при следующем обновлении строки. `title` сервер не
 * присылает (AD-47), и `upsertMany` эту колонку не трогает (AD-26).
 */
export function toNoteInput(note: NoteMetadata): NoteInput {
  return { ...note };
}

/** Приводит произвольный отказ к непустому тексту для состояния ошибки. */
function describeError(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') {
    return error.message;
  }

  if (typeof error === 'string' && error.trim() !== '') {
    return error;
  }

  return UNKNOWN_ERROR;
}

/** Проверяет, что поколение сессии не сменилось посреди прохода (AD-36). */
function assertSameEpoch(
  epoch: number | null,
  getEpoch: (() => number) | undefined,
): void {
  if (epoch === null || getEpoch === undefined) {
    return;
  }

  if (getEpoch() !== epoch) {
    throw new StaleProjectionError();
  }
}

/**
 * Ждёт, пока применённые строки станут видны читающему соединению (AC2, AC6).
 *
 * Запись идёт на отдельном соединении эксклюзивной транзакции (AD-25), а список
 * читает на основном. На устройстве между `COMMIT` и видимостью строк читателю
 * есть окно: если объявить новую версию проекции в нём, список перечитает
 * пустую базу и останется пустым до следующего триггера. Поэтому версия растёт
 * только после того, как строки видны через тот же драйвер, которым читает
 * список. Ожидание ограничено: проекция не должна «зависнуть» из-за того, что
 * читатель не обновился.
 */
async function waitForVisibleRows(
  driver: SqlDriver,
  workspaceId: string,
  expected: number,
): Promise<number> {
  if (expected === 0) {
    return 0;
  }

  for (let attempt = 1; attempt <= VISIBILITY_ATTEMPTS; attempt += 1) {
    const rows = await driver.getAll<{ c: number }>(
      'SELECT COUNT(*) AS c FROM notes WHERE workspace_id = ?',
      [workspaceId],
    );

    if ((rows[0]?.c ?? 0) >= expected) {
      return attempt;
    }

    await new Promise<void>((resolve) => {
      setTimeout(resolve, VISIBILITY_RETRY_MS);
    });
  }

  return VISIBILITY_ATTEMPTS;
}

/**
 * Создаёт движок обновления проекции (AC2, AC6, AC7).
 *
 * Один экземпляр на процесс (`entities/workspace/model/projection.ts` не даёт
 * создать второй). Движок хранит снимок состояния, уведомляет подписчиков и
 * сериализует запуски: пока обновление идёт, `refresh()` возвращает его же
 * промис.
 *
 * **Состояние проекции скоупится поколением сессии.** Найденный `workspaceId`
 * и снимок относятся к конкретному `epoch`: поколение сменилось — значит
 * сменился пользователь, и всё, что относится к прежнему, забывается **до**
 * первого запроса (AD-37). Проверка живёт здесь, а не в эффекте экрана, потому
 * что экран на `LOGGED_OUT`/`REJECTED` уже размонтирован gate'ом: его эффект
 * сброса не выполняется, и движок-синглтон унёс бы `workspaceId` прошлого
 * пользователя в следующую сессию (дефект приёмки эпика 2: 404 `NOT_FOUND` по
 * чужому workspace и «Всего: 0» до перезапуска приложения).
 */
export function createProjectionRefresher(
  options: ProjectionRefresherOptions,
): ProjectionRefresher {
  const pageSize = options.pageSize ?? PROJECTION_PAGE_SIZE;
  const listeners = new Set<() => void>();

  let snapshot: ProjectionSnapshot = INITIAL_PROJECTION_SNAPSHOT;
  let workspaceId: string | null = null;
  /** Поколение, к которому относится текущее состояние; `null` — ни к какому. */
  let projectionEpoch: number | null = null;
  /**
   * Идентификатор прохода, имеющего право публиковать снимок.
   *
   * Растёт при каждом новом проходе и при забывании состояния. Проход, чей
   * идентификатор перестал быть текущим, не пишет строки и не меняет снимок:
   * его данные относятся к прежнему пользователю (AD-36, AD-37).
   */
  let pass = 0;
  let inFlight: Promise<void> | null = null;
  let stopListening: (() => void) | null = null;
  /**
   * Записан ли справочник имён в текущей сессии.
   *
   * Нужен затем, что `workspaceId` может быть восстановлен из локальной проекции
   * (холодный старт офлайн, AD-24): тогда личный workspace известен, а список
   * областей в этой сессии ещё не читался, и справочник остался бы пустым до
   * открытия экрана областей. Первый включённый проход дособирает список и
   * записывает имена, не перерезолвя личную область. Сбрасывается вместе с
   * состоянием проекции: таблица сессионная и после wipe пуста (AD-37).
   */
  let directorySynced = false;

  function notify(): void {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  }

  function setSnapshot(next: ProjectionSnapshot): void {
    snapshot = next;
    notify();
  }

  /** Растёт только когда в базу реально легли строки: сигнал «перечитай список». */
  function nextRevision(appliedRows: number): number {
    return appliedRows > 0 ? snapshot.revision + 1 : snapshot.revision;
  }

  function publish(passId: number, next: ProjectionSnapshot): void {
    // Проход, переставший быть текущим (logout, сброс, смена поколения), не
    // имеет права перезаписать снимок: экран уже читает состояние новой сессии.
    if (passId !== pass) {
      return;
    }

    setSnapshot(next);
  }

  /**
   * Проход всё ещё текущий? Проверяется перед записью в базу и в конце.
   *
   * Без этого проход, начатый до сброса, дописал бы строки прежнего
   * пользователя в очищенную базу: проверка поколения ловит только смену
   * `epoch`, а сброс при `REJECTED` поколение не меняет.
   */
  function assertCurrentPass(passId: number): void {
    if (passId !== pass) {
      throw new StaleProjectionError();
    }
  }

  /**
   * Забывает всё, что относится к текущему пользователю (AD-37).
   *
   * `revision` сохраняется: она монотонна в пределах процесса, иначе список,
   * уже прочитавший версию N, не заметил бы смену пользователя. Подписчики
   * уведомляются только при реальном изменении снимка — иначе первый же проход
   * на чистом состоянии рассылал бы лишние уведомления.
   */
  function forgetProjection(): void {
    pass += 1;
    workspaceId = null;
    inFlight = null;
    // Справочник сессионный: после смены пользователя его таблица пуста, и
    // первый проход новой сессии обязан прочитать список областей заново.
    directorySynced = false;

    const next: ProjectionSnapshot = {
      ...INITIAL_PROJECTION_SNAPSHOT,
      revision: snapshot.revision,
    };

    if (
      snapshot.phase === next.phase &&
      snapshot.workspaceId === next.workspaceId &&
      snapshot.workspaceSource === next.workspaceSource &&
      snapshot.workspaceError === next.workspaceError &&
      snapshot.error === next.error &&
      snapshot.appliedRows === next.appliedRows
    ) {
      return;
    }

    setSnapshot(next);
  }

  async function runRefresh(
    input: ProjectionRefreshInput,
    passId: number,
    epoch: number | null,
  ): Promise<void> {
    let appliedRows = 0;
    /** Прочитанный на этом проходе список областей — вход справочника имён. */
    let collected: readonly Workspace[] | null = null;

    try {
      if (workspaceId === null) {
        publish(passId, { ...snapshot, phase: 'resolving', error: null, workspaceError: null });
        collected = await collectWorkspaces(options.client, {
          pageSize,
          signal: input.signal,
        });
        workspaceId = selectPersonalWorkspace(collected).id;
        publish(passId, {
          ...snapshot,
          phase: 'refreshing',
          workspaceId,
          workspaceError: null,
          error: null,
        });
      } else {
        publish(passId, { ...snapshot, phase: 'refreshing', error: null });
      }

      // Поколение проверяется и до открытия базы: logout мог случиться, пока
      // резолвился workspace, и писать в очищенную базу уже нельзя.
      assertSameEpoch(epoch, input.getEpoch);
      assertCurrentPass(passId);

      // Идентификатор фиксируется на проход: сброс посреди выгрузки обнуляет
      // `workspaceId`, и проход не должен уехать в запрос с `null`.
      const passWorkspaceId = workspaceId;
      if (passWorkspaceId === null) {
        throw new StaleProjectionError();
      }

      const db = await options.openDatabase();

      /**
       * Справочник имён областей пишется **до** выгрузки заметок (AD-24).
       *
       * Порядок не косметический: имя папки нужно строке корзины, которая
       * читается из той же базы, и запись после заметок оставила бы окно, в
       * котором строки уже есть, а подписи к ним — ещё нет.
       *
       * Откуда берётся список. Если личный workspace резолвился на этом проходе,
       * список уже прочитан (`collectWorkspaces`) — второй запрос не нужен. Если
       * workspace восстановлен из локальной проекции, список в этой сессии ещё не
       * читался: его приносит первый включённый проход. Отказ этого добора не
       * роняет проход — справочник кеш имён (AD-24), строки заметок важнее, а
       * следующий проход попробует снова.
       *
       * Поколение и проход проверяются непосредственно перед записью: между
       * прошлой проверкой и этим местом прошёл `openDatabase`, а logout в этом
       * окне снова заполнил бы сессионную таблицу после wipe (AD-36, AD-37).
       */
      if (collected === null && !directorySynced) {
        try {
          collected = await collectWorkspaces(options.client, {
            pageSize,
            signal: input.signal,
          });
        } catch {
          // Личная область уже известна — проход продолжается без имён.
          collected = null;
        }
      }

      if (collected !== null && !directorySynced) {
        assertSameEpoch(epoch, input.getEpoch);
        assertCurrentPass(passId);
        await upsertWorkspaceDirectory(db.driver, toWorkspaceDirectoryInputs(collected));
        directorySynced = true;
      }

      let cursor: string | null = null;
      let pages = 0;

      for (;;) {
        const page = await options.client.listNotes({
          workspaceId: passWorkspaceId,
          cursor,
          limit: pageSize,
          signal: input.signal,
        });
        pages += 1;

        // Проверка перед каждой записью: страница применяется целиком или не
        // применяется вовсе (AD-25, AD-36).
        assertSameEpoch(epoch, input.getEpoch);
        assertCurrentPass(passId);

        if (page.items.length > 0) {
          await upsertMany(db.driver, page.items.map(toNoteInput));
          appliedRows += page.items.length;
        }

        if (page.nextCursor === null) {
          break;
        }

        if (pages >= PROJECTION_MAX_PAGES) {
          throw new Error(`Note list exceeds ${PROJECTION_MAX_PAGES} pages`);
        }

        cursor = page.nextCursor;
      }

      // Версия проекции растёт только после того, как строки видны читателю
      // (см. `waitForVisibleRows`): иначе список перечитает пустую базу.
      await waitForVisibleRows(db.driver, passWorkspaceId, appliedRows);

      publish(passId, {
        ...snapshot,
        phase: 'ready',
        workspaceId: passWorkspaceId,
        workspaceError: null,
        error: null,
        appliedRows,
        revision: nextRevision(appliedRows),
      });
    } catch (error) {
      const revision = nextRevision(appliedRows);

      if (error instanceof WorkspaceResolutionError) {
        // Ноль или больше одного личного workspace: терминально, без ретрая и
        // без «взять первый». Сессия при этом остаётся `AUTHENTICATED` (AC1).
        publish(passId, {
          ...snapshot,
          phase: 'missing',
          workspaceId: null,
          workspaceError: error.code,
          error: null,
          appliedRows: 0,
          revision,
        });
        return;
      }

      if (error instanceof StaleProjectionError) {
        // Ответ устарел: либо пользователь вышел посреди прохода (поколение
        // сменилось), либо состояние уже забыто сбросом. Применять нечего, а
        // ошибки показывать некому (AD-36) — но и чужой workspace в снимке
        // оставлять нельзя: следующий вход обязан перерезолвить workspace.
        if (passId !== pass) {
          return;
        }

        forgetProjection();
        return;
      }

      // Сеть или контракт: прочитанное остаётся на месте, ничего не стирается
      // и не превращает список в пустой (AC7, AD-24). Когда workspace уже
      // известен, фаза остаётся `ready`: список читается из SQLite.
      // Если он ещё не известен (резолв не дошёл до сервера), пробуем взять id
      // из уже материализованной проекции — иначе холодный старт без сети
      // показал бы пустой экран там, где строки лежат в базе.
      const restoredFromLocal =
        passId === pass && workspaceId === null ? await restoreFromLocalProjection() : false;

      publish(passId, {
        ...snapshot,
        phase: workspaceId === null ? 'error' : 'ready',
        workspaceSource: restoredFromLocal ? 'local' : snapshot.workspaceSource,
        error: describeError(error),
        appliedRows,
        revision,
      });
    }
  }

  /**
   * Ищет workspace в локальной проекции (AD-24, AC7).
   *
   * Читает только `notes`: никаких сетевых вызовов и никакого второго кэша —
   * проекция и есть реплика подтверждённого (AD-51). Строки ровно одного
   * workspace'а — значит он и есть личный workspace этого пользователя
   * (logout чистит таблицу, AD-37); двух и больше — не выбираем вовсе.
   */
  async function restoreFromLocalProjection(): Promise<boolean> {
    if (workspaceId !== null) {
      return true;
    }

    try {
      const db = await options.openDatabase();
      const rows = await db.driver.getAll<{ workspace_id: string }>(
        'SELECT workspace_id FROM notes GROUP BY workspace_id LIMIT 2',
      );

      const [row] = rows;
      if (rows.length !== 1 || row === undefined) {
        return false;
      }

      workspaceId = row.workspace_id;
      setSnapshot({
        ...snapshot,
        phase: 'ready',
        workspaceId,
        workspaceSource: 'local',
        error: null,
        revision: snapshot.revision + 1,
      });

      return true;
    } catch {
      // База ещё не открыта или недоступна — восстанавливать нечего.
      return false;
    }
  }

  function refresh(input: ProjectionRefreshInput): Promise<void> {
    const epoch = input.getEpoch?.() ?? null;

    // Смена поколения — смена пользователя: состояние прошлой сессии
    // забывается **до** любого запроса (AD-37). Проверка обязана быть здесь, а
    // не только в эффекте экрана: на `LOGGED_OUT`/`REJECTED` экран списка уже
    // размонтирован gate'ом, поэтому его эффект сброса не выполняется, и
    // движок-синглтон уносил бы `workspaceId` прошлого пользователя в
    // следующую сессию (404 `NOT_FOUND` по чужому workspace).
    if (projectionEpoch !== epoch) {
      forgetProjection();
      projectionEpoch = epoch;
    }

    // Single-flight (AC6): второй триггер ждёт тот же проход, а не начинает
    // второй — иначе две выгрузки шли бы параллельно и удваивали страницы.
    // Проход прошлого поколения сюда не попадает: его снял `forgetProjection`.
    if (inFlight !== null) {
      return inFlight;
    }

    if (!input.enabled) {
      // `DEGRADED`/`REJECTED`/`LOGGED_OUT`: сетевого обновления нет (AD-36).
      // Но экран обязан отрисоваться из базы (AD-24), поэтому id личного
      // workspace восстанавливается из уже материализованной проекции.
      return restoreFromLocalProjection().then(() => undefined);
    }

    const passId = (pass += 1);

    let current: Promise<void>;
    current = runRefresh(input, passId, epoch).finally(() => {
      // Снимает только свой проход: более новый уже мог занять `inFlight`.
      if (inFlight === current) {
        inFlight = null;
      }
    });
    inFlight = current;

    return current;
  }

  function start(getInput: () => ProjectionRefreshInput): () => void {
    stopListening?.();

    const subscription = options.appState?.addEventListener('change', (state) => {
      if (state !== 'active') {
        return;
      }

      void refresh(getInput());
    });

    stopListening = () => {
      subscription?.remove?.();
      stopListening = null;
    };

    return stopListening;
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
    restoreFromLocalProjection,
    start,
    reset: () => {
      stopListening?.();
      // Поколение тоже забывается: следующий проход обязан считать, что
      // состояние ему не принадлежит, и перерезолвить workspace (AD-37).
      projectionEpoch = null;
      forgetProjection();
    },
  };
}
