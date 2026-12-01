import { CalendarPage } from '@/pages/calendar';

/**
 * Календарь — отдельный маршрут (CAP-1): пункт нижнего бара ведёт сюда с любого
 * экрана приложения. Файл остаётся тонким: экран живёт в срезе `pages/calendar`, а
 * маршрут только монтирует его — второй экран с той же лентой появиться не может.
 *
 * Своей стрелки «назад» у экрана нет: возврат даёт система (Android). Маршрут
 * объявлен внутри `Stack.Protected` в `app/_layout.tsx`: без сессии его нет.
 */
export default function CalendarScreen() {
  return <CalendarPage />;
}
