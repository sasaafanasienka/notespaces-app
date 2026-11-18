import { useRef, useState, type ComponentRef } from 'react';
import { Pressable, View } from 'react-native';

import {
  useWorkspaceMembersSummary,
  type WorkspaceSessionAuth,
} from '@/entities/workspace';
import { COPY } from '@/shared/config';
import { ActionIcon, Badge, Box, Popover, Text } from '@/shared/ui';

import { formatWorkspaceMembers } from '../model/membersSummary';
import {
  WORKSPACES_SCREEN_TEST_IDS,
  type WorkspacesScreenRow,
} from '../model/workspacesScreenState';

/**
 * Высота таб-бара с запасом: поповер не должен заезжать под него. Бар живёт в
 * layout, а меню — в `Modal`, поэтому `reservedBottom` передаётся явно.
 */
const TAB_BAR_RESERVED = 72;

/**
 * Строка списка областей (E8-S6, AC6, AC7).
 *
 * Почему компонент, а не разметка в `map`. Строке нужны два независимых
 * состояния: открытое меню и сводка участников (свой `GET` на общую область).
 * Хук нельзя вызвать в цикле, поэтому строка — компонент.
 *
 * Почему нажатие на текст открывает область, а три точки стоят рядом, а не
 * внутри. Вложенные `Pressable` на Android отдают нажатие и внешнему: тап по
 * меню выбирал область и уводил на заметки. Поэтому кнопка меню — сосед
 * `Pressable` в одной строке, а не его потомок.
 *
 * Почему поповер, а не модальный лист. Действий два, и они принадлежат строке:
 * меню должно появляться у самой кнопки, а не внизу экрана. `Popover` сам
 * решает, открыться вниз или вверх, если снизу не хватает места или там таб-бар.
 */
export type WorkspaceRowItemProps = {
  readonly row: WorkspacesScreenRow;
  readonly currentUserId: string | null;
  readonly auth: WorkspaceSessionAuth;
  readonly onOpen: (row: WorkspacesScreenRow) => void;
  readonly onActivate: (target: NonNullable<WorkspacesScreenRow['activate']>) => void;
  readonly onOpenSettings: (workspaceId: string) => void;
};

type MenuItem = {
  readonly key: string;
  readonly label: string;
  readonly testID?: string;
  readonly onPress: () => void;
};

export function WorkspaceRowItem({
  row,
  currentUserId,
  auth,
  onOpen,
  onActivate,
  onOpenSettings,
}: WorkspaceRowItemProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuAnchor = useRef<ComponentRef<typeof View>>(null);
  const members = useWorkspaceMembersSummary(row.id, {
    auth,
    enabled: row.kind === 'shared',
  });
  const membersText = formatWorkspaceMembers({
    kind: row.kind,
    members,
    currentUserId,
  });

  const activate = row.activate;
  const canOpen = activate !== null || row.isActive;
  const items: MenuItem[] = [];

  if (activate !== null) {
    items.push({
      key: 'activate',
      label: row.activateLabel ?? COPY.workspaces.activate,
      testID: row.activateTestID ?? undefined,
      onPress: () => {
        onActivate(activate);
      },
    });
  }

  if (row.settingsTestID !== null) {
    items.push({
      key: 'settings',
      label: row.settingsLabel ?? COPY.workspaces.settingsOpen,
      testID: row.settingsTestID,
      onPress: () => {
        onOpenSettings(row.id);
      },
    });
  }

  return (
    <Box className="border-b border-border py-4" testID={row.testID}>
      <Box
        className="flex-row items-start justify-between"
        gap="sm"
        testID={WORKSPACES_SCREEN_TEST_IDS.row}
      >
        <Pressable
          onPress={() => {
            onOpen(row);
          }}
          disabled={!canOpen}
          className="flex-1"
          accessibilityRole="button"
          accessibilityLabel={`${COPY.workspaces.openA11y}: ${row.name}`}
          accessibilityState={{ disabled: !canOpen, selected: row.isActive }}
        >
          <Box gap="sm">
            <Text variant="subtitle">{row.name}</Text>

            {membersText === null ? null : (
              <Text
                variant="caption"
                tone="muted"
                testID={WORKSPACES_SCREEN_TEST_IDS.members}
              >
                {membersText}
              </Text>
            )}

            {row.isActive ? (
              <Box className="flex-row">
                <Badge tone="accent" testID={row.activeBadgeTestID ?? undefined}>
                  {COPY.workspaces.activeBadge}
                </Badge>
              </Box>
            ) : null}
          </Box>
        </Pressable>

        {items.length === 0 ? null : (
          <View ref={menuAnchor} collapsable={false}>
            <ActionIcon
              icon="ellipsis-vertical"
              size="sm"
              tone="muted"
              label={COPY.workspaces.menuA11y}
              onPress={() => {
                setMenuOpen(true);
              }}
              testID={WORKSPACES_SCREEN_TEST_IDS.menuOpen}
            />
          </View>
        )}
      </Box>

      <Popover
        visible={menuOpen}
        anchorRef={menuAnchor}
        onClose={() => {
          setMenuOpen(false);
        }}
        reservedBottom={TAB_BAR_RESERVED}
      >
        <Box className="gap-1 rounded-2xl border border-border bg-surface p-2">
          {items.map((item) => (
            <Pressable
              key={item.key}
              onPress={() => {
                setMenuOpen(false);
                item.onPress();
              }}
              className="rounded-xl px-3 py-3"
              testID={item.testID}
              accessibilityRole="button"
              accessibilityLabel={item.label}
            >
              <Text variant="body">{item.label}</Text>
            </Pressable>
          ))}
        </Box>
      </Popover>
    </Box>
  );
}
