import {
  cloneElement,
  isValidElement,
  memo,
  useEffect,
  useRef,
  useState,
  type ComponentRef,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Pressable, View } from 'react-native';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import { COPY } from '@/shared/config';
import type { NoteProjection } from '@/shared/lib/storage';
import { ActionIcon, Box, Popover, Text, useAppBottomInset } from '@/shared/ui';

import {
  formatNoteCard,
  type NoteRowContentState,
} from '../model/noteRowFormat';
import type { NoteSyncState } from '../model/useNoteSyncState';
import { NoteTypeChip } from './NoteTypeChip';

/**
 * Карточка заметки в сетке списка (CAP-3; `page-layouts.md`, «Список заметок»).
 *
 * Композиция: заголовок в две строки, превью в три строки, мета-строка, прижатая
 * к низу (чип типа слева, дата справа), и под ней отдельной строкой прежние
 * пометки синхронизации. Высоту в ряду задаёт самая высокая карточка:
 * `FlashList` в режиме `numColumns` выравнивает ряд по ней, поэтому карточка
 * растягивается (`flex-auto` по цепочке), превью обрезается, а мета-строка
 * остаётся внизу. Минимальная высота — 148.
 *
 * Меню — сосед нажатия, а не потомок. Карточка целиком нажимается `Pressable`,
 * а триггер меню лежит абсолютно в правом верхнем углу и перекрывает его: на
 * Android вложенный `Pressable` отдаёт нажатие внешнему, поэтому триггер обязан
 * быть отдельным элементом того же контейнера. Под слот 40×40 заголовок
 * резервирует 40 справа (`pr-10`), иначе текст заезжал бы под иконку.
 *
 * Почему содержимое меню приходит снаружи. Карточка — `entities` и не имеет права
 * знать про `features/delete-note`: страница собирает пункты и передаёт их
 * `menu`, а `onDismiss` инжектится здесь, потому что закрыть поповер обязан
 * владелец `menuOpen`.
 *
 * Почему `exiting` — только затухание. Поток оптимистичного удаления прежний:
 * `beginDeleteExit` → карточка гаснет → `onExitComplete` → `finalizeDeleteExit`
 * и перечитывание списка. Схлопывание высоты в сетке невидимо: минимальную
 * высоту ячейки держит `FlashList` (соседняя карточка ряда остаётся на месте), а
 * перестроение ряда делает `LayoutAnimation` после перечитывания. Строка корзины
 * (`NoteListRow`) сохраняет прежнюю анимацию fade → collapse.
 *
 * `memo` — требование скролла: `FlashList` переиспользует ячейки, и карточка с
 * неизменившимися данными не должна перерисовываться на каждом кадре прокрутки.
 */
export type NoteCardProps = {
  readonly note: NoteProjection;
  /** Заголовок, только что записанный контентным слоем. */
  readonly title?: string | null;
  /** Начало текста заметки из prefetch; `undefined` — контент не прочитан. */
  readonly preview?: string;
  /** Состояние контента строки. */
  readonly contentState?: NoteRowContentState;
  /** Нажатие на карточку; без обработчика карточка статична. */
  readonly onPress?: (noteId: string) => void;
  /** Состояние синхронизации строки (E6-S6, AC7). */
  readonly sync?: NoteSyncState;
  /** Содержимое меню в правом верхнем углу; без него меню нет. */
  readonly menu?: ReactNode;
  /** Карточка уходит: затухание и `onExitComplete`. */
  readonly exiting?: boolean;
  /** Анимация закончилась — страница может снять отметку об удалении. */
  readonly onExitComplete?: () => void;
};

/** Затухание карточки: та же длительность, что у первого шага строки. */
const EXIT_FADE_MS = 180;

/** `testID` карточки: `note-row-*` заменил `note-card-*` в обычном списке. */
const CARD_TEST_ID_PREFIX = 'note-card';

/** `testID` метки типа сохраняет прежний контракт строки списка. */
const TYPE_CHIP_TEST_ID = 'note-row-type';

type DismissableMenu = {
  readonly onDismiss?: () => void;
};

function injectMenuDismiss(menu: ReactNode, onDismiss: () => void): ReactNode {
  if (!isValidElement(menu)) {
    return menu;
  }

  return cloneElement(menu as ReactElement<DismissableMenu>, { onDismiss });
}

