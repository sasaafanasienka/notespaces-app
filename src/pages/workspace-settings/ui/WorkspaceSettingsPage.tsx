/**
 * Экран настроек рабочей области (E8-S2, AC1–AC6, AC8, AC9; AD-10, AD-11, AD-24,
 * AD-32, AD-36, AD-46, AD-50).
 *
 * Композиция срезов живёт здесь, потому что только странице разрешено
 * импортировать несколько срезов (AD-50):
 * - `entities/session` даёт состояние сессии и доступ к токену;
 * - `entities/workspace` — хук настроек (`useWorkspaceSettings`) и чистую модель
 *   жизненного цикла;
 * - `shared/ui` — единственная дверь к разметке (AD-52).
 *
 * Что решает страница, а что — модель: вид, тексты состояний, доступность
 * кнопок, `testID` строк состояния и отказа приходят из
 * `workspaceSettingsScreenState`. В JSX не остаётся ни одного сравнения
 * `kind`, `role` или `lifecycle` — иначе `PERSONAL` защищался бы в разметке.
 *
 * Чего здесь нет и почему:
 * - кнопки «отменить удаление» (сага клиентом не отменяется, AD-11);
 * - опроса по таймеру (в контракте нет интервала — NFR5): обновление по жесту
 *   и по возврату в foreground;
 * - удаления локальных строк после `202`/`DELETING`/`TOMBSTONED`: данные чистит
 *   только барьер AD-32, и страница о нём не знает (AC7);
 * - кэша: состояние живёт в контроллере экрана и перечитывается `GET` (AD-51).
 */

import { useCallback, useState } from 'react';
import { ScrollView } from 'react-native';

import { sessionAuth, useSession } from '@/entities/session';
import {
  deviceAppState,
  useWorkspaceInvitations,
  useWorkspaceMembers,
  useWorkspaceSettings,
  type WorkspaceMembersWorkspace,
} from '@/entities/workspace';
import { COPY, ROUTES } from '@/shared/config';
import {
  Box,
  Button,
  Input,
  PageHeader,
  Screen,
  Skeleton,
  Text,
  useAppScrollPaddingBottom,
  usePageBack,
} from '@/shared/ui';

import {
  invitationsSectionState,
  membersSectionState,
  WORKSPACE_SETTINGS_SCREEN_TEST_IDS as IDS,
  WORKSPACE_SETTINGS_SCREEN_TEXTS as TEXTS,
  workspaceSettingsScreenState,
} from '../model/workspaceSettingsScreenState';

/** Параметры страницы: идентификатор области приходит из маршрута. */
export interface WorkspaceSettingsPageProps {
  readonly workspaceId: string;
}

/** Параметры секции участников. */
interface WorkspaceMembersSectionProps {
  readonly workspaceId: string;
  /** Роль и владелец области — вход решения `canRemoveMember` (AC5). */
  readonly workspace: WorkspaceMembersWorkspace;
  /** Принципал сессии; `null` — ещё не известен. */
  readonly currentUserId: string | null;
  readonly sessionState: string;
}

/**
 * Секция участников (E8-S3, AC1–AC5; AD-11, AD-18, AD-51).
 *
 * Отдельный компонент, а не часть разметки экрана: хук нельзя вызывать условно, а
 * у личной области секции нет и запроса `GET …/members` быть не должно (AC6).
 * Видимость решает `workspaceSettingsScreenState`, поэтому «нет запроса» следует
 * из того, что компонент не смонтирован, а не из флага внутри хука.
 *
 * В JSX нет ни одного сравнения `role`/`kind`: что видно, что можно и каким
 * `testID` — приходит из `membersSectionState`.
 */
