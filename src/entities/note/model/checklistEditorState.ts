/**
 * Чистая модель экрана чек-листа (E9-S2, AC1, AC5, AC6; AD-38, AD-41, AD-43, AD-50).
 *
 * Зачем отдельная функция, а не ветвления в JSX. Рендерера в закреплённом стеке
 * нет (`react-test-renderer`/`@testing-library/react-native` отсутствуют), поэтому
 * всё, что экран решает — порядок строк, пустое состояние, доступность действий,
 * отказ чтения, — живёт здесь и проверяется без React. JSX получает готовое
 * решение и не разбирает коды: код отказа уже превращён в текст поля `refusalText`
 * (он равен коду — «код как есть», AD-38), а доступность — в три boolean.
 *
 * Три состояния, а не два:
 * - `items` — документ прочитан, строки в порядке документа (пустой список — это
 *   `empty`, состояние «Добавить пункт», а не ошибка и не пустой экран);
 * - `refused` — документ не проходит схему v1: типизированный отказ чтения кодом
 *   как есть и read-only. Документ не «чинится» (AD-43) и не показывается пустым:
 *   иначе пользователь увидел бы «пунктов нет» там, где они есть;
 * - `unavailable` — документа (порта) ещё нет: экран не открыт, действий нет.
 *
 * Чего здесь нет. Ни `Y.Doc`, ни `Y.Text`, ни записи: модель читает значения,
 * которые ей отдали, и не держит ссылок на Yjs-объекты. Строки — копии (`id`,
 * `text`, `checked`, `position`), поэтому экран не может «случайно» поправить
 * документ через строку списка (AD-27, AD-41).
 *
 * `checked` приходит с авторитетом (E9-S3): режим — `document`, `overlay` или
 * `unsupported` — решает одна чистая функция `checklistCheckAction` поверх
 * `resolveChecklistAuthority`, а модель только переводит режим в доступность
 * (`canToggle`) и следующее значение. Второго резолвера здесь нет.
 */

import {
  resolveChecklistEditability,
  type NoteEditabilityReason,
} from '@/shared/lib/content';

/** Пункт глазами экрана: те же три поля контракта, без Yjs-объектов (AC1). */
export interface ChecklistEditorItem {
  /** `id` пункта: неизменяем и не переиспользуется. */
  readonly id: string;
  /** Текст пункта; пустая строка — пустое поле ввода, а не исчезнувшая строка. */
  readonly text: string;
  /** `checked` из ридера: в режиме `overlay` документа не читается вовсе (AD-20). */
  readonly checked: boolean;
}

/**
 * Исход чтения пунктов портом сессии (AC1, AC5).
 *
 * `ok: false` — типизированный отказ чтения: код уходит на экран как есть, без
 * маппинга на «известную» причину (AD-38). Чтение никогда не меняет документ.
 */
export type ChecklistEditorRead =
  | { readonly ok: true; readonly items: readonly ChecklistEditorItem[] }
  | { readonly ok: false; readonly code: string };

/** Строка списка: пункт плюс его позиция в документе (AC1). */
export interface ChecklistEditorRow extends ChecklistEditorItem {
  /**
   * Позиция в `items` (0-based).
   *
   * Хранится, чтобы порядок был виден и проверяем: строки не сортируются ни по
   * `id`, ни по тексту — порядок документа и есть порядок списка.
   */
  readonly position: number;
  /** Можно ли поднять пункт: он не первый и правка разрешена (E9-S3, AC5). */
  readonly canMoveUp: boolean;
  /** Можно ли опустить пункт: он не последний и правка разрешена (E9-S3, AC5). */
  readonly canMoveDown: boolean;
  /** Значение, которое запишет переключатель: `checked` берётся с авторитетом (AC3). */
  readonly nextChecked: boolean;
}

/**
 * Режим авторитета `checked` (E9-S3, AC3, AC4; AD-20, AD-49).
 *
 * Ровно три значения: `document` — авторитетен `checked` документа (нет расписания
 * или `ONE_TIME`), `overlay` — авторитетен overlay дня (`CHECKLIST` + `RECURRING`),
 * `unsupported` — значение вне контракта (AD-38). Режим приходит снаружи готовым
 * решением (`checklistCheckAction`), модель его не выводит: второго резолвера
 * авторитета не появляется.
 */
