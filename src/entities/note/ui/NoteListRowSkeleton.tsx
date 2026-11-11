import { Box, Skeleton } from '@/shared/ui';

/**
 * Скелетон строки списка на время первой загрузки (AC6, UX-DR5).
 *
 * Это не «пустой экран» и не текст «нет заметок»: на первом кадре видно не
 * менее восьми заглушек той же формы, что и строка (`bg-surface`, радиус,
 * отступы), а высоты полос подобраны под две текстовые строки данных
 * (`h-5`/`h-4`), чтобы переход к данным не двигал вёрстку.
 *
 * Размеры — стандартные классы Tailwind, цвета — семантический токен
 * `surface-raised` через обёртку `shared/ui` (AD-52, AD-53). `testID` нужен
 * проверке на устройстве: по нему считается, что скелетонов действительно
 * восемь, а не «примерно».
 */
export function NoteListRowSkeleton() {
  return (
    <Box
      background="surface"
      border="subtle"
      radius="md"
      padding="md"
      gap="sm"
      className="mx-4 my-1"
      testID="note-row-skeleton"
    >
      <Skeleton className="h-5 w-3/5" />
      <Skeleton className="h-4 w-2/5" />
    </Box>
  );
}