function WorkspaceMembersSection({
  workspaceId,
  workspace,
  currentUserId,
  sessionState,
}: WorkspaceMembersSectionProps) {
  const members = useWorkspaceMembers({
    workspaceId,
    auth: sessionAuth,
    sessionState,
    workspace,
    currentUserId,
  });
  // `online` берётся у самого хука: второго источника «сессия позволяет
  // мутацию» на экране нет.
  const view = membersSectionState({ members, online: members.online });

  return (
    <Box gap="sm" padding="sm" radius="md" border="subtle" background="surface">
      <Text variant="label">{view.title}</Text>

      {view.loading ? (
        <Text variant="caption" tone="muted">
          {view.loadingText}
        </Text>
      ) : null}

      {view.rows.length === 0 ? null : (
        <Box gap="sm" testID={IDS.membersList}>
          {view.rows.map((row) => (
            <Box
              key={row.userId}
              gap="sm"
              padding="sm"
              radius="md"
              border="subtle"
              testID={IDS.memberRow}
            >
              <Text variant="body" testID={IDS.memberEmail}>
                {row.email}
              </Text>
              <Text variant="caption" tone="muted" testID={IDS.memberRole}>
                {row.roleLabel}
              </Text>
              <Text variant="caption" tone="muted" testID={IDS.memberJoined}>
                {`${TEXTS.memberJoinedLabel} ${row.joinedAt}`}
              </Text>
              {row.removable ? (
                <Box className="flex-row" justify="end">
                  {/* Один `DELETE` без тела и без ключа; занятость строки гасит
                      второе нажатие (AC3). */}
                  <Button
                    size="sm"
                    variant="danger"
                    onPress={() => {
                      members.remove(row.userId);
                    }}
                    isDisabled={row.pending || !members.online}
                    testID={IDS.memberRemove}
                    accessibilityLabel={COPY.workspaces.settings.membersRemoveA11y}
                  >
                    {row.removeLabel}
                  </Button>
                </Box>
              ) : null}
              {row.blockedText === null ? null : (
                <Text variant="caption" tone="muted">
                  {row.blockedText}
                </Text>
              )}
            </Box>
          ))}
        </Box>
      )}

      {/* `items: []` — «никого нет», а не отказ (AC1). */}
      {view.emptyText === null ? null : (
        <Text variant="caption" tone="muted" testID={IDS.membersEmpty}>
          {view.emptyText}
        </Text>
      )}

      {/* `403` на чтении: состояние с объяснением, а не пустой список (AC2).
          Код — отдельной строкой, а не склейкой с объяснением (AD-38). */}
      {view.forbiddenText === null ? null : (
        <Box gap="sm" testID={IDS.membersForbidden}>
          <Text variant="label">{TEXTS.forbiddenTitle}</Text>
          <Text variant="caption" tone="muted">
            {view.forbiddenText}
          </Text>
          {view.forbiddenCode === null ? null : (
            <Text variant="caption" tone="muted">
              {`${TEXTS.errorCodeLabel}: ${view.forbiddenCode}`}
            </Text>
          )}
        </Box>
      )}

      {/* Отказ чтения/действия, кроме `409`: объяснение, код отдельной строкой и
          ручной повтор там, где он осмыслен (AC4). */}
      {view.errorText === null ? null : (
        <Box gap="sm" testID={IDS.membersError}>
          <Text variant="label">{view.errorTitle}</Text>
          <Text variant="caption" tone="muted">
            {view.errorText}
          </Text>
          {view.errorCode === null ? null : (
            <Text variant="caption" tone="muted">
              {`${TEXTS.errorCodeLabel}: ${view.errorCode}`}
            </Text>
          )}
          {view.showRetry ? (
            <Button
              size="sm"
              onPress={members.refresh}
              testID={IDS.errorRetry}
              accessibilityLabel={COPY.workspaces.settings.membersRetryA11y}
            >
              {TEXTS.membersRetry}
            </Button>
          ) : null}
        </Box>
      )}

      {/* `409`: конфликт или идущая сага — список остаётся, код показывается
          дословно (AC4). */}
      {view.conflictText === null ? null : (
        <Box gap="sm" testID={IDS.memberConflict}>
          <Text variant="caption" tone="danger">
            {view.conflictText}
          </Text>
          {view.conflictCode === null ? null : (
            <Text variant="caption" tone="muted">
              {`${TEXTS.errorCodeLabel}: ${view.conflictCode}`}
            </Text>
          )}
        </Box>
      )}

      {view.roleNote === null ? null : (
        <Text variant="caption" tone="muted">
          {view.roleNote}
        </Text>
      )}

      {view.unsupportedRoleNote === null ? null : (
        <Text variant="caption" tone="muted">
          {view.unsupportedRoleNote}
        </Text>
      )}

      {view.needsNetworkText === null ? null : (
        <Text variant="caption" tone="muted">
          {view.needsNetworkText}
        </Text>
      )}
    </Box>
  );
}

