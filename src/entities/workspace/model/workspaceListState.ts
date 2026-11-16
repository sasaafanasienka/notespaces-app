/**
 * Чистое ядро списка workspace'ов (E8-S1, AC1, AC2, AC7, AC8; AD-38, AD-51).
 *
 * Состояние читается из сервера и живёт только здесь: ни SQLite, ни модульной
 * переменной, ни `globalThis` (AD-51). Функция `buildWorkspaceListState` —
 * чистая: экран и тест получают одно и то же решение из одних и тех же входов,
 * а рендерера в стеке нет, поэтому проверить состояние можно только так.
 *
 * Пять состояний и почему их именно пять:
 * - `loading` — проход идёт; пустой экран в это время был бы догадкой;
 * - `ready` — есть что показать (личная строка и общие отдельно);
 * - `empty` — доступных областей ноль: легальное состояние, не ошибка (AC8);
 * - `error` — проход не удался; текст и повтор даёт `WorkspaceListFailure`;
 * - `unsupported` — сервер прислал `kind`/`role`/`lifecycle`, которых эта
 *   сборка не знает: показать такую строку значит соврать о правах (AD-38).
 *
 * Предел прохода и отказ на нём живут в клиенте (`WorkspacePageLimitError`):
 * `PROJECTION_MAX_PAGES` объявлен в `shared/lib/sync`, который сам импортирует
 * `shared/api`, поэтому число передаёт срез, а клиент не заводит второго
 * литерала «1000» (NFR5). Здесь отказ классифицируется — экран различает
 * «сервер зациклил курсор» (повтор бесполезен) и «сеть упала» (повтор осмыслен).
 */

import { ApiError, WorkspacePageLimitError, type Workspace } from '@/shared/api';

import {
  isSupportedWorkspace,
  workspaceCapabilities,
  type WorkspaceCapabilities,
  type WorkspaceUnsupportedField,
} from './workspaceCapabilities';

/** Фаза списка: ровно то, что показывает экран. */
export type WorkspaceListPhase = 'loading' | 'ready' | 'empty' | 'error' | 'unsupported';

/** Класс отказа прохода; `code` уточняет его, если сервер прислал `Problem`. */
export type WorkspaceListFailureKind =
  | 'network'
  | 'page-limit'
  | 'invalid-response'
  | 'aborted'
  | 'problem';

/** Типизированный отказ чтения списка (AD-38). */
export interface WorkspaceListFailure {
  readonly kind: WorkspaceListFailureKind;
  /**
   * Код отказа: `Problem.code` контракта, код самого клиента (`UNSUPPORTED`,
   * `INVALID_REQUEST`) или `WORKSPACE_LIST_PAGE_LIMIT` для предела прохода.
   * `null` — у сетевого отказа кода нет.
   */
  readonly code: string | null;
  /** Осмыслен ли повтор: сеть — да, зацикленный курсор — нет (AC1). */
  readonly repeatable: boolean;
  /** Текст для экрана; без тел запросов и адресов (AD-39). */
  readonly text: string;
}

/** Строка списка: одна рабочая область и её возможности (AC8). */
export interface WorkspaceRow {
  readonly id: string;
  readonly name: string;
  readonly kind: 'personal' | 'shared';
  readonly role: 'owner' | 'member';
  /**
   * Жизненный цикл области из контракта (E8-S6, AC3, AC6).
   *
   * Нужен выбору активного workspace: правило «выбранный должен быть `READY`»
   * проверяется состоянием, а не правом. Значение сюда доходит только
   * провалидированным: незнакомый `lifecycle` превращает весь список в
   * `Unsupported` и строк не создаёт (AD-38).
   */
  readonly lifecycle: 'READY' | 'DELETING' | 'TOMBSTONED';
  readonly capabilities: WorkspaceCapabilities;
}

/** Состояние списка целиком. */
export interface WorkspaceListState {
  readonly phase: WorkspaceListPhase;
  /** Все строки в порядке сервера. */
  readonly rows: readonly WorkspaceRow[];
  /** Личные области: их показываем отдельно (AC8). */
  readonly personal: readonly WorkspaceRow[];
  /** Общие области: своими строками (AC8). */
  readonly shared: readonly WorkspaceRow[];
  /** Отказ прохода; `null` — проход удался или ещё идёт. */
  readonly error: WorkspaceListFailure | null;
  /** Незнакомое поле первой нераспознанной области (AD-38). */
  readonly unsupportedField: WorkspaceUnsupportedField | null;
  /** Сколько строк показано (счётчик, не «сколько всего» сервера). */
  readonly count: number;
}

/** Вход решения: три вещи, которые знает контроллер списка. */
export interface WorkspaceListInput {
  /** Проход идёт прямо сейчас. */
  readonly loading: boolean;
  /** Отказ прошлого прохода; `null` — не было. */
  readonly failure: WorkspaceListFailure | null;
  /** Прочитанные элементы в порядке сервера. */
  readonly items: readonly Workspace[];
}

/**
 * Текст отказа по умолчанию: пустая строка в состоянии ошибки запрещена.
 *
 * Ни `Problem.detail`, ни имени сервера в текст не попадает: `detail` — это
 * серверная строка, а `AD-39` требует в UI только коды и счётчики.
 */
const NETWORK_FAILURE_TEXT = 'Нужно соединение с сервером — список рабочих областей не прочитан.';

