/**
 * Порт моста для виджета `editor-host` (E4-S2; AD-27, AD-50).
 *
 * Почему порт создаётся здесь, а не в виджете. Виджету запрещено импортировать
 * `shared/lib` (Steiger `local/pages-no-shared-lib`, AD-50), поэтому протокол
 * моста, константы чанка и ассет редактора он получить может только пропсами от
 * страницы, а страница — только через публичный API `entities/*`. Здесь и живёт
 * вся композиция: движок контента снизу, чистый контракт наружу.
 *
 * Почему гейт здесь. «Редактор включается только при `noteType === 'TEXT'` и
 * известной схеме» (AC5) — решение контентного слоя, а не страницы: `schemaVersion`
 * читается из `meta` документа, а не из вёрстки. Само решение с E4-S4 принимает
 * предикат `resolveNoteEditability` — тот же, что отвергает правку на живом пути;
 * здесь он только читается на монтировании. Неизвестная версия и чужой тип дают
 * `null` — страница показывает нативный read-only (UX-DR4), и второго экрана для
 * этого не заводится.
 *
 * Чего порт не делает: не пишет в `yjs_updates` и не шлёт кадры (S3), не решает,
 * что хранить, и не открывает соединений (AD-27, AD-33).
 */

import { EDITOR_WEB_BUNDLE_HTML } from '../../../../assets/editor/editor-web.bundle';
import {
  allocateMirrorClientId,
  createEditorBridgeSession,
  resolveNoteEditability,
  type EditorBridgeReceive,
} from '@/shared/lib/content';

import type { NoteSessionEditorDocument } from './noteSession';

/**
 * Ассет редактора — локальная строка HTML (OQ2, AD-43).
 *
 * Импорт живёт здесь, а не в виджете: сгенерированный ассет — часть контента, и
 * единственная дверь к нему для страницы — публичный API среза.
 */
export const EDITOR_WEB_HTML = EDITOR_WEB_BUNDLE_HTML;

/**
 * Контракт моста, который виджет получает пропсами.
 *
 * Ни одного типа из `shared/lib`: виджет получает готовые строки сообщений и
 * типизированный исход, поэтому не знает ни конверта, ни base64, ни размера
 * чанка. Совпадает по форме с `EditorHostBridge` виджета — совместимость
 * проверяет `tsc` на месте передачи пропсов.
 */
export interface EditorBridgePort {
  /** `clientID` зеркала: случаен, ≠ 1 и ≠ нативному (AC3). */
  readonly mirrorClientId: number;
  /** Полное состояние нативного документа: готовые сообщения (`document` + `end`). */
  encodeDocument(): readonly string[];
  /** Одно сообщение зеркала: применение к нативному `Y.Doc` или отказ. */
  receive(raw: unknown): EditorBridgeReceive;
  /** Живые обновления нативного документа → готовые сообщения для зеркала. */
  observe(listener: (messages: readonly string[]) => void): () => void;
}

/**
 * Создаёт порт моста или `null`, если редактору здесь не место (AC5).
 *
 * `document` берётся у контроллера открытой заметки: `null` — документа нет,
 * значит и моста нет.
 */
export function createEditorBridge(
  document: NoteSessionEditorDocument | null,
): EditorBridgePort | null {
  if (document === null) return null;

  // Гейт тот же, что у живого пути правки (E4-S4, AC4): предикат контентного
  // слоя решает «`TEXT` и известная схема», а не вторая копия сравнения версии.
  // Поэтому `null` здесь и отказ `SCHEMA_UNSUPPORTED` в `applyMirrorUpdate` — одно
  // правило, прочитанное в двух местах: на монтировании и на каждой транзакции.
  const editability = resolveNoteEditability({
    noteType: document.noteType,
    schemaVersion: document.schemaVersion,
  });

  if (!editability.editable) return null;

  const session = createEditorBridgeSession({
    direction: 'native',
    // Идентификатор зеркала назначает нативная сторона: в конверте для него нет
    // поля, а совпадение смешало бы структуры двух писателей (риск R6, AR2).
    clientId: allocateMirrorClientId(document.clientId),
    readState: () => document.readState(),
    applyState: (bytes: Uint8Array) => {
      document.applyMirrorUpdate(bytes);
    },
  });

  return {
    mirrorClientId: session.clientId,
    encodeDocument: () => session.encodeDocument(),
    receive: (raw: unknown) => session.receive(raw),
    observe: (listener: (messages: readonly string[]) => void) =>
      document.subscribeUpdates((update: Uint8Array) => {
        listener(session.encodeUpdate(update));
      }),
  };
}