export const CHECKLIST_CHECK_MODES = ['document', 'overlay', 'unsupported'] as const;

/** Режим авторитета `checked`. */
export type ChecklistCheckMode = (typeof CHECKLIST_CHECK_MODES)[number];

/** Режим, в котором читаются пункты: тот же словарь (AD-20). */
export type ChecklistCheckReadMode = ChecklistCheckMode;

/** Вид состояния экрана чек-листа (AC1, AC5). */
export const CHECKLIST_EDITOR_KINDS = ['items', 'refused', 'unavailable'] as const;

/** Вид состояния экрана чек-листа. */
export type ChecklistEditorKind = (typeof CHECKLIST_EDITOR_KINDS)[number];

/** Счётчики для диагностики: без текста пунктов (AD-39). */
export interface ChecklistEditorCounts {
  /** Число пунктов в документе. */
  readonly items: number;
  /** Сколько из них с `checked = true` (только отображение, AD-49). */
  readonly checked: number;
}

/**
 * Готовое решение экрана (AC1, AC5, AC6).
 *
 * Поля намеренно плоские: экран не ветвится по коду отказа и не вычисляет
 * доступность сам — он читает `kind`, `rows`, `empty` и три boolean.
 */
export interface ChecklistEditorState {
  /** Что показывать: строки, отказ чтения или «документа ещё нет». */
  readonly kind: ChecklistEditorKind;
  /** Строки в порядке документа; у отказа и недоступности — пусто. */
  readonly rows: readonly ChecklistEditorRow[];
  /** Счётчики для диагностики (AD-39). */
  readonly counts: ChecklistEditorCounts;
  /** Пустой чек-лист: состояние «Добавить пункт», а не ошибка (AC1). */
  readonly empty: boolean;
  /** Правка пунктов доступна: схема известна, чтение прошло и коллизии нет (AC5; E10-S4). */
  readonly editable: boolean;
  /** Почему правка выключена; `null` — доступна (AD-43). */
  readonly readOnlyReason: NoteEditabilityReason | null;
  /** Код отказа чтения как есть; `null` — отказа нет (AD-38). */
  readonly refusalCode: string | null;
  /** Текст отказа чтения — сам код, без выдуманного текста (AC5). */
  readonly refusalText: string | null;
  /** Можно ли добавить пункт. */
  readonly canAdd: boolean;
  /** Можно ли править текст существующих пунктов. */
  readonly canEditText: boolean;
  /** Можно ли удалять пункты. */
  readonly canRemove: boolean;
  /** Режим авторитета `checked`, по которому прочитаны строки (E9-S3, AC3, AC4). */
  readonly checkMode: ChecklistCheckMode;
  /**
   * Можно ли переставлять пункты **вообще** (E10-S3, AC2, AC5; AD-4).
   *
   * Отдельный boolean, а не «посмотреть на `rows[0].canMoveUp`»: перестановка
   * запрещена и тогда, когда двигать нечего (один пункт), и тогда, когда в заметке
   * есть другой клиент. Срез действий и экран читают одно решение, а не
   * пересчитывают политику каждый по-своему.
   *
   * `false` при `peerCount > 0` — то есть когда сессия видит другого клиента:
   * перестановка пересоздаёт пункт с тем же `id`, и одновременная перестановка
   * двух клиентов дала бы документ вне схемы (вариант A отказывает, а не мержит).
   */
  readonly canReorder: boolean;
  /**
   * Можно ли переключать отметку **здесь** (E9-S3, AC3).
   *
   * Только в режиме `document`: в режиме `overlay` авторитетен overlay дня, и
   * экран заметки не имеет выбранной даты, поэтому документ не пишется вовсе
   * (AD-20, AD-49). `false` — переключатель недоступен, рядом стоит причина.
   */
  readonly canToggle: boolean;
  /**
   * Правка сохранена на устройстве, но ещё не передана серверу (E9-S5, AC1).
   *
   * Не ошибка и не потеря: `yjs_updates` содержит байты правки, документ и текст
   * пунктов на месте, и переотправка произойдёт на ближайшем `connected` (AD-5,
   * AD-30). Поэтому это отдельное состояние экрана, а не `refusalCode` и не
   * `readOnlyReason`: список остаётся редактируемым.
   *
   * Числа строк здесь нет намеренно: точное число знает только чтение хвоста, а
   * после отказа отправки оно неизвестно, и «1» было бы догадкой (AD-39 — наружу
   * уходят только счётчики, которые действительно посчитаны).
   */
  readonly pendingSend: boolean;
  /**
   * Код коллизии документа; `null` — коллизии нет (E10-S4, AC4, AC5; AD-43).
   *
   * Пока код не `null`, экран read-only: входящая правка отвергнута по форме, и
   * продолжать писать в расходящийся документ нельзя. Строки при этом остаются в
   * `rows` — read-only не значит «пусто»; доступность решает `editable` и
   * `can*`, а не разметка. Поле приходит из снимка сессии, модель его не выводит.
   */
  readonly collisionCode: string | null;
}

