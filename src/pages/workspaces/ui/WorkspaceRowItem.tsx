import { useState } from 'react';
import { Modal, Pressable, View } from 'react-native';

import {
  useWorkspaceMembersSummary,
  type WorkspaceSessionAuth,
} from '@/entities/workspace';
import { COPY } from '@/shared/config';
import { ActionIcon, Badge, Box, Text } from '@/shared/ui';

import { formatWorkspaceMembers } from '../model/membersSummary';
import { WORKSPACES_SCREEN_TEST_IDS, type WorkspacesScreenRow } from '../model/workspacesScreenState';

/**
 * Строка списка областей (E8-S6, AC6, AC7).
 *
 * Почему компонент, а не разметка в `map`. Строке нужны два независимых
 * состояния: открытое меню и сводка участников (свой `GET` на общую область).
 * Хук нельзя вызвать в цикле, поэтому строка — компонент.
 *
 * Почему меню, а не две кнопки. Действий у области два, и оба — не основные:
 * «сделать активной» и «настройки». Три точки прячут их, пока они не нужны;
 * если показывать нечего (у личной области нет настроек, а активной нечего
 * выбирать), кнопки нет вовсе.
 *
 * Почему дивайдер, а не карточка. Список областей — навигация, а не набор
 * объектов: строки разделяются линией, как в системных списках.
 */
export type WorkspaceRowItemProps = {
  readonly row: WorkspacesScreenRow;
  readonly currentUserId: string | null;
  readonly auth: WorkspaceSessionAuth;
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
  onActivate,
  onOpenSettings,
}: WorkspaceRowItemProps) {
  const [menuOpen, setMenuOpen] = useState(false);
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
    <Box className="border-b border-border py-4" gap="sm" testID={row.testID}>
      <Box className="flex-row items-center justify-between" gap="sm" testID={WORKSPACES_SCREEN_TEST_IDS.row}>
        <Text variant="subtitle">{row.name}</Text>

        {items.length === 0 ? null : (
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
        )}
      </Box>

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

      <Modal
        transparent
        visible={menuOpen}
        animationType="fade"
        onRequestClose={() => {
          setMenuOpen(false);
        }}
        statusBarTranslucent
      >
        <View className="flex-1 justify-end">
          <Pressable
            className="absolute inset-0"
            onPress={() => {
              setMenuOpen(false);
            }}
            accessibilityLabel={COPY.common.close}
          />

          <Box className="mx-4 mb-24 gap-1 rounded-2xl border border-border bg-surface p-2">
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
        </View>
      </Modal>
    </Box>
  );
}
