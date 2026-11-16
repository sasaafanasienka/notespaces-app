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
 * С E9-S2 здесь живёт **второй** предикат — `resolveChecklistEditability`. Он
 * отвечает на другой вопрос («можно ли править пункты чек-листа») и не меняет
 * ответ первого: `TEXT`-редактор на чек-листе по-прежнему не включается, а
 * чек-лист получает свои действия без WebView (AD-27). Две функции с одним
 * словарём причин — не второй источник правды, а два разных гейта одного правила
 * «схема известна».
 *
 * Функции тотальны (AD-38): неизвестный тип заметки — отказ, а не «попробуем».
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

/** Вход второго предиката: тот же состав, что у `TEXT`-редактора (AD-43). */
export interface ChecklistEditabilityInput {
  /** `notes.type`; править пункты можно только у `CHECKLIST`. */
  readonly noteType: string;
  /** `meta.schemaVersion` открытого документа или `null` (документ вне схемы). */
  readonly schemaVersion: number | null;
}

/** Решение для чек-листа: дискриминировано по `editable`, как у `TEXT`. */
export type ChecklistEditability = NoteEditability;

/**
 * Второй предикат — для чек-листа (E9-S2, AC1, AC5; AD-43, AD-50).
 *
 * Почему не ослаблен первый. `resolveNoteEditability` отвечает на вопрос «включать
 * ли `TEXT`-редактор», и для чек-листа верный ответ — «нет» (`NOTE_TYPE_UNSUPPORTED`):
 * редактор чек-листа нативный, WebView в нём не участвует (AD-27). Если бы предикат
 * начал пускать чек-лист, страница получила бы WebView с `TEXT`-схемой и потеряла
 * бы пункты. Поэтому вопрос «можно ли править пункты» задаётся отдельно, тем же
 * составом входа и тем же словарём причин: неизвестная схема — `SCHEMA_UNSUPPORTED`
 * (существующая полоска read-only), не чек-лист — `NOTE_TYPE_UNSUPPORTED`.
 *
 * Функция тотальна (AD-38): `null` вместо версии — отказ, а не «попробуем».
 */
export function resolveChecklistEditability(
  input: ChecklistEditabilityInput,
): ChecklistEditability {
  if (input.noteType !== 'CHECKLIST') {
    return { editable: false, reason: 'NOTE_TYPE_UNSUPPORTED' };
  }

  if (input.schemaVersion !== DOCUMENT_SCHEMA_VERSION) {
    return { editable: false, reason: 'SCHEMA_UNSUPPORTED' };
  }

  return { editable: true, reason: null };
}
