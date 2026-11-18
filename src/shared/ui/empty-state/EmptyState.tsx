import type { ReactNode } from 'react';

import { Box } from '../box';
import { Text } from '../text';

/**
 * EmptyState — общее пустое состояние (AD-52).
 *
 * Зачем компонент. «Пусто» — это не ошибка и не отсутствие данных, а состояние
 * экрана, и оно повторяется: список заметок, корзина, список областей. Каждый
 * раз это `title` + текст ниже; собранный на месте, он разъезжается по отступам
 * и размерам. Здесь одна раскладка и один словарь ролей текста.
 *
 * Почему `description` необязателен. Бывают состояния без объяснения (например,
 * «Корзина пуста» с одним заголовком); компонент не выдумывает текст и не
 * оставляет пустую строку.
 *
 * Почему `titleVariant`. Список заметок исторически рисует заголовок ступенью
 * ниже (`subtitle`), а корзина и области — `title`. Вариант остаётся за
 * вызывающим, чтобы переезд на компонент не менял вид экрана.
 */
export type EmptyStateProps = {
  /** Заголовок состояния. */
  readonly title: string;
  /** Текст под заголовком; `undefined` — только заголовок. */
  readonly description?: string;
  /** Ступень заголовка: `title` по умолчанию, `subtitle` — компактнее. */
  readonly titleVariant?: 'title' | 'subtitle';
  /** Ступень описания: `body` по умолчанию, `caption` — как в списках. */
  readonly descriptionVariant?: 'body' | 'caption';
  readonly testID?: string;
  /** Действие под текстом (кнопка), если состоянию есть что предложить. */
  readonly children?: ReactNode;
};

export function EmptyState({
  title,
  description,
  titleVariant = 'title',
  descriptionVariant = 'body',
  testID,
  children,
}: EmptyStateProps) {
  return (
    <Box padding="lg" gap="sm" align="center" testID={testID}>
      <Text variant={titleVariant}>{title}</Text>

      {description === undefined ? null : (
        <Text variant={descriptionVariant} tone="muted" align="center">
          {description}
        </Text>
      )}

      {children}
    </Box>
  );
}
