import type { ReactNode } from 'react';

import { COPY } from '@/shared/config';

import { ActionIcon } from '../action-icon';
import { Box } from '../box';
import { Text } from '../text';

/**
 * `testID`-контракт общей шапки (header-contract.md).
 *
 * Словарь живёт в срезе, а не в страницах: `page-header-*` — часть контракта
 * компонента, и второй список идентификаторов разошёлся бы с тем, что проверяет
 * `src/test/__tests__/pageBackFallback.test.ts`. Страницы передают только
 * данные и действия, поэтому `page-header-back` не может «потеряться» на
 * экране, который шапку отрисовал.
 */
export const PAGE_HEADER_TEST_IDS = {
  root: 'page-header',
  back: 'page-header-back',
  title: 'page-header-title',
  subtitle: 'page-header-subtitle',
  actions: 'page-header-actions',
} as const;

export type PageHeaderProps = {
  /**
   * Заголовок страницы: одна строка, роль `title`, обрезается многоточием.
   *
   * Необязателен: у открытой заметки заголовок живёт в контенте и
   * прокручивается вместе с ним (SPEC, Assumptions), а шапка несёт только
   * «назад» и правые действия.
   */
  readonly title?: string;
  /** Подзаголовок: одна строка, роль `hint`, тон `muted`. */
  readonly subtitle?: string;
  /**
   * Подпись подзаголовка для скринридера.
   *
   * Имя папки («Дача») само не говорит, что это папка: подпись приходит готовой
   * строкой из модели экрана (`folderBadge.accessibilityLabel`), шапка её не
   * собирает и не решает, что там за сущность.
   */
  readonly subtitleAccessibilityLabel?: string;
  /**
   * Что делает «назад». `undefined` — кнопки нет (корень приложения).
   *
   * Правило «история или fallback» живёт в `usePageBack` того же среза, а не
   * здесь: шапка не хранит историю, не строит стек и не знает маршрутов.
   */
  readonly onBack?: () => void;
  /** Подпись «назад»; по умолчанию `COPY.common.back`. */
  readonly backLabel?: string;
  /** Правая зона: 0..N готовых элементов. Порядок задаёт экран. */
  readonly actions?: ReactNode;
  /** Переопределение корневого `testID`; по умолчанию `page-header`. */
  readonly testID?: string;
};

/**
 * Единственное место, где рисуется верх страницы (CAP-1; header-contract.md).
 *
 * Высота 56, фон `bg`, нижняя граница `border`, горизонтальные отступы 16,
 * промежуток между зонами 8; верхний safe-area уже даёт `Screen`, поэтому
 * второго отступа сверху здесь нет. Шапка фиксирована над контентом: экран
 * ставит её вне прокрутки, а не внутрь списка.
 *
 * Чего шапка не знает: ни базы, ни сети, ни сессии, ни маршрутов, ни того, какая
 * папка открыта и какие действия показывать. `onBack`, подписи и элементы
 * правой зоны приходят пропсами — поэтому компонент проверяется как разметка, а
 * решение остаётся на странице.
 *
 * Доступность: ровно один `accessibilityRole="header"` на экран — контейнер
 * заголовка; порядок фокуса совпадает с порядком разметки («назад» → заголовок →
 * правые действия), а зона нажатия «назад» — 44×44 из `ActionIcon`.
 */
export function PageHeader({
  title,
  subtitle,
  subtitleAccessibilityLabel,
  onBack,
  backLabel = COPY.common.back,
  actions,
  testID = PAGE_HEADER_TEST_IDS.root,
}: PageHeaderProps) {
  const hasTitle = title !== undefined && title !== '';
  const hasSubtitle = subtitle !== undefined && subtitle !== '';

  return (
    <Box
      className="h-14 flex-row items-center border-b border-border"
      background="base"
      paddingX="md"
      gap="sm"
      testID={testID}
    >
      {onBack === undefined ? null : (
        <ActionIcon
          icon="chevron-back"
          label={backLabel}
          onPress={onBack}
          // Иконки шапки — 24 при области нажатия 44 (header-contract.md).
          iconSize={24}
          testID={PAGE_HEADER_TEST_IDS.back}
        />
      )}

      {hasTitle || hasSubtitle ? (
        /*
         * Один элемент для скринридера: заголовок и подзаголовок читаются
         * вместе, и «назад» → заголовок → действия остаётся порядком фокуса.
         */
        <Box
          className="flex-1"
          accessible
          accessibilityRole="header"
          testID={PAGE_HEADER_TEST_IDS.title}
        >
          {hasTitle ? (
            <Text variant="title" numberOfLines={1}>
              {title}
            </Text>
          ) : null}
          {hasSubtitle ? (
            <Text
              variant="hint"
              tone="muted"
              numberOfLines={1}
              accessibilityLabel={subtitleAccessibilityLabel}
              testID={PAGE_HEADER_TEST_IDS.subtitle}
            >
              {subtitle}
            </Text>
          ) : null}
        </Box>
      ) : (
        /*
         * Без заголовка (открытая заметка) зона действий всё равно прижата к
         * правому краю: заголовок забирает остаток ширины, а у заметки его нет,
         * поэтому остаток забирает пустая распорка. Без неё «назад» и действия
         * стояли бы слева вплотную друг к другу.
         */
        <Box className="flex-1" />
      )}

      {actions === undefined || actions === null ? null : (
        /*
         * Правая зона не сжимается: заголовок забирает остаток ширины
         * (`flex-1` выше), а действия сохраняют свою ширину при длинном
         * заголовке и на минимальной ширине экрана.
         */
        <Box
          className="flex-row items-center shrink-0"
          gap="sm"
          testID={PAGE_HEADER_TEST_IDS.actions}
        >
          {actions}
        </Box>
      )}
    </Box>
  );
}
