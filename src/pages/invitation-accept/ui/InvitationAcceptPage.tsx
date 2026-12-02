/**
 * Экран приёма приглашения (E8-S5, AC2–AC4, AC8; AD-13, AD-38, AD-48, AD-52,
 * AD-53).
 *
 * Композиция срезов живёт здесь, потому что только странице разрешено
 * импортировать несколько срезов (AD-50):
 * - `entities/session` даёт состояние сессии и доступ к токену;
 * - `entities/workspace` — готовый итог разбора ссылки и `useAcceptInvitation`;
 * - `shared/ui` — единственная дверь к разметке (AD-52).
 *
 * Что решает страница, а что — модель: видимость сообщений, доступность кнопки и
 * тексты приходят из `invitationAcceptScreenState`. В JSX не остаётся ни одного
 * сравнения фазы: иначе `403` и `409` защищались бы в разметке, а не в модели.
 *
 * Чего здесь нет и почему: разбора URL (он живёт в маршруте `app/invite.tsx` —
 * единственное место с нативным адаптером), отправки почты и сборки ссылки
 * (AD-13), переключения активного workspace (это E8-S6), кэша ответа (AD-51) и
 * записи в SQLite (AD-48).
 */

import { useRouter } from 'expo-router';
import { useCallback } from 'react';
import { ScrollView } from 'react-native';

import { sessionAuth, useSession } from '@/entities/session';
import { invitationLinkNotice, useAcceptInvitation } from '@/entities/workspace';
import { ROUTES } from '@/shared/config';
import {
  Box,
  Button,
  Input,
  PageHeader,
  Screen,
  Text,
  useAppScrollPaddingBottom,
  usePageBack,
} from '@/shared/ui';

import {
  INVITATION_ACCEPT_SCREEN_TEST_IDS as IDS,
  invitationAcceptScreenState,
} from '../model/invitationAcceptScreenState';

/** Параметры экрана: уже разобранная маршрутом ссылка. */
export interface InvitationAcceptPageProps {
  /** Путь ссылки; `null` — экран открыт без ссылки. */
  readonly path?: string | readonly string[] | null;
  /** Параметры запроса ссылки; `null` — их нет. */
  readonly queryParams?:
    | Readonly<Record<string, string | readonly string[] | null | undefined>>
    | null;
}

/**
 * Сообщение экрана: текст и код отдельными строками (AD-38).
 *
 * Код печатается здесь, а не в тексте сообщения: иначе один и тот же код
 * печатался бы дважды и читался бы как две разные причины.
 */
function Notice({
  testID,
  text,
  code,
}: {
  readonly testID: string;
  readonly text: string;
  readonly code: string | null;
}) {
  return (
    <Box
      testID={testID}
      gap="sm"
      padding="sm"
      radius="md"
      border="subtle"
      background="surface"
    >
      <Text variant="body" tone="danger">
        {text}
      </Text>
      {code === null ? null : (
        <Text variant="caption" tone="muted">
          {code}
        </Text>
      )}
    </Box>
  );
}

/**
 * Экран приёма приглашения.
 *
 * Токен из ссылки попадает в то же поле, что и вставленный вручную, и запрос
 * уходит только по жесту подтверждения (AC2): экран ничего не отправляет
 * сам ни при открытии, ни при заполнении поля.
 */
