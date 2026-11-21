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
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import { COPY } from '@/shared/config';
import type { NoteProjection } from '@/shared/lib/storage';
import {
  ActionIcon,
  Badge,
  Box,
  ListRow,
  Popover,
  Text,
  useAppBottomInset,
} from '@/shared/ui';

import {
  HIDDEN_NOTE_ROW_BADGE,
  formatNoteRow,
  formatNoteType,
  type NoteRowContentState,
  type NoteRowWorkspaceBadge,
} from '../model/noteRowFormat';
import type { NoteSyncState } from '../model/useNoteSyncState';

/**
 * Строка списка заметок (AC2, E2-S7).
 *
 * Вёрстка повторяет строку области: дивайдер вместо карточки, заголовок
 * ступенью `subtitle`, под ним начало текста, ниже — бейдж типа. Заголовок
 * берётся из заметки; если его нет, показываем начало текста, а не
 * «Text · Jan 1»: пользователь узнаёт заметку по первым словам.
 *
 * Почему действие прячется в три точки. «Удалить» под каждой строкой — это
 * постоянная опасная кнопка на экране чтения; в строке области действия давно
 * живут в меню. Здесь та же форма: кнопка меню — сосед `Pressable` строки, а не
 * его потомок (вложенный `Pressable` на Android отдаёт нажатие внешнему).
 *
 * Почему содержимое меню приходит снаружи. Строка — `entities`, она не имеет
 * права знать про `features/delete-note`. Страница собирает пункты (удаление,
 * восстановление, purge) и передаёт их как `menu`; без `menu` кнопки нет
 * (черновик). `onDismiss` в меню инжектится здесь: закрыть поповер обязан
 * владелец `menuOpen`, а не страница.
 *
 * В корзине страница даёт `metaCaption` (срок purge) в ряду с бейджем типа; sync
 * там не показывают. Бейдж папки приходит пропсом `workspaceBadge` из справочника
 * имён (`entities/workspace`): в корзине у строки два бейджа — тип и папка.
 * Готовит его страница: подпись уже обрезана по ширине метки, иконка называет вид
 * метки, а подпись для скринридера собрана из полного имени. Папки нет в
 * справочнике — `visible: false`, и бейджа нет: выдуманное имя обещало бы то,
 * чего приложение ещё не знает.
 *
 * `exiting` — optimistic delete: сначала opacity → 0, затем height → 0, потом
 * `onExitComplete` (перечитать список). Без этого FlashList просто выкинул бы
 * ячейку без анимации.
 *
 * `memo` — требование скролла, а не «оптимизация на будущее»: FlashList
 * переиспользует ячейки, и строка с неизменившимися данными не должна
 * перерисовываться на каждом кадре прокрутки.
 */
export type NoteListRowProps = {
  readonly note: NoteProjection;
  /** Заголовок, только что записанный контентным слоем (E2-S5, AC5). */
  readonly title?: string | null;
  /** Начало текста заметки из prefetch; `undefined` — контент не прочитан. */
  readonly preview?: string;
  /** Состояние контента строки (AC2). */
  readonly contentState?: NoteRowContentState;
  /** Нажатие на строку; без обработчика строка статична. */
  readonly onPress?: (noteId: string) => void;
  /** Состояние синхронизации строки (E6-S6, AC7). */
  readonly sync?: NoteSyncState;
  /** Содержимое меню трёх точек (действия строки); без него меню нет. */
  readonly menu?: ReactNode;
  /** Подпись после бейджей в том же ряду (срок до purge). */
  readonly metaCaption?: string | null;
  /**
   * Готовые пропсы бейджа папки: подпись, её ширина и подпись для скринридера.
   *
   * Решение принято страницей (`resolveNoteRowBadge`), а не этой разметкой:
   * строка не обрезает имя и не решает, есть ли бейдж. `visible: false` —
   * обычный список или папки нет в справочнике.
   */
  readonly workspaceBadge?: NoteRowWorkspaceBadge;
  /** Скрыть sync-notice (корзина). */
  readonly hideSync?: boolean;
  /** Нижний дивайдер; у последнего элемента списка — `false`. */
  readonly bordered?: boolean;
  /** Строка уходит: fade → collapse. */
  readonly exiting?: boolean;
  /** Анимация закончилась — страница может убрать строку из данных. */
  readonly onExitComplete?: () => void;
};

const EXIT_FADE_MS = 180;
const EXIT_COLLAPSE_MS = 220;

type DismissableMenu = {
  readonly onDismiss?: () => void;
};

function injectMenuDismiss(menu: ReactNode, onDismiss: () => void): ReactNode {
  if (!isValidElement(menu)) {
    return menu;
  }

  return cloneElement(menu as ReactElement<DismissableMenu>, { onDismiss });
}

