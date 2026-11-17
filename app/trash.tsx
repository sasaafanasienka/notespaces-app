import { NotesListPage } from '@/pages/notes-list';

/**
 * Корзина — отдельный маршрут (E6-S8, AC6): нижний бар ведёт сюда, а не
 * переключает состояние чужой страницы. Тот же экран списка получает режим
 * `trash` пропсом, поэтому ни второй список, ни второй источник данных не
 * появляются.
 */
export default function TrashScreen() {
  return <NotesListPage initialMode="trash" />;
}