/** Параметры секции приглашений (E8-S4, AC1–AC7). */
interface WorkspaceInvitationsSectionProps {
  readonly workspaceId: string;
  readonly sessionState: string;
}

/**
 * Секция приглашений (E8-S4, AC1–AC7; AD-11, AD-13, AD-18, AD-48, AD-51).
 *
 * Отдельный компонент по той же причине, что и секция участников: хук нельзя
 * вызывать условно, а у личной области и вне `READY` секции нет и запроса
 * `GET …/invitations` быть не должно (AC4, AC5). Видимость решает
 * `workspaceSettingsScreenState`, поэтому «нет запроса» следует из того, что
 * компонент не смонтирован, а не из флага внутри хука.
 *
 * В JSX нет ни одного сравнения `status`, `role` или `kind`: что видно, что можно
 * и каким `testID` — приходит из `invitationsSectionState`. Токена приглашения
 * здесь нет и не будет: контракт 1.1.0 его не возвращает, поэтому ни поля, ни
 * кнопки «скопировать ссылку» (AC7).
 */
function WorkspaceInvitationsSection({
  workspaceId,
  sessionState,
}: WorkspaceInvitationsSectionProps) {
  const invitations = useWorkspaceInvitations({
    workspaceId,
    auth: sessionAuth,
    sessionState,
  });
  // `online` берётся у самого хука: второго источника «сессия позволяет
  // мутацию» на экране нет.
  const view = invitationsSectionState({
    invitations,
    online: invitations.online,
  });

  return (
    <Box gap="sm" padding="sm" radius="md" border="subtle" background="surface">
      <Text variant="label">{view.title}</Text>

      {view.loading ? (
        <Text variant="caption" tone="muted">
          {view.loadingText}
        </Text>
      ) : null}

      {view.rows.length === 0 ? null : (
        <Box gap="sm" testID={IDS.invitationsList}>
          {view.rows.map((row) => (
            <Box
              key={row.invitationId}
              gap="sm"
              padding="sm"
              radius="md"
              border="subtle"
              testID={IDS.invitationRow}
            >
              <Text variant="body" testID={IDS.invitationEmail}>
                {row.email}
              </Text>
              {/* Подпись не подменяет значение: рядом видно, что подтвердил
                  сервер (AC5, AD-38). */}
              <Text variant="caption" tone="muted" testID={IDS.invitationStatus}>
                {row.statusText}
              </Text>
              <Text variant="caption" tone="muted" testID={IDS.invitationExpires}>
                {`${TEXTS.invitationExpiresLabel} ${row.expiresAt} · ${TEXTS.invitationCreatedLabel} ${row.createdAt}`}
              </Text>
              {row.revocable ? (
                <Box className="flex-row" justify="end">
                  {/* Один `DELETE` без тела и без ключа; занятость строки гасит
                      второе нажатие (AC6). */}
                  <Button
                    size="sm"
                    variant="danger"
                    onPress={() => {
                      invitations.revoke(row.invitationId);
                    }}
                    isDisabled={row.pending || !invitations.online}
                    testID={IDS.invitationRevoke}
                    accessibilityLabel={COPY.workspaces.settings.invitationRevokeA11y}
                  >
                    {row.revokeLabel}
                  </Button>
                </Box>
              ) : null}
            </Box>
          ))}
        </Box>
      )}

      {/* `items: []` — «ожидающих приглашений нет», а не отказ (AC5). */}
      {view.emptyText === null ? null : (
        <Text variant="caption" tone="muted" testID={IDS.invitationsEmpty}>
          {view.emptyText}
        </Text>
      )}

      {/* `403` на чтении: состояние с объяснением, а не пустой список (AC5).
          Код — отдельной строкой, а не склейкой с объяснением (AD-38). */}
      {view.forbiddenText === null ? null : (
        <Box gap="sm" testID={IDS.invitationsForbidden}>
          <Text variant="label">{TEXTS.forbiddenTitle}</Text>
          <Text variant="caption" tone="muted">
            {view.forbiddenText}
          </Text>
          {view.forbiddenCode === null ? null : (
            <Text variant="caption" tone="muted">
              {`${TEXTS.errorCodeLabel}: ${view.forbiddenCode}`}
            </Text>
          )}
        </Box>
      )}

      {/* Отказ чтения/действия, кроме `409` и проверки формы: объяснение, код
          отдельной строкой и ручной повтор там, где он осмыслен (AC2, AC6). */}
      {view.errorText === null ? null : (
        <Box gap="sm">
          <Text variant="label">{view.errorTitle}</Text>
          <Text variant="caption" tone="muted">
            {view.errorText}
          </Text>
          {view.errorCode === null ? null : (
            <Text variant="caption" tone="muted">
              {`${TEXTS.errorCodeLabel}: ${view.errorCode}`}
            </Text>
          )}
          {view.showRetry ? (
            <Button
              size="sm"
              onPress={invitations.refresh}
              testID={IDS.errorRetry}
              accessibilityLabel={COPY.workspaces.settings.invitationsRetryA11y}
            >
              {TEXTS.invitationsRetry}
            </Button>
          ) : null}
        </Box>
      )}

      {/* `409`: конфликт, повтор ключа или идущая сага — список остаётся, код
          показывается дословно (AC4). */}
      {view.conflictText === null ? null : (
        <Box gap="sm" testID={IDS.invitationConflict}>
          <Text variant="caption" tone="danger">
            {view.conflictText}
          </Text>
          {view.conflictCode === null ? null : (
            <Text variant="caption" tone="muted">
              {`${TEXTS.errorCodeLabel}: ${view.conflictCode}`}
            </Text>
          )}
        </Box>
      )}

      {view.unsupportedStatusNote === null ? null : (
        <Text variant="caption" tone="muted">
          {view.unsupportedStatusNote}
        </Text>
      )}

      {/* Форма создания: только после успешного чтения, то есть после серверного
          подтверждения роли (AD-11). */}
      {view.createVisible ? (
        <Box
          gap="sm"
          padding="sm"
          radius="md"
          border="subtle"
          testID={IDS.invitationCreate}
        >
          <Text variant="label" tone="muted">
            {TEXTS.invitationEmailLabel}
          </Text>
          <Input
            value={view.email}
            onChangeText={invitations.setEmail}
            placeholder={TEXTS.invitationEmailPlaceholder}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            editable={view.emailEditable}
            testID={IDS.invitationEmailInput}
            accessibilityLabel={COPY.workspaces.settings.invitationEmailA11y}
          />
          {/* Отказ формы — типизированный код из модели, а не `alert` (AC1). */}
          {view.emailIssueText === null ? null : (
            <Text variant="caption" tone="danger">
              {view.emailIssueText}
            </Text>
          )}
          <Box className="flex-row" gap="sm" justify="end">
            <Button
              size="sm"
              onPress={invitations.submit}
              isDisabled={!view.canSubmit}
              testID={IDS.invitationSubmit}
              accessibilityLabel={COPY.workspaces.settings.invitationSubmitA11y}
            >
              {view.submitLabel}
            </Button>
          </Box>
          {/* AC7: ссылки у клиента нет, и экран не делает вид, что она есть. */}
          <Text variant="caption" tone="muted">
            {view.noLinkNote}
          </Text>
        </Box>
      ) : null}

      {view.needsNetworkText === null ? null : (
        <Text variant="caption" tone="muted">
          {view.needsNetworkText}
        </Text>
      )}
    </Box>
  );
}