export const NoteCard = memo(function NoteCard({
  note,
  title,
  preview,
  contentState = 'missing',
  onPress,
  sync,
  menu,
  exiting = false,
  onExitComplete,
}: NoteCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuAnchor = useRef<ComponentRef<typeof View>>(null);
  const exitStarted = useRef(false);
  const tabBarReserved = useAppBottomInset();
  const opacity = useSharedValue(1);
  const view = formatNoteCard({
    note,
    title,
    preview,
    contentState,
    sync: sync ?? null,
  });

  const finishExit = onExitComplete;

  useEffect(() => {
    if (!exiting) {
      // Откат после onFailed: вернуть карточку как была.
      exitStarted.current = false;
      opacity.value = 1;

      return;
    }

    if (exitStarted.current) {
      return;
    }

    exitStarted.current = true;
    setMenuOpen(false);

    opacity.value = withTiming(0, { duration: EXIT_FADE_MS }, (fadeFinished) => {
      if (fadeFinished && finishExit !== undefined) {
        runOnJS(finishExit)();
      }
    });
  }, [exiting, finishExit, opacity]);

  /**
   * `flexGrow`, а не `flex: 1`: база `auto` сохраняет собственную высоту карточки,
   * поэтому измерение ячейки видит содержимое, а не схлопывается в минимум.
   */
  const animatedStyle = useAnimatedStyle(() => ({
    flexGrow: 1,
    opacity: opacity.value,
    overflow: 'hidden' as const,
  }));

  const closeMenu = () => {
    setMenuOpen(false);
  };

  const menuWithDismiss =
    menu === undefined ? undefined : injectMenuDismiss(menu, closeMenu);

  return (
    <Animated.View style={animatedStyle} testID={`${CARD_TEST_ID_PREFIX}-${note.id}`}>
      <Box className="flex-auto rounded-2xl border border-border bg-surface p-3 min-h-[148px]">
        <Pressable
          onPress={onPress === undefined ? undefined : () => onPress(note.id)}
          disabled={onPress === undefined || exiting}
          className="flex-auto"
          accessibilityRole="button"
        >
          <Box className="flex-auto justify-between">
            <Box gap="xs">
              <Text variant="subtitle" numberOfLines={2} className="pr-10">
                {view.title}
              </Text>

              {view.preview === null ? null : (
                <Text variant="caption" tone="muted" numberOfLines={3}>
                  {view.preview}
                </Text>
              )}

              {view.notice === null ? null : (
                <Text variant="caption" tone="muted" testID={view.notice.testID}>
                  {view.notice.text}
                </Text>
              )}
            </Box>

            {/* Мета-строка прижата к низу: чип слева, дата справа. */}
            <Box gap="xs">
              <Box className="flex-row items-center justify-between" gap="sm">
                <NoteTypeChip type={note.type} testID={TYPE_CHIP_TEST_ID} />
                <Text variant="hint" tone="muted" numberOfLines={1} className="shrink">
                  {view.date}
                </Text>
              </Box>

              {/* Подписи синхронизации — отдельной строкой под мета-строкой. */}
              {view.syncNotice === null ? null : (
                <Text
                  variant="caption"
                  tone={view.syncNotice.tone}
                  testID={view.syncNotice.testID}
                >
                  {view.syncNotice.text}
                </Text>
              )}
            </Box>
          </Box>
        </Pressable>

        {menuWithDismiss === undefined || exiting ? null : (
          <View
            ref={menuAnchor}
            collapsable={false}
            className="absolute right-0 top-0 h-10 w-10 items-center justify-center"
          >
            <ActionIcon
              icon="ellipsis-vertical"
              size="sm"
              iconSize={20}
              tone="muted"
              label={COPY.notes.rowMenuA11y}
              onPress={() => {
                setMenuOpen(true);
              }}
              testID={`note-row-menu-${note.id}`}
            />
          </View>
        )}

        {menuWithDismiss === undefined ? null : (
          <Popover
            visible={menuOpen}
            anchorRef={menuAnchor}
            onClose={closeMenu}
            reservedBottom={tabBarReserved}
          >
            {/* Chrome (бордер/заливка/caret) рисует Popover одним контуром. */}
            {menuWithDismiss}
          </Popover>
        )}
      </Box>
    </Animated.View>
  );
});
