import { useLocalSearchParams } from 'expo-router';

import { NoteViewPage } from '@/pages/note-view';

/**
 * Маршрут открытой заметки (E3-S6, AC1).
 *
 * Тонкая обёртка над страницей: маршрут принадлежит слою `app` (AD-50), а
 * вся композиция и состояния живут в `pages/note-view`. Экран открывает
 * заметку по `noteId` из пути, а не по позиции в списке, поэтому возврат назад
 * не зависит от того, что список успел прочитать.
 *
 * Параметр может прийти массивом (повторный `push` с тем же именем), поэтому
 * берётся первый элемент; пустой id — не маршрут, а мусор в deep link, и
 * страница просто не рендерится.
 */
export default function NoteRoute() {
  const params = useLocalSearchParams<{ readonly noteId?: string | string[] }>();
  const raw = params.noteId;
  const noteId = Array.isArray(raw) ? (raw[0] ?? '') : (raw ?? '');

  if (noteId === '') {
    return null;
  }

  return <NoteViewPage noteId={noteId} />;
}
