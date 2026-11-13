/**
 * Предикат редактируемости заметки: `TEXT` и известная схема (E4-S4, AC4, AC1;
 * AD-43, AD-50).
 *
 * Почему отдельный модуль, а не ветка в экране. «Можно ли писать» — решение
 * контентного слоя: оно складывается из `notes.type` (проекция) и
 * `meta.schemaVersion` (документ). Странице запрещено импортировать движок и
 * читать `meta` (AD-50), а переписанное в экране правило разошлось бы с guard'ом
 * схемы молча. Поэтому решение живёт здесь, а наружу уходит один вызов через
 * публичный API контентного слоя.
 *
 * Версия схемы не дублируется литералом: сравнение идёт с
 * `DOCUMENT_SCHEMA_VERSION`, а само значение читает `readDocumentSchemaVersion`
 * (`./schema.ts`) через `readDocumentShape`. Второго литерала версии в `src` нет —
 * это доказывает тест-скан `document/__tests__/editability.test.ts`.
 *
 * Два вида отказа различаются не для красоты, а потому что они по-разному
 * выглядят для пользователя:
 * - `SCHEMA_UNSUPPORTED` — документ этой сборкой не понимается (неизвестная
 *   версия или форма вне v1). Это полоска read-only по схеме (UX-DR3);
 * - `NOTE_TYPE_UNSUPPORTED` — заметка не `TEXT` (чек-лист). Это штатный нативный
 *   read-only (FR11, UX-DR4): полоски нет, потому что «схема не поддерживается»
 *   здесь было бы неправдой.
 *
 * Функция тотальна (AD-38): неизвестный тип заметки — отказ, а не «попробуем».
 */

import { DOCUMENT_SCHEMA_VERSION } from './schema';

/** Почему правка недоступна (код, не строка — AD-38). */
export type NoteEditabilityReason = 'SCHEMA_UNSUPPORTED' | 'NOTE_TYPE_UNSUPPORTED';

/** Вход решения: тип заметки из проекции и версия схемы документа. */
export interface NoteEditabilityInput {
  /** `notes.type`; редактор существует только для `TEXT` (UX-DR4). */
  readonly noteType: string;
  /**
   * `meta.schemaVersion` открытого документа или `null`, если документ не
   * проходит схему (`readDocumentSchemaVersion`).
   */
  readonly schemaVersion: number | null;
}

/**
 * Решение: править можно или нет, и если нет — почему.
 *
 * Объединение дискриминировано по `editable`: у отказа причина всегда есть, у
 * разрешения её нет. Так вызывающий не может «забыть» причину отказа и не пишет
 * `?? 'что-нибудь'` — второй код, которого нет в системе.
 */
export type NoteEditability =
  | { readonly editable: true; readonly reason: null }
  | { readonly editable: false; readonly reason: NoteEditabilityReason };

/**
 * Решает, доступна ли правка (AC1, AC4).
 *
 * Порядок проверок: сначала тип заметки, потом схема. Чек-лист с неизвестной
 * схемой остаётся чек-листом — ему и так положен нативный read-only без полоски,
 * и вторая причина ничего бы не изменила.
 */
export function resolveNoteEditability(input: NoteEditabilityInput): NoteEditability {
  if (input.noteType !== 'TEXT') {
    return { editable: false, reason: 'NOTE_TYPE_UNSUPPORTED' };
  }

  if (input.schemaVersion !== DOCUMENT_SCHEMA_VERSION) {
    return { editable: false, reason: 'SCHEMA_UNSUPPORTED' };
  }

  return { editable: true, reason: null };
}