/** Сеть недоступна: повтор осмыслен, когда соединение вернётся. */
function networkFailure(): WorkspaceListFailure {
  return {
    kind: 'network',
    code: null,
    repeatable: true,
    text: NETWORK_FAILURE_TEXT,
  };
}

/**
 * Статусы, при которых сервер сам просит повторить (AC1, AD-38).
 *
 * Те же два статуса, по которым `ApiError` выставляет `retryable`
 * (`isRetryableStatus`: `429` и `503`). Здесь они названы числом, а не
 * импортированной функцией, ровно потому, что это **контрактные числа**
 * (`NFR5`): исключение и повтор объявлены в `openapi.yaml`, а не выведены в
 * клиенте.
 */
function isRepeatableStatus(status: number | undefined): boolean {
  return status === 429 || status === 503;
}

/**
 * Классифицирует отказ прохода (AC1, AD-38).
 *
 * Решение принимается по типу и коду, а не по тексту сообщения: `page-limit`
 * повторять нельзя (сервер вернёт тот же курсор), `network` — можно, а
 * неизвестный `Problem.code` остаётся `UNSUPPORTED` и не маппится в «повторим».
 */
export function describeWorkspaceListFailure(error: unknown): WorkspaceListFailure {
  if (error instanceof WorkspacePageLimitError) {
    return {
      kind: 'page-limit',
      code: error.code,
      repeatable: false,
      text:
        `Проход по списку остановлен на ${error.pages} страницах: сервер вернул тот же курсор. ` +
        'Повтор не поможет — нужен ответ сервера с другим курсором.',
    };
  }

  if (error instanceof ApiError) {
    if (error.kind === 'aborted') {
      return { kind: 'aborted', code: 'INVALID_REQUEST', repeatable: false, text: 'Запрос отменён.' };
    }

    if (error.kind === 'network') {
      return networkFailure();
    }

    if (error.kind === 'invalid-response') {
      return {
        kind: 'invalid-response',
        code: error.code ?? 'INVALID_REQUEST',
        repeatable: false,
        text: 'Ответ сервера не соответствует контракту — список не прочитан.',
      };
    }

    const code = error.code ?? 'UNSUPPORTED';

    return {
      kind: 'problem',
      code,
      repeatable: isRepeatableStatus(error.status),
      text: `Сервер отказал: ${code}.`,
    };
  }

  // Неизвестный отказ не выдаётся за сетевой: «нет связи» — конкретная причина,
  // и подменять ею дефект контроллера значило бы обещать повтор там, где его
  // никто не проверял (AD-38).
  return {
    kind: 'invalid-response',
    code: 'UNSUPPORTED',
    repeatable: false,
    text: 'Не удалось прочитать список рабочих областей.',
  };
}

/** Пустое состояние: до первого прохода `loading` уже выставлен контроллером. */
const NO_ROWS: readonly WorkspaceRow[] = [];

/**
 * Собирает состояние списка (AC1, AC7, AC8).
 *
 * Порядок проверок значим: сначала «идёт проход» (старые строки не выдают себя
 * за свежие), затем отказ, затем нераспознанное значение, затем пустота.
 * `unsupported` проверяется до `empty`: список из одной незнакомой области — не
 * «пусто», а «эта сборка не понимает ответ».
 */
export function buildWorkspaceListState(input: WorkspaceListInput): WorkspaceListState {
  const { loading, failure, items } = input;

  if (loading) {
    return {
      phase: 'loading',
      rows: NO_ROWS,
      personal: NO_ROWS,
      shared: NO_ROWS,
      error: null,
      unsupportedField: null,
      count: 0,
    };
  }

  if (failure !== null) {
    return {
      phase: 'error',
      rows: NO_ROWS,
      personal: NO_ROWS,
      shared: NO_ROWS,
      error: failure,
      unsupportedField: null,
      count: 0,
    };
  }

  const rows: WorkspaceRow[] = [];

  for (const item of items) {
    const capabilities = workspaceCapabilities(item);

    // Незнакомое значение — не строка с угаданными правами (AD-38): список
    // честно говорит, чего он не понимает, и не показывает остальное как
    // «всё в порядке».
    if (!isSupportedWorkspace(capabilities)) {
      return {
        phase: 'unsupported',
        rows: NO_ROWS,
        personal: NO_ROWS,
        shared: NO_ROWS,
        error: null,
        unsupportedField: capabilities.unsupportedField,
        count: 0,
      };
    }

    rows.push({
      id: item.id,
      name: item.name,
      kind: capabilities.kind,
      role: capabilities.role,
      // Значение уже провалидировано `workspaceCapabilities` выше: незнакомый
      // `lifecycle` вернул бы `Unsupported` и до строки не дошёл (AD-38).
      lifecycle: item.lifecycle,
      capabilities,
    });
  }

  if (rows.length === 0) {
    return {
      phase: 'empty',
      rows: NO_ROWS,
      personal: NO_ROWS,
      shared: NO_ROWS,
      error: null,
      unsupportedField: null,
      count: 0,
    };
  }

  return {
    phase: 'ready',
    rows,
    personal: rows.filter((row) => row.kind === 'personal'),
    shared: rows.filter((row) => row.kind === 'shared'),
    error: null,
    unsupportedField: null,
    count: rows.length,
  };
}
