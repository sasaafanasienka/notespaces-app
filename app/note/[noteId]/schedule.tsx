import { useLocalSearchParams } from 'expo-router';

import { NoteSchedulePage } from '@/pages/note-schedule';

/**
 * Маршрут расписания заметки (E7-S5, AC6).
 *
 * Тонкая обёртка над страницей: маршрут принадлежит слою `app` (AD-50), вся
 * композиция — в `pages/note-schedule`. Экран открывается по `noteId` из пути, а
 * не по позиции в списке, поэтому возврат назад не зависит от того, что список
 * успел прочитать.
 *
 * Путь `/note/<id>/schedule` не меняет существующий `note/[noteId]`: файл
 * заметки остаётся на месте, а этот экран — вложенный маршрут. Имя маршрута
 * заметки и объявление в `app/_layout.tsx` не тронуты, глубокие ссылки не
 * вводятся.
 *
 * Параметр может прийти массивом (повторный `push` с тем же именем), поэтому
 * берётся первый элемент; пустой id — не маршрут, а мусор, и страница не
 * рендерится.
 */
export default function NoteScheduleRoute() {
  const params = useLocalSearchParams<{ readonly noteId?: string | string[] }>();
  const raw = params.noteId;
  const noteId = Array.isArray(raw) ? (raw[0] ?? '') : (raw ?? '');

  if (noteId === '') {
    return null;
  }

  return <NoteSchedulePage noteId={noteId} />;
}
