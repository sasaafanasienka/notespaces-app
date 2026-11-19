import { memo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';

import { COPY } from '@/shared/config';
import type { NoteProjection } from '@/shared/lib/storage';
import { ActionIcon, Badge, Box, Popover, Text } from '@/shared/ui';

import {
  formatNoteRow,
  formatNoteType,
  type NoteRowContentState,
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
 * права знать про `features/delete-note`. Страница собирает пункт удаления и
 * передаёт его как `menu`; без `menu` кнопки нет вовсе (черновик, корзина).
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
};

/** Высота таб-бара с запасом: меню не должно заезжать под него. */
const TAB_BAR_RESERVED = 72;

export const NoteListRow = memo(function NoteListRow({
  note,
  title,
  preview,
  contentState = 'missing',
  onPress,
  sync,
  menu,
}: NoteListRowProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuAnchor = useRef<ComponentRef<typeof View>>(null);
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

  return (
    <Box className="border-b border-border py-4" testID={`note-row-${note.id}`}>
      <Box className="flex-row items-start justify-between" gap="sm">
        <Pressable
          onPress={onPress === undefined ? undefined : () => onPress(note.id)}
          disabled={onPress === undefined}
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

            <Box className="flex-row">
              <Badge testID="note-row-type">{formatNoteType(note.type)}</Badge>
            </Box>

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
        </Pressable>

        {menu === undefined ? null : (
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

      {menu === undefined ? null : (
        <Popover
          visible={menuOpen}
          anchorRef={menuAnchor}
          onClose={() => {
            setMenuOpen(false);
          }}
          reservedBottom={TAB_BAR_RESERVED}
        >
          <Box className="rounded-2xl border border-border bg-surface p-2">{menu}</Box>
        </Popover>
      )}
    </Box>
  );
});
