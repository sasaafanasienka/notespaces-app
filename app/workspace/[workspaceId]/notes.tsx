import { useLocalSearchParams, usePathname } from 'expo-router';

import { NotesListPage, folderFromRouteParams } from '@/pages/notes-list';

/**
 * Маршрут папки: `/workspace/<id>/notes?name=…&kind=…` (E8-S7, AC1–AC3).
 *
 * Тонкая обёртка над страницей: маршрут принадлежит слою `app` (AD-50), вся
 * композиция — в `pages/notes-list`. Идентификатор папки берётся из пути, а не из
 * параметров: `?workspaceId=` в ссылке можно подделать, и второй источник
 * разошёлся бы с динамическим сегментом. Перевод «путь и параметры → папка»
 * живёт в `folderFromRouteParams`, чтобы проверяться тестом, а не сканом текста.
 *
 * `?name=` и `?kind=` — подсказки для холодного перехода из списка областей:
 * полное имя папки приходит из справочника имён в SQLite (v8), который читает
 * страница, а параметр нужен до его чтения. Параметр не доверенный текст: имя
 * срезается по краям и обрезается по длине, вид принимается только из значений
 * контракта.
 *
 * Параметр может прийти массивом (повторный `push` с тем же именем), поэтому
 * берётся первый элемент — это делает тот же перевод. Непапочный путь страницу
 * не рендерит. Deep link не вводится: экран открывается из списка областей.
 */
export default function WorkspaceNotesRoute() {
  const pathname = usePathname();
  const params = useLocalSearchParams<{
    readonly name?: string | string[];
    readonly kind?: string | string[];
  }>();
  const folder = folderFromRouteParams({
    pathname,
    name: params.name,
    kind: params.kind,
  });

  if (folder === null) {
    return null;
  }

  return <NotesListPage folder={folder} />;
}
