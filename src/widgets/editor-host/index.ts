/**
 * Публичный API среза `widgets/editor-host` (E4-S2; AD-27, AD-50).
 *
 * Слой `widgets` появляется этой стори под первый реальный срез — дверь к
 * WebView. Пустых срезов «на будущее» нет (AD-50): пока у виджета один
 * потребитель — экран открытой заметки, — второго среза в слое не заводится.
 *
 * Наружу уходит компонент и чистый контроллер: страница собирает порт моста в
 * `entities/note`, передаёт его пропсами, а виджет не импортирует ни движков, ни
 * `shared/lib` (AC7, NFR6).
 */

export { EditorHost } from './ui/EditorHost';
export type { EditorHostProps } from './ui/EditorHost';
export { createEditorHost } from './model/editorHost';
export type {
  EditorHostBridge,
  EditorHostController,
  EditorHostOutcome,
  EditorHostState,
  EditorHostStatus,
} from './model/editorHost';