/** Вход решения: тип заметки, версия схемы и результат чтения (AC1, AC5). */
export interface ChecklistEditorStateInput {
  /** `notes.type`; править пункты можно только у `CHECKLIST`. */
  readonly noteType: string;
  /** `meta.schemaVersion`; `null` — документ вне схемы. */
  readonly schemaVersion: number | null;
  /** Что вернул порт; `null` — документа ещё нет. */
  readonly read: ChecklistEditorRead | null;
  /**
   * Режим авторитета `checked` (E9-S3, AC3, AC4).
   *
   * Необязателен и по умолчанию `document` — поведение S2 для вызовов без
   * контекста расписания (тесты модели, другие экраны). Экран всегда передаёт
   * настоящее решение `checklistCheckAction`.
   */
  readonly checkMode?: ChecklistCheckMode;
  /**
   * Есть правка, которую сокет ещё не принял (E9-S5, AC1).
   *
   * Приходит из снимка сессии (`NoteSessionView.pendingSend`), а не считается
   * здесь: точное число ожидающих строк знает только контентный слой. Модель
   * только переводит факт в состояние экрана — «сохранено, ждёт отправки».
   * Необязателен: без него поведение S2–S4 (флага нет).
   */
  readonly pendingSend?: boolean;
  /**
   * Сколько **чужих** клиентов видит сессия (E10-S3, AC2; AD-4).
   *
   * Необязателен и по умолчанию `0` — поведение E9: доступность перестановки
   * решает позиция. `> 0` — перестановка недоступна (вариант A), остальные
   * действия не меняются. Число приходит из снимка сессии, а не считается здесь:
   * awareness — свойство соединения, а не документа (AD-33).
   */
  readonly peerCount?: number;
  /**
   * Код коллизии документа (E10-S4, AC4, AC5).
   *
   * Необязателен и по умолчанию `null` — поведение E9: доступность решает схема и
   * позиция. Заданный код выключает правку целиком (`editable` и все `can*`), но
   * строки остаются: документ клиента валиден, отвергнут входящий апдейт.
   */
  readonly collisionCode?: string | null;
}

/** Счётчики по строкам: число пунктов и число отмеченных. */
function countsOf(rows: readonly ChecklistEditorRow[]): ChecklistEditorCounts {
  let checked = 0;

  for (const row of rows) {
    if (row.checked) checked += 1;
  }

  return { items: rows.length, checked };
}

/**
 * Решает, что видит пользователь (AC1, AC5, AC6).
 *
 * Функция тотальна: неизвестный тип заметки — отказ через предикат контентного
 * слоя, `null` вместо результата чтения — «документа ещё нет», а не пустой список.
 * Порядок строк — позиция в документе; сортировки нет ни одной.
 */
