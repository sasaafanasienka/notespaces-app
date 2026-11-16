import * as Linking from 'expo-linking';

import { InvitationAcceptPage } from '@/pages/invitation-accept';

/**
 * Маршрут приёма приглашения (E8-S5, AC1, AC8; AD-13, AD-50).
 *
 * Тонкая обёртка над страницей: маршрут принадлежит слою `app` (AD-50), вся
 * композиция — в `pages/invitation-accept`. Здесь живёт **единственное** место с
 * нативным разбором URL: чистая функция принимает уже разобранные
 * `{ path, queryParams }`, поэтому её логика проверяется тестами без React
 * Native, а адаптер остаётся настолько коротким, что его можно прочитать глазами.
 *
 * Почему хост и путь склеиваются. Объявленная ссылка выглядит как
 * `схема://invite?…` (схема взята из `app.json` сборки, AD-45): разбор отдаёт
 * `hostname: 'invite'` и пустой `path`. Тот же экран, открытый как
 * `схема:///invite`, отдаёт `path: 'invite'` и пустой хост. Оба вида означают один
 * маршрут, поэтому путь — это непустой `path`, иначе `hostname`. Лишний путь
 * (`invite/`, `note/123`) остаётся лишним и отвергается чистым разбором, а не
 * адаптером.
 *
 * Токен не сохраняется ни здесь, ни в странице: он попадает в поле ввода и
 * уходит телом запроса только после подтверждения (AC2, AC5).
 */
export default function InviteRoute() {
  // `useURL` отдаёт адрес, которым приложение открыли, и обновляется, когда
  // приходит новая ссылка: повторное открытие — новый токен в том же поле.
  const url = Linking.useURL();
  const parsed = url === null ? null : Linking.parse(url);

  const path =
    parsed === null
      ? null
      : parsed.path !== null && parsed.path !== ''
        ? parsed.path
        : parsed.hostname;

  return (
    <InvitationAcceptPage path={path} queryParams={parsed?.queryParams ?? null} />
  );
}
