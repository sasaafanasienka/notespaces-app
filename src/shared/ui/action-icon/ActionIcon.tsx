import { Pressable } from "react-native";

import { Icon, type IconName, type IconTone } from "../icon";

/**
 * ActionIcon — кнопка-иконка для шапки и списков (AD-52).
 *
 * Зачем отдельный компонент. «Плюс» в заголовке, стрелка назад и действие строки
 * выглядят как иконки, но обязаны оставаться кнопками: у них есть зона нажатия,
 * `accessibilityRole`, подпись и состояние. Собранные на месте, они теряют
 * `hitSlop` и превращаются в картинку, по которой трудно попасть.
 *
 * Почему без фона. В шапке такая кнопка не должна конкурировать с заголовком;
 * визуально это иконка, а не «кнопка в рамке». Нажатие показывает платформенный
 * ripple/fade, отдельная заливка не нужна.
 */
export type ActionIconSize = "sm" | "md";

const SIZE: Record<
	ActionIconSize,
	{ readonly box: string; readonly icon: number }
> = {
	md: { box: "h-11 w-11", icon: 26 },
	sm: {
		box: "h-9 w-9",
		icon: 16,
	},
};

export type ActionIconProps = {
	readonly icon: IconName;
	/** Подпись для скринридера; без неё иконка бессмысленна. */
	readonly label: string;
	readonly onPress: () => void;
	readonly disabled?: boolean;
	/**
	 * `md` — действие шапки (плюс, назад), `sm` — действие строки списка
	 * (три точки). Размер задаёт и коробку, и саму иконку, поэтому в списке она
	 * не спорит с заголовком.
	 */
	readonly size?: ActionIconSize;
	/**
	 * Размер иконки, если он не выводится из `size`.
	 *
	 * Нужен шапке: по контракту (`header-contract.md`) её иконки — 24 при области
	 * нажатия 44, а `size` связывает коробку и глиф одним числом. Переопределение
	 * меняет только глиф: зона нажатия остаётся прежней.
	 */
	readonly iconSize?: number;
	readonly tone?: IconTone;
	readonly testID?: string;
};

export function ActionIcon({
	icon,
	label,
	onPress,
	disabled = false,
	size = "md",
	iconSize,
	tone = "default",
	testID,
}: ActionIconProps) {
	const dimensions = SIZE[size];

	return (
		<Pressable
			onPress={onPress}
			disabled={disabled}
			hitSlop={8}
			className={`${dimensions.box} items-center justify-center rounded-full`}
			testID={testID}
			accessibilityRole="button"
			accessibilityLabel={label}
			accessibilityState={{ disabled }}
		>
			<Icon
				name={icon}
				size={iconSize ?? dimensions.icon}
				tone={disabled ? "muted" : tone}
			/>
		</Pressable>
	);
}
