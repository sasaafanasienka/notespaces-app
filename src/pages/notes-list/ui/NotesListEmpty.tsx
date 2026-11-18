import { COPY } from '@/shared/config';
import { EmptyState } from '@/shared/ui';

/**
 * Пустое состояние списка заметок (AC3).
 *
 * Показывается только после того, как первая страница прочитана и строк нет:
 * до этого на экране скелетоны, поэтому «нет заметок» не мигает на старте.
 * Это состояние, а не ошибка: у пустого личного workspace (новый аккаунт) нет ни
 * причины, ни кнопки повтора.
 *
 * Текст ниже — подсказка про «+» в нижнем баре, а не рассказ о том, откуда
 * читается список: единственное действие, которое здесь есть, — создать заметку.
 */
export function NotesListEmpty() {
  return (
    <EmptyState
      title={COPY.notes.emptyTitle}
      description={COPY.notes.emptyHint}
      titleVariant="subtitle"
      testID="notes-list-empty"
    />
  );
}
