/**
 * Экран входа (AC7, AC8).
 *
 * Страница не знает ни про сеть, ни про движок сессии: форму и действия даёт
 * `features/auth`, состояние деградации — `entities/session`, а вся вёрстка
 * собрана из `shared/ui` (AD-52). Ни движка, ни `StyleSheet`, ни hex здесь нет
 * (AD-50, Steiger).
 *
 * Режим `вход` / `регистрация` живёт на странице: от него зависят заголовок и
 * подпись, а форма получает его controlled-пропсами.
 */

import { useState } from "react";

import { SessionNotice } from "@/entities/session";
import { SignInForm, type AuthAction } from "@/features/auth";
import { Box, Screen, Text } from "@/shared/ui";

const PAGE_COPY = {
	"sign-in": {
		title: "Вход в NoteSpaces",
		caption:
			"Войдите в аккаунт. После входа данные хранятся на устройстве и доступны без сети.",
	},
	register: {
		title: "Регистрация в NoteSpaces",
		caption:
			"Создайте аккаунт. После регистрации данные хранятся на устройстве и доступны без сети.",
	},
} as const;

export function SignInPage() {
	const [mode, setMode] = useState<AuthAction>("sign-in");
	const copy = PAGE_COPY[mode];

	return (
		<Screen testID="sign-in-screen">
			<Box fill paddingX="md" paddingY="lg" gap="lg" justify="center">
				<Box gap="sm">
					<Text variant="title">{copy.title}</Text>
					<Text variant="caption" tone="muted">
						{copy.caption}
					</Text>
				</Box>

				<SessionNotice />

				<SignInForm mode={mode} onModeChange={setMode} />
			</Box>
		</Screen>
	);
}
