import type { ReactNode } from "react";
import { Typography } from "heroui-native/text";
import { tv, type VariantProps } from "tailwind-variants";

/**
 * Text — типографика слоя `shared/ui` поверх `heroui-native/text` (AD-52).
 *
 * Наружу не протекают типы и пропсы кита: `variant` — наш словарь ролей
 * текста, который внутри переводится в `type` кита, а цвет и насыщенность
 * задаются нашими семантическими классами (AD-53). Порядок merge в
 * `tailwind-variants` и в самом ките гарантирует, что наши классы
 * перекрывают базовые классы кита, поэтому `text-text-muted` побеждает
 * `--color-foreground` кита.
 */
const KIT_TYPE = {
	display: "h1",
	title: "h2",
	subtitle: "h4",
	body: "body",
	caption: "body-sm",
	hint: "body-xs",
	label: "body-sm",
} as const;

const text = tv({
	// Китовый leading (~1.5) чуть широкий — `snug` (1.375) уплотняет все роли
	// одной точкой, не трогая размеры `type` у Typography.
	base: "leading-tight",
	variants: {
		variant: {
			display: "",
			title: "tracking-[0.5px] font-medium",
			subtitle: "tracking-[0.3px]",
			body: "",
			caption: "",
			hint: "",
			label: "font-medium",
		},
		tone: {
			default: "text-text",
			muted: "text-text-muted",
			accent: "text-accent",
			"on-accent": "text-on-accent",
			danger: "text-danger",
		},
		weight: {
			normal: "font-normal",
			medium: "font-medium",
			semibold: "font-semibold",
			bold: "font-bold",
		},
	},
	defaultVariants: {
		variant: "body",
		tone: "default",
	},
});

export type TextProps = VariantProps<typeof text> & {
	children?: ReactNode;
	align?: "start" | "center" | "end";
	truncate?: boolean;
	numberOfLines?: number;
	className?: string;
	testID?: string;
	accessibilityLabel?: string;
};

export function Text({
	children,
	variant = "body",
	align,
	truncate,
	numberOfLines,
	className,
	testID,
	accessibilityLabel,
	...variants
}: TextProps) {
	return (
		<Typography
			type={KIT_TYPE[variant ?? "body"]}
			align={align}
			truncate={truncate}
			numberOfLines={numberOfLines}
			className={text({ variant, ...variants, className })}
			testID={testID}
			accessibilityLabel={accessibilityLabel}
		>
			{children}
		</Typography>
	);
}