export const NoteListRow = memo(function NoteListRow({
  note,
  title,
  preview,
  contentState = 'missing',
  onPress,
  sync,
  menu,
  metaCaption = null,
  workspaceBadge = HIDDEN_NOTE_ROW_BADGE,
  hideSync = false,
  bordered = true,
  exiting = false,
  onExitComplete,
}: NoteListRowProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuAnchor = useRef<ComponentRef<typeof View>>(null);
  const exitStarted = useRef(false);
  const tabBarReserved = useAppBottomInset();
  const measuredHeight = useSharedValue(0);
  const opacity = useSharedValue(1);
  const height = useSharedValue<number | null>(null);
  const effectiveTitle = title === undefined ? note.title : title;
  const view = formatNoteRow(
    { ...note, title: effectiveTitle },
    contentState,
    undefined,
    sync ?? null,
  );
  const body = preview?.trim() ?? '';
  const noteTitle = effectiveTitle?.trim() ?? '';
  const titleText = noteTitle !== '' ? noteTitle : body !== '' ? body : view.title;

  const finishExit = onExitComplete;

  useEffect(() => {
    if (!exiting) {
      // Откат после onFailed: вернуть строку как была.
      exitStarted.current = false;
      opacity.value = 1;
      height.value = null;

      return;
    }

    if (exitStarted.current) {
      return;
    }

    exitStarted.current = true;
    setMenuOpen(false);

    opacity.value = withTiming(0, { duration: EXIT_FADE_MS }, (fadeFinished) => {
      if (!fadeFinished) {
        return;
      }

      const from = measuredHeight.value > 0 ? measuredHeight.value : 1;
      height.value = from;
      height.value = withTiming(
        0,
        { duration: EXIT_COLLAPSE_MS, easing: Easing.in(Easing.cubic) },
        (collapseFinished) => {
          if (collapseFinished && finishExit !== undefined) {
            runOnJS(finishExit)();
          }
        },
      );
    });
  }, [exiting, finishExit, height, measuredHeight, opacity]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    overflow: 'hidden' as const,
    height: height.value === null ? undefined : height.value,
  }));

  const closeMenu = () => {
    setMenuOpen(false);
  };

  const menuWithDismiss =
    menu === undefined ? undefined : injectMenuDismiss(menu, closeMenu);

  return (
    <Animated.View
      style={animatedStyle}
      onLayout={(event) => {
        if (exiting || height.value !== null) {
          return;
        }

        measuredHeight.value = event.nativeEvent.layout.height;
      }}
      testID={`note-row-${note.id}`}
    >
      <ListRow bordered={bordered}>
        <Box className="flex-row items-start justify-between" gap="sm">
          <Pressable
            onPress={onPress === undefined ? undefined : () => onPress(note.id)}
            disabled={onPress === undefined || exiting}
            className="flex-1"
            accessibilityRole="button"
          >
            <Box gap="xs">
              <Text variant="subtitle" numberOfLines={2}>
                {titleText}
              </Text>

              {body === '' ? null : (
                <Text variant="caption" tone="muted" numberOfLines={5}>
                  {body}
                </Text>
              )}

              {body !== '' || view.notice === null ? null : (
                <Text variant="caption" tone="muted" testID={view.notice.testID}>
                  {view.notice.text}
                </Text>
              )}

              <Box className="flex-row flex-wrap items-center" gap="sm">
                <Badge testID="note-row-type">{formatNoteType(note.type)}</Badge>
                {workspaceBadge.visible ? (
                  <Badge
                    testID="note-row-workspace"
                    icon={workspaceBadge.icon}
                    accessibilityLabel={workspaceBadge.accessibilityLabel}
                  >
                    {workspaceBadge.label}
                  </Badge>
                ) : null}
                {metaCaption === null || metaCaption === '' ? null : (
                  <Text variant="hint" tone="muted" testID="note-row-meta">
                    {metaCaption}
                  </Text>
                )}
              </Box>

              {hideSync || view.syncNotice === null ? null : (
                <Text
                  variant="caption"
                  tone={view.syncNotice.tone}
                  testID={view.syncNotice.testID}
                >
                  {view.syncNotice.text}
                </Text>
              )}
            </Box>
          </Pressable>

          {menuWithDismiss === undefined || exiting ? null : (
            <View ref={menuAnchor} collapsable={false}>
              <ActionIcon
                icon="ellipsis-vertical"
                size="sm"
                tone="muted"
                label={COPY.notes.rowMenuA11y}
                onPress={() => {
                  setMenuOpen(true);
                }}
                testID={`note-row-menu-${note.id}`}
              />
            </View>
          )}
        </Box>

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
      </ListRow>
    </Animated.View>
  );
});
