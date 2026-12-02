import { useRef, useState, type ComponentRef } from "react";
import { Pressable, View } from "react-native";

import {
	useWorkspaceMembersSummary,
	type WorkspaceSessionAuth,
} from "@/entities/workspace";
import { COPY } from "@/shared/config";
import {
	ActionIcon,
	Box,
	ListRow,
	Popover,
	Text,
	useAppBottomInset,
} from "@/shared/ui";

import { formatWorkspaceMembers } from "../model/membersSummary";
import {
	WORKSPACES_SCREEN_TEST_IDS,
	type WorkspacesScreenRow,
} from "../model/workspacesScreenState";

/**
 * Строка списка областей (E8-S7, AC1).
 *
 * Почему компонент, а не разметка в `map`. Строке нужны два независимых
 * состояния: открытое меню и сводка участников (свой `GET` на общую область).
 * Хук нельзя вызвать в цикле, поэтому строка — компонент.
 *
 * Почему нажатие на текст открывает папку, а три точки стоят рядом, а не
 * внутри. Вложенные `Pressable` на Android отдают нажатие и внешнему: тап по
 * меню открывал область и уводил на заметки. Поэтому кнопка меню — сосед
 * `Pressable` в одной строке, а не его потомок.
 *
 * Почему поповер, а не модальный лист. Действие одно и оно принадлежит строке:
 * меню должно появляться у самой кнопки, а не внизу экрана. `Popover` сам
 * решает, открыться вниз или вверх, если снизу не хватает места или там таб-бар.
 * `reservedBottom` — из `useAppBottomInset` (overlay-бар).
 *
 * Чего здесь нет: бейджа «активная» и пункта «сделать активной» (E8-S7). Папка —
 * место, в которое зашли маршрутом, а не режим процесса, поэтому строка ничего
 * не выбирает и не помечает: она открывает `/workspace/<id>/notes?name=…`.
 */
export type WorkspaceRowItemProps = {
	readonly row: WorkspacesScreenRow;
	readonly currentUserId: string | null;
	readonly auth: WorkspaceSessionAuth;
	readonly onOpen: (row: WorkspacesScreenRow) => void;
	readonly onOpenSettings: (workspaceId: string) => void;
	/** У последнего элемента списка дивайдер не рисуем. */
	readonly bordered?: boolean;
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
	onOpenSettings,
	bordered = true,
}: WorkspaceRowItemProps) {
	const [menuOpen, setMenuOpen] = useState(false);
	const menuAnchor = useRef<ComponentRef<typeof View>>(null);
	const tabBarReserved = useAppBottomInset();
	const members = useWorkspaceMembersSummary(row.id, {
		auth,
		enabled: row.kind === "shared",
	});
	const membersText = formatWorkspaceMembers({
		kind: row.kind,
		members,
		currentUserId,
	});

	// Открывать есть что только там, где в области можно работать: решение
	// пришло из модели строки, а не из `lifecycle` в разметке (AD-38).
	const canOpen = row.canOpen;
	const items: MenuItem[] = [];

	if (row.settingsTestID !== null) {
		items.push({
			key: "settings",
			label: row.settingsLabel ?? COPY.workspaces.settingsOpen,
			testID: row.settingsTestID,
			onPress: () => {
				onOpenSettings(row.id);
			},
		});
	}

	return (
		<ListRow bordered={bordered} testID={row.testID}>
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
					accessibilityState={{ disabled: !canOpen }}
				>
					<Box gap="xs">
						<Text variant="subtitle" weight="medium">
							{row.name}
						</Text>

						{membersText === null ? null : (
							<Text
								variant="caption"
								tone="muted"
								testID={WORKSPACES_SCREEN_TEST_IDS.members}
							>
								{membersText}
							</Text>
						)}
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
				reservedBottom={tabBarReserved}
			>
				{/* Chrome (бордер/заливка/caret) рисует Popover одним контуром. */}
				<Box className="gap-1">
					{items.map((item) => (
						<Pressable
							key={item.key}
							onPress={() => {
								setMenuOpen(false);
								item.onPress();
							}}
							className="w-full rounded-xl px-3 py-2"
							testID={item.testID}
							accessibilityRole="button"
							accessibilityLabel={item.label}
						>
							<Text variant="body">{item.label}</Text>
						</Pressable>
					))}
				</Box>
			</Popover>
		</ListRow>
	);
}
