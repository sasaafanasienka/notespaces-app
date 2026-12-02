import { useRouter, type Href } from 'expo-router';
import { useCallback } from 'react';

/**
 * Правило «история или fallback» для кнопки «назад» (CAP-2; header-contract.md).
 *
 * Зачем хук, а не `router.back()` в разметке. `router.back()` на пустой истории
 * ничего не делает: экран, открытый холодным стартом по адресу, остаётся на
 * месте, и кнопка «назад» молча не работает. Правило «есть предыдущий экран —
 * `back()`, истории нет — родительский маршрут места» обязано жить в одном
 * месте, иначе каждый экран решает его по-своему.
 *
 * Почему не `shared/lib`. `pages` и `widgets` не импортируют `shared/lib`
 * (Steiger `local/pages-no-shared-lib`, `src/test/__tests__/notesListBoundary.test.ts`),
 * а хук нужен именно страницам. Поэтому он живёт в срезе шапки: срез `shared/ui`
 * страницам разрешён, а сама шапка остаётся тупой — она получает готовый
 * `onBack` и про историю не знает.
 *
 * Почему `replace`, а не `push`. Экран, на который уводит fallback, не должен
 * оставлять в стеке экран, с которого пользователь только что ушёл: иначе
 * системный «назад» возвращал бы на него же. Системный возврат этим хуком не
 * отключается и не подменяется — он остаётся целиком на навигаторе.
 */
export type PageBackInput = {
  /**
   * Родительский маршрут места — готовый `Href` из реестра маршрутов.
   *
   * Строку пути страница не собирает: адрес берётся из `shared/config`
   * (`ROUTES.workspaces`, `folderNotesTarget`), чтобы переименование маршрута
   * не оставляло в коде второй литерал.
   */
  readonly fallback: Href;
};

/** Возвращает обработчик «назад»: история, а при её отсутствии — `fallback`. */
export function usePageBack({ fallback }: PageBackInput): () => void {
  const router = useRouter();

  return useCallback(() => {
    if (router.canGoBack()) {
      router.back();

      return;
    }

    router.replace(fallback);
  }, [router, fallback]);
}
