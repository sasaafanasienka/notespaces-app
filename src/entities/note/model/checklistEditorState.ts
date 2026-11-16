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
 * `checked` здесь только отображается: авторитет режима (документ или overlay
 * occurrence) выбирает S3, и второй резолвер в этой стори не появляется.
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
  /** `checked` из ридера: в S2 только отображается (авторитет — S3). */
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
}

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
  /** Правка пунктов доступна (схема известна и чтение прошло, AC5). */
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
}

/** Вход решения: тип заметки, версия схемы и результат чтения (AC1, AC5). */
export interface ChecklistEditorStateInput {
  /** `notes.type`; править пункты можно только у `CHECKLIST`. */
  readonly noteType: string;
  /** `meta.schemaVersion`; `null` — документ вне схемы. */
  readonly schemaVersion: number | null;
  /** Что вернул порт; `null` — документа ещё нет. */
  readonly read: ChecklistEditorRead | null;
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

  const emptyCounts: ChecklistEditorCounts = { items: 0, checked: 0 };
  const noActions = {
    canAdd: false,
    canEditText: false,
    canRemove: false,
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
      ...noActions,
    };
  }

  const rows: readonly ChecklistEditorRow[] = input.read.items.map((item, position) => ({
    id: item.id,
    text: item.text,
    checked: item.checked,
    position,
  }));

  return {
    kind: 'items',
    rows,
    counts: countsOf(rows),
    empty: rows.length === 0,
    editable: editability.editable,
    readOnlyReason: editability.reason,
    refusalCode: null,
    refusalText: null,
    canAdd: editability.editable,
    canEditText: editability.editable,
    canRemove: editability.editable,
  };
}