export function resolveChecklistEditorState(
  input: ChecklistEditorStateInput,
): ChecklistEditorState {
  const editability = resolveChecklistEditability({
    noteType: input.noteType,
    schemaVersion: input.schemaVersion,
  });

  // Режим авторитета — готовое решение снаружи (E9-S3, AC3, AC4). Модель не
  // выводит его из типа заметки и вида расписания: это делает одна чистая функция
  // `checklistCheckAction` поверх `resolveChecklistAuthority` (AD-20, AD-49).
  const checkMode: ChecklistCheckMode = input.checkMode ?? 'document';

  // Переключатель пишет `checked` только там, где документ авторитетен: в режиме
  // overlay экран заметки не имеет выбранного дня, и запись в документ была бы
  // вторым источником правды, который контракт игнорирует (AD-20, AD-49).
  // С E10-S4 он выключается и активной коллизией: read-only — это ни одного
  // действия, а не «все, кроме отметки».
  const collisionCode = input.collisionCode ?? null;
  const editable = editability.editable && collisionCode === null;
  const canToggle = editable && checkMode === 'document';

  // Флаг «ещё не передано» — готовый факт из сессии (E9-S5, AC1): модель не
  // считает строки хвоста и не читает базу. Без него поведение S2–S4.
  const pendingSend = input.pendingSend === true;

  // Политика варианта A на уровне модели (E10-S3, AC2): перестановка запрещена,
  // пока сессия видит другого клиента. Второго правила здесь нет — решение уже
  // принято публикацией `checklistPeers` и функцией `resolveReorderPolicy` в двери;
  // модель только переводит число в доступность, как и `checked` — в `canToggle`.
  const peerCount = typeof input.peerCount === 'number' ? input.peerCount : 0;
  const noPeers = !(peerCount > 0);

  const emptyCounts: ChecklistEditorCounts = { items: 0, checked: 0 };
  const noActions = {
    canAdd: false,
    canEditText: false,
    canRemove: false,
    canToggle: false,
    canReorder: false,
  } as const;

  if (input.read === null) {
    return {
      kind: 'unavailable',
      rows: [],
      counts: emptyCounts,
      empty: false,
      editable: false,
      readOnlyReason: editability.reason,
      refusalCode: null,
      refusalText: null,
      checkMode,
      pendingSend,
      collisionCode,
      ...noActions,
    };
  }

  if (!input.read.ok) {
    // Отказ чтения: код как есть и read-only. Правка выключена независимо от
    // версии схемы: документ, не проходящий v1, не «починится» первой правкой
    // (AD-43), а кнопки, которые ничего не сделают, — ложь.
    return {
      kind: 'refused',
      rows: [],
      counts: emptyCounts,
      empty: false,
      editable: false,
      readOnlyReason: editability.reason,
      refusalCode: input.read.code,
      refusalText: input.read.code,
      checkMode,
      pendingSend,
      collisionCode,
      ...noActions,
    };
  }

  const itemCount = input.read.items.length;

  const rows: readonly ChecklistEditorRow[] = input.read.items.map((item, position) => ({
    id: item.id,
    text: item.text,
    checked: item.checked,
    position,
    // Доступность перестановки — решение модели, а не `disabled`-логика в
    // разметке (E9-S3, AC5): первый пункт не поднимается, последний не опускается.
    // С E10-S3 оба условия умножаются на политику варианта A: пока сессия видит
    // другого клиента, переставлять нельзя ни один пункт (AC2). С E10-S4 — и на
    // отсутствие коллизии входящего апдейта.
    canMoveUp: editable && noPeers && position > 0,
    canMoveDown: editable && noPeers && position < itemCount - 1,
    nextChecked: !item.checked,
  }));

  return {
    kind: 'items',
    rows,
    counts: countsOf(rows),
    empty: rows.length === 0,
    editable,
    readOnlyReason: editability.reason,
    refusalCode: null,
    refusalText: null,
    checkMode,
    pendingSend,
    collisionCode,
    canAdd: editable,
    canEditText: editable,
    canRemove: editable,
    canToggle,
    // Общий запрет перестановки при видимом соседе (E10-S3, AC2): не зависит от
    // числа строк, поэтому отдельный boolean, а не вывод из `rows`.
    canReorder: editable && noPeers,
  };
}