/**
 * Экран настроек области.
 *
 * `renameOpen`/`deleteOpen`/`name` — эфемерное состояние экрана (AD-41):
 * раскрытая форма и черновик имени не хранятся ни в проекции, ни в очереди.
 * Подтверждённое состояние области — только из `GET /workspaces/{id}`.
 */
export function WorkspaceSettingsPage({ workspaceId }: WorkspaceSettingsPageProps) {
  const { state, userId } = useSession();

  const settings = useWorkspaceSettings({
    workspaceId,
    auth: sessionAuth,
    sessionState: state,
    appState: deviceAppState,
  });

  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [name, setName] = useState('');

  const view = workspaceSettingsScreenState({
    state: settings,
    online: settings.online,
    renameOpen,
    deleteOpen,
    name,
  });

  const openRename = useCallback(() => {
    // Черновик начинается с подтверждённого имени: клиент его не подставляет
    // заново после отказа и не обрезает (AC1).
    setName(view.nameText);
    setRenameOpen(true);
  }, [view.nameText]);

  const openDelete = useCallback(() => {
    setDeleteOpen(true);
  }, []);

  const rename = settings.rename;
  const submitRename = useCallback(() => {
    rename(name);
  }, [name, rename]);

  const remove = settings.remove;
  const confirmDelete = useCallback(() => {
    remove();
  }, [remove]);

  const restore = settings.restore;
  const runRestore = useCallback(() => {
    restore();
  }, [restore]);

  const scrollBottomPad = useAppScrollPaddingBottom();

  /**
   * «Назад» настроек области (CAP-2; header-contract.md).
   *
   * Родитель места — области: экран открывается из строки списка, и без истории
   * возврат идёт в корень приложения. Правило «история или fallback» живёт в
   * `usePageBack`, а не в разметке: своего возврата у экрана больше нет.
   */
  const goBack = usePageBack({ fallback: ROUTES.workspaces });

  return (
    <Screen testID={IDS.screen}>
      {/*
        Шапка вне прокрутки (CAP-1): заголовок — имя папки, подзаголовок —
        «настройки области». Имя стало заголовком страницы, поэтому самодельной
        строки «назад + заголовок» и второго заголовка в контенте больше нет.
      */}
      <PageHeader
        title={view.nameText}
        subtitle={COPY.notes.workspaceSettings}
        onBack={goBack}
        backLabel={COPY.workspaces.settings.backA11y}
      />

      <ScrollView className="flex-1" contentContainerStyle={{ paddingBottom: scrollBottomPad }}>
        <Box padding="md" gap="md">
          {view.hasWorkspace ? (
            view.metaText === null ? null : (
              <Text variant="caption" tone="muted" testID={IDS.meta}>
                {view.metaText}
              </Text>
            )
          ) : view.kind === 'loading' ? (
            <Box gap="sm">
              <Skeleton className="h-6 w-40" />
              <Skeleton className="h-4 w-56" />
            </Box>
          ) : null}

          {/* Обновление — жест, а не таймер: единственный источник статуса —
              `GET /workspaces/{id}` (AC6). */}
          <Box className="flex-row" gap="sm" justify="end">
            <Button
              size="sm"
              onPress={settings.refresh}
              testID={IDS.refresh}
              accessibilityLabel={COPY.workspaces.settings.refreshA11y}
            >
              {TEXTS.refresh}
            </Button>
          </Box>

          {/* Состояние жизненного цикла: `deleting`, `tombstoned` или `gone`.
              `testID` выбирает модель, поэтому разметка не сравнивает
              `lifecycle` (AC9). */}
          {view.statusTestID === null ? null : (
            <Box
              padding="sm"
              radius="md"
              border="subtle"
              background="surface"
              gap="sm"
              testID={view.statusTestID}
            >
              <Text variant="label">{view.statusTitle}</Text>
              <Text variant="caption" tone="muted">
                {view.statusText}
              </Text>
            </Box>
          )}

          {/* `403` — отдельное состояние с отдельным `testID`: роль в UI и
              авторитет сервера — разные вещи (AD-11). */}
          {view.errorTestID === null ? null : (
            <Box
              padding="lg"
              gap="sm"
              align="center"
              testID={view.errorTestID}
            >
              <Text variant="title">
                {view.kind === 'forbidden' ? TEXTS.forbiddenTitle : TEXTS.errorTitle}
              </Text>
              <Text variant="caption" tone="muted">
                {view.errorText}
              </Text>
              {view.errorCode === null ? null : (
                <Text variant="caption" tone="muted">
                  {`${TEXTS.errorCodeLabel}: ${view.errorCode}`}
                </Text>
              )}
              {view.showErrorRetry ? (
                <Button
                  size="sm"
                  onPress={settings.refresh}
                  testID={IDS.errorRetry}
                  accessibilityLabel={COPY.workspaces.settings.errorRetryA11y}
                >
                  {TEXTS.errorRetry}
                </Button>
              ) : null}
            </Box>
          )}

          {/* Отказ действия в уже прочитанном состоянии: `409` на restore или
              удалении, сеть во время `PATCH`. Код показывается как есть — иначе
              `IDEMPOTENCY_KEY_REUSED` и `WORKSPACE_DELETION_IN_PROGRESS`
              терялись бы на успешно прочитанном экране (AC4, AC5, AD-38). */}
          {view.failureText === null ? null : (
            <Box
              padding="sm"
              radius="md"
              border="subtle"
              background="surface"
              gap="sm"
              testID={IDS.failure}
            >
              <Text variant="caption" tone="danger">
                {view.failureCode === null
                  ? view.failureText
                  : `${view.failureText} (${view.failureCode})`}
              </Text>
              {view.showFailureRetry ? (
                <Button
                  size="sm"
                  onPress={settings.refresh}
                  testID={IDS.errorRetry}
                  accessibilityLabel={COPY.workspaces.settings.refreshA11y}
                >
                  {TEXTS.errorRetry}
                </Button>
              ) : null}
            </Box>
          )}

          {/* `409 CONFLICT`: конфликт версии показывается и перечитывается, а
              повтор остаётся жестом пользователя (AC2). */}
          {view.conflictText === null ? null : (
            <Text variant="caption" tone="danger" testID={IDS.conflict}>
              {view.conflictText}
            </Text>
          )}

          {/* Локальный запрет: PERSONAL, роль, идущая сага. Запрос не уходил, и
              это сказано прямо, а не выдано за отказ сервера (AD-10, AD-11). */}
          {view.blockedText === null ? null : (
            <Text variant="caption" tone="danger" testID={IDS.blocked}>
              {view.blockedText}
            </Text>
          )}

          {view.needsNetworkText === null ? null : (
            <Text variant="caption" tone="muted">
              {view.needsNetworkText}
            </Text>
          )}

          {/* Переименование: `PATCH` с merge-patch и версией. Формы нет для
              `PERSONAL`, для роли без права и вне `READY` — действие не
              «спрятано», а не объявлено (AC1, AC8). */}
          {view.rename.available ? (
            view.rename.open ? (
              <Box
                gap="sm"
                padding="sm"
                radius="md"
                border="subtle"
                background="surface"
              >
                <Text variant="label" tone="muted">
                  {TEXTS.renameNameLabel}
                </Text>
                <Input
                  value={view.rename.name}
                  onChangeText={setName}
                  placeholder={TEXTS.renameNamePlaceholder}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={view.rename.editable}
                  testID={IDS.renameName}
                  accessibilityLabel={COPY.workspaces.settings.renameNameA11y}
                />
                <Box className="flex-row" gap="sm" justify="end">
                  <Button
                    size="sm"
                    onPress={() => {
                      setRenameOpen(false);
                    }}
                    testID={IDS.renameClose}
                    accessibilityLabel={COPY.workspaces.settings.renameCloseA11y}
                  >
                    {TEXTS.renameClose}
                  </Button>
                  <Button
                    size="sm"
                    onPress={submitRename}
                    isDisabled={!view.rename.canSubmit}
                    testID={IDS.renameSubmit}
                    accessibilityLabel={COPY.workspaces.settings.renameSaveA11y}
                  >
                    {view.rename.submitLabel}
                  </Button>
                </Box>
                {view.rename.errorText === null ? null : (
                  <Text variant="caption" tone="danger" testID={IDS.renameError}>
                    {view.rename.errorCode === null
                      ? view.rename.errorText
                      : `${view.rename.errorText} (${view.rename.errorCode})`}
                  </Text>
                )}
              </Box>
            ) : (
              <Box className="flex-row justify-end">
                <Button
                  size="sm"
                  onPress={openRename}
                  testID={IDS.renameOpen}
                  accessibilityLabel={COPY.workspaces.settings.renameOpenA11y}
                >
                  {TEXTS.renameOpen}
                </Button>
              </Box>
            )
          ) : null}

          {/* Удаление: один `DELETE` с версией, `202` → `deleting`. Второй
              запрос не отправляется, отмены саги нет (AC3). */}
          {view.remove.available ? (
            view.remove.open ? (
              <Box
                gap="sm"
                padding="sm"
                radius="md"
                border="subtle"
                background="surface"
              >
                <Text variant="label">{TEXTS.deleteQuestion}</Text>
                <Box className="flex-row" gap="sm" justify="end">
                  <Button
                    size="sm"
                    onPress={() => {
                      setDeleteOpen(false);
                    }}
                    testID={IDS.deleteClose}
                    accessibilityLabel={COPY.workspaces.settings.deleteCloseA11y}
                  >
                    {TEXTS.deleteClose}
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onPress={confirmDelete}
                    isDisabled={!view.remove.canConfirm}
                    testID={IDS.deleteConfirm}
                    accessibilityLabel={COPY.workspaces.settings.deleteConfirmA11y}
                  >
                    {view.remove.confirmLabel}
                  </Button>
                </Box>
                {view.remove.pendingText === null ? null : (
                  <Text variant="caption" tone="muted" testID={IDS.deletePending}>
                    {view.remove.pendingText}
                  </Text>
                )}
              </Box>
            ) : (
              <Box className="flex-row justify-end">
                <Button
                  size="sm"
                  variant="danger"
                  onPress={openDelete}
                  testID={IDS.deleteOpen}
                  accessibilityLabel={COPY.workspaces.settings.deleteOpenA11y}
                >
                  {TEXTS.deleteOpen}
                </Button>
              </Box>
            )
          ) : null}

          {/* Восстановление: только `TOMBSTONED` и только владельцу. На `gone`
              действия нет вовсе — окно закрыто сервером (AC5, AD-46). */}
          {view.restore.visible ? (
            <Box gap="sm" padding="sm" radius="md" border="subtle" background="surface">
              <Button
                size="sm"
                onPress={runRestore}
                isDisabled={!view.restore.canPress}
                testID={IDS.restore}
                accessibilityLabel={COPY.workspaces.settings.restoreA11y}
              >
                {view.restore.label}
              </Button>
              {view.restore.blockedText === null ? null : (
                <Text variant="caption" tone="muted">
                  {view.restore.blockedText}
                </Text>
              )}
            </Box>
          ) : null}

          {/* Участники: секция существует только у общей области в `READY`
              (AC6). У `PERSONAL` её нет вовсе, поэтому и запроса
              `GET …/members` не бывает — компонент не смонтирован. */}
          {view.members.visible && settings.workspace !== null ? (
            <WorkspaceMembersSection
              workspaceId={workspaceId}
              workspace={{
                kind: settings.workspace.kind,
                role: settings.workspace.role,
                ownerId: settings.workspace.ownerId,
              }}
              currentUserId={userId}
              sessionState={state}
            />
          ) : null}

          {/* Приглашения: секция существует только у общей области в `READY`
              (AC4). У `PERSONAL` и вне `READY` её нет вовсе, поэтому и запроса
              `GET …/invitations` не бывает — компонент не смонтирован. */}
          {view.invitations.visible ? (
            <WorkspaceInvitationsSection workspaceId={workspaceId} sessionState={state} />
          ) : null}
        </Box>
      </ScrollView>
    </Screen>
  );
}
