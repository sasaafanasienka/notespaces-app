import type { ReactNode } from "react";
import { View, type AccessibilityRole } from "react-native";
import { tv, type VariantProps } from "tailwind-variants";

/**
 * Box — нейтральный контейнер слоя `shared/ui` (AD-52).
 *
 * Это наша обёртка, а не реэкспорт кита: снаружи доступны только собственные
 * варианты, описанные через `tailwind-variants`, и классы Uniwind/Tailwind.
 * Кит для контейнера не используется намеренно — его `Surface` задаёт свои
 * обязательные отступы и радиус, из-за чего перестаёт быть нейтральным
 * примитивом раскладки.
 *
 * Цвета — только семантические токены (AD-53): `bg-bg`, `bg-surface`,
 * `bg-accent`, `border-border`. Произвольные значения и `style` наружу не
 * отдаются: раскладка собирается вариантами и `className`.
 */
const box = tv({
	variants: {
		background: {
			none: "",
			transparent: "bg-transparent",
			base: "bg-bg",
			surface: "bg-surface",
			accent: "bg-accent",
		},
		padding: {
			none: "",
			sm: "p-2",
			md: "p-4",
			lg: "p-6",
		},
		// Горизонтальный и вертикальный отступы отдельно: боковой стандарт экрана —
		// `paddingX="md"` (16), вертикаль у каждого экрана своя.
		paddingX: {
			none: "",
			sm: "px-2",
			md: "px-4",
			lg: "px-6",
		},
		paddingY: {
			none: "",
			sm: "py-2",
			md: "py-4",
			lg: "py-6",
		},
		gap: {
			none: "",
			xs: "gap-1",
			sm: "gap-2",
			md: "gap-3",
			lg: "gap-4",
		},
		radius: {
			none: "",
			md: "rounded-xl",
			lg: "rounded-2xl",
		},
		border: {
			none: "",
			subtle: "border border-border",
		},
		align: {
			none: "",
			start: "items-start",
			center: "items-center",
			end: "items-end",
			stretch: "items-stretch",
		},
		justify: {
			none: "",
			start: "justify-start",
			center: "justify-center",
			end: "justify-end",
			between: "justify-between",
		},
		fill: {
			true: "flex-1",
			false: "",
		},
	},
	defaultVariants: {
		background: "none",
		padding: "none",
		paddingX: "none",
		paddingY: "none",
		gap: "none",
		radius: "none",
		border: "none",
		align: "none",
		justify: "none",
		fill: false,
	},
});

export type BoxProps = VariantProps<typeof box> & {
	children?: ReactNode;
	className?: string;
	testID?: string;
	accessibilityLabel?: string;
	/**
	 * Сгруппировать содержимое в один элемент для скринридера.
	 *
	 * Без `accessible` подпись остаётся на контейнере, а читаются дочерние тексты:
	 * роль и подпись до незрячего не доходят. Флаг нужен вызывающему, который
	 * задаёт `accessibilityLabel` вместо видимого текста.
	 */
	accessible?: boolean;
	/** Роль элемента для скринридера (`text`, `button`, `header`, …). */
	accessibilityRole?: AccessibilityRole;
};

export function Box({
	children,
	className,
	testID,
	accessibilityLabel,
	accessible,
	accessibilityRole,
	...variants
}: BoxProps) {
	return (
		<View
			className={box({ ...variants, className })}
			testID={testID}
			accessible={accessible}
			accessibilityRole={accessibilityRole}
			accessibilityLabel={accessibilityLabel}
		>
			{children}
		</View>
	);
}
