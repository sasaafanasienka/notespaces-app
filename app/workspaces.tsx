import { WorkspacesPage } from '@/pages/workspaces';

/**
 * Маршрут `/workspaces` (E8-S1, AC7, AC8).
 *
 * Тонкая обёртка над страницей: маршрут принадлежит слою `app` (AD-50), вся
 * композиция — в `pages/workspaces`. Экран открывается из списка заметок
 * кнопкой `notes-workspaces-open` и штатным `back` возвращается туда же.
 *
 * Маршрут объявлен в защищённой группе `Stack.Protected` (`app/_layout.tsx`),
 * поэтому без сессии его не существует: второй двери к списку областей нет.
 * Deep link не вводится — `notespaces://invite` появится в E8-S5.
 */
export default function WorkspacesRoute() {
  return <WorkspacesPage />;
}