export function InvitationAcceptPage({
  path = null,
  queryParams = null,
}: InvitationAcceptPageProps) {
  const router = useRouter();
  const { state } = useSession();

  // Разбор ссылки — чистое решение среза: страница только передаёт результат
  // дальше, ничего не выбирая сама.
  const link = invitationLinkNotice({ path, queryParams });

  const accept = useAcceptInvitation({
    auth: sessionAuth,
    sessionState: state,
    initialToken: link.token,
  });

  const view = invitationAcceptScreenState({
    linkIssue: link.issue,
    accept,
    online: accept.online,
  });

  const openWorkspaces = useCallback(() => {
    // Список областей — экран E8-S1, адрес берётся из реестра маршрутов: строка
    // пути не повторяется на экране. Активный workspace здесь не переключается:
    // это E8-S6, и приём не имеет права менять выбор пользователя.
    router.push(ROUTES.workspaces);
  }, [router]);

  const scrollBottomPad = useAppScrollPaddingBottom();

  /**
   * «Назад» приглашения (CAP-2; header-contract.md).
   *
   * Родитель места — области: экран открывается по ссылке, истории может не быть
   * вовсе, и тогда возврат идёт в корень приложения. Правило «история или
   * fallback» живёт в `usePageBack`, а не в разметке: своего ряда «назад +
   * заголовок» у экрана больше нет.
   */
  const goBack = usePageBack({ fallback: ROUTES.workspaces });

  return (
    <Screen testID={IDS.screen}>
      {/* Шапка вне прокрутки (CAP-1): заголовок страницы и единственный «назад». */}
      <PageHeader title={view.title} onBack={goBack} />

      <ScrollView className="flex-1" contentContainerStyle={{ paddingBottom: scrollBottomPad }}>
        <Box padding="md" gap="md">
          <Text variant="caption" tone="muted">
            {view.hint}
          </Text>

          <Box gap="sm">
            <Text variant="label" tone="muted">
              {view.tokenLabel}
            </Text>
            <Input
              value={view.token}
              onChangeText={accept.setToken}
              placeholder={view.tokenPlaceholder}
              autoCapitalize="none"
              autoCorrect={false}
              invalid={view.tokenIssueText !== null}
              // Поле закрыто, пока запрос идёт и пока приглашение уже принято:
              // менять значение, которое в полёте или уже не нужно, нечего.
              editable={view.accepted === null && !view.submit.pending}
              testID={IDS.tokenInput}
              accessibilityLabel={view.tokenLabel}
            />
            {view.inlineTokenIssueText === null ? null : (
              <Text variant="caption" tone="danger" testID={IDS.invalidToken}>
                {view.inlineTokenIssueText}
              </Text>
            )}
          </Box>

          <Button
            onPress={accept.submit}
            isDisabled={!view.submit.enabled}
            testID={IDS.submit}
            accessibilityLabel={view.submit.label}
          >
            {view.submit.label}
          </Button>

          {view.offlineHint === null ? null : (
            <Text variant="caption" tone="muted">
              {view.offlineHint}
            </Text>
          )}

          {view.invalidToken.visible ? (
            <Notice
              testID={IDS.invalidToken}
              text={view.invalidToken.text ?? ''}
              code={view.invalidToken.code}
            />
          ) : null}

          {view.accepted === null ? null : (
            <Box
              testID={IDS.accepted}
              gap="sm"
              padding="md"
              radius="md"
              border="subtle"
              background="surface"
            >
              <Text variant="body">{view.accepted.name}</Text>
              <Text variant="caption" tone="muted">
                {view.accepted.roleLabel}
              </Text>
              {view.unsupportedRoleText === null ? null : (
                <Text variant="caption" tone="muted">
                  {view.unsupportedRoleText}
                </Text>
              )}
              <Button
                size="sm"
                onPress={openWorkspaces}
                testID={IDS.acceptedOpenWorkspaces}
                accessibilityLabel={view.accepted.openWorkspacesLabel}
              >
                {view.accepted.openWorkspacesLabel}
              </Button>
            </Box>
          )}

          {view.forbidden.visible ? (
            <Notice
              testID={IDS.forbidden}
              text={view.forbidden.text ?? ''}
              code={view.forbidden.code}
            />
          ) : null}

          {view.conflict.visible ? (
            <Notice
              testID={IDS.conflict}
              text={view.conflict.text ?? ''}
              code={view.conflict.code}
            />
          ) : null}

          {view.expired.visible ? (
            <Notice
              testID={IDS.expired}
              text={view.expired.text ?? ''}
              code={view.expired.code}
            />
          ) : null}

          {view.error.visible ? (
            <Notice
              testID={IDS.error}
              text={view.error.text ?? ''}
              code={view.error.code}
            />
          ) : null}
        </Box>
      </ScrollView>
    </Screen>
  );
}
