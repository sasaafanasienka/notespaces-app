import { useLocalSearchParams } from 'expo-router';

import { WorkspaceSettingsPage } from '@/pages/workspace-settings';

/**
 * Маршрут `/workspace/<id>` — настройки рабочей области (E8-S2, AC9).
 *
 * Тонкая обёртка над страницей: маршрут принадлежит слою `app` (AD-50), вся
 * композиция — в `pages/workspace-settings`. Экран открывается по идентификатору
 * из пути, а не по позиции в списке, поэтому возврат назад не зависит от того,
 * что список успел прочитать.
 *
 * Маршрут объявлен в защищённой группе `Stack.Protected` (`app/_layout.tsx`),
 * поэтому без сессии его не существует. Параметр может прийти массивом
 * (повторный `push` с тем же именем), поэтому берётся первый элемент; пустой
 * идентификатор — не маршрут, а мусор, и страница не рендерится.
 *
 * Deep link не вводится: `notespaces://invite` — предмет E8-S5, а не этой
 * стори; здесь только внутренний переход из списка областей.
 */
export default function WorkspaceSettingsRoute() {
  const params = useLocalSearchParams<{ readonly workspaceId?: string | string[] }>();
  const raw = params.workspaceId;
  const workspaceId = Array.isArray(raw) ? (raw[0] ?? '') : (raw ?? '');

  if (workspaceId === '') {
    return null;
  }

  return <WorkspaceSettingsPage workspaceId={workspaceId} />;
}
