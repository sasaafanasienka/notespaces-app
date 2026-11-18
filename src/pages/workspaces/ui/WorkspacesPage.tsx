/**
 * Экран рабочых областей: список, создание общей области, роль, активный
 * workspace (E8-S1, E8-S6; AC7, AC8; AD-10, AD-11, AD-37, AD-38, AD-48, AD-50,
 * AD-51).
 *
 * Композиция срезов живёт здесь, потому что только странице разрешено
 * импортировать несколько срезов (AD-50):
 * - `entities/session` даёт состояние сессии и доступ к токену;
 * - `entities/workspace` — список (`useWorkspaceList`), форму создания
 *   (`useCreateWorkspace`), чистую модель ролей (`workspaceCapabilities`), выбор
 *   активной области (`useWorkspaceSelection`) и его резолв
 *   (`resolveActiveWorkspace`);
 * - `shared/ui` — единственная дверь к разметке (AD-52).
 *
 * Что решает страница, а что — модель: видимость строк, пустота, отказ,
 * нераспознанное значение, доступность кнопки «Создать», бейдж активной области и
 * действие «сделать активным» приходят из `workspacesScreenState`. В JSX не
 * остаётся ни одного сравнения `kind`, `role`, `lifecycle` или «активна ли» —
 * иначе `PERSONAL` и `READY` защищались бы в разметке, а не в модели.
 *
 * Чего здесь нет:
 * - сети при открытии **списка заметок**: список областей — отдельное
 *   состояние, а не замена активного workspace (AC8), поэтому `workspaceId` и
 *   `revision` списка заметок не трогаются;
 * - действий над областью: переименование, удаление, восстановление, участники и
 *   приглашения — S2–S5. Для `PERSONAL` их не будет вовсе (AD-10), а здесь нет
 *   ни одного такого `testID` ни для одной области;
 * - кэша: закрыл экран — список забыт, следующий вход спрашивает сервер (AD-51).
 *   Выбор активной области — исключение по природе: это не список, а состояние
 *   процесса, и оно живёт до выхода из сессии (AD-41).
 */

import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView } from 'react-native';

import { sessionAuth, useSession } from '@/entities/session';
import {
  personalWorkspaceCandidateId,
  reconcileWorkspaceSelection,
  resolveActiveWorkspace,
  selectWorkspace,
  useCreateWorkspace,
  useWorkspaceList,
  useWorkspaceSelection,
  workspaceCandidates,
  type WorkspaceSelection,
} from '@/entities/workspace';
import { COPY } from '@/shared/config';
import { Box, Button, Input, Screen, Skeleton, Text } from '@/shared/ui';

import {
  WORKSPACES_SCREEN_TEST_IDS as IDS,
  WORKSPACES_SCREEN_TEXTS as TEXTS,
  workspacesScreenState,
} from '../model/workspacesScreenState';

/** Сколько заглушек показывает первая загрузка: список «не пуст на глаз». */
const LOADING_SKELETON_COUNT = 3;

/**
 * Экран списка рабочых областей.
 *
 * `formOpen` — эфемерное состояние экрана (AD-41): «раскрыта ли форма» не
 * хранится ни в проекции, ни в очереди команд. Список и форма живут в
 * React-состоянии срезов и перечитываются запросом, а не из памяти (AD-51).
 */
export function WorkspacesPage() {
  const router = useRouter();
  const { state } = useSession();

  const list = useWorkspaceList({ auth: sessionAuth });
  const create = useCreateWorkspace({ auth: sessionAuth, sessionState: state });
  const selection = useWorkspaceSelection();

  const [formOpen, setFormOpen] = useState(false);

  /**
   * Активный workspace (E8-S6, AC1, AC3).
   *
   * Личный id берётся из уже прочитанного списка: `useActiveWorkspace` здесь не
   * монтируется, потому что он запустил бы полный проход проекции при открытии
   * списка областей. Правило «ровно одна `PERSONAL` с `READY`» живёт в
   * `personalWorkspaceCandidateId`, а сам резолв — в чистых функциях среза.
   */
  const candidates = useMemo(() => workspaceCandidates(list.rows), [list.rows]);
  const personalWorkspaceId = useMemo(
    () => personalWorkspaceCandidateId(candidates),
    [candidates],
  );
  const selectedId = selection === null ? null : selection.workspaceId;
  const active = useMemo(
    () =>
      resolveActiveWorkspace({
        selection: selectedId,
        personalWorkspaceId,
        workspaces: candidates,
      }),
    [selectedId, personalWorkspaceId, candidates],
  );

  const view = workspacesScreenState({ list, form: create, formOpen, active });

  /**
   * Снятие мёртвого выбора (E8-S6, AC3).
   *
   * Решает тот же резолвер, применяет хранилище, а условие — авторитетность
   * списка: после `loading`/`error`/`unsupported` о доступности области не
   * известно ничего, и стирать по ним выбор значило бы терять его при каждом
   * открытии экрана. `ready`/`empty` — полный прочитанный ответ сервера.
   */
  const listPhase = list.phase;
  useEffect(() => {
    if (listPhase !== 'ready' && listPhase !== 'empty') {
      return;
    }

    reconcileWorkspaceSelection({
      selection: selectedId,
      personalWorkspaceId,
      workspaces: candidates,
    });
  }, [listPhase, selectedId, personalWorkspaceId, candidates]);

  /** Выбор активной области — единственное действие строки (E8-S6, AC1). */
  const activate = useCallback((target: WorkspaceSelection) => {
    selectWorkspace(target);
  }, []);

  // Успешное создание перечитывает список **запросом** (AC2): локальной
  // вставки строки нет, иначе роль и `lifecycle` пришли бы из догадки.
  const reload = list.reload;
  const createdRevision = create.createdRevision;

  useEffect(() => {
    if (createdRevision === 0) return;

    reload();
  }, [createdRevision, reload]);

  const openCreate = useCallback(() => {
    setFormOpen(true);
  }, []);

  const closeCreate = useCallback(() => {
    setFormOpen(false);
  }, []);

  const submit = create.submit;
  const retryCreate = useCallback(() => {
    submit();
  }, [submit]);

  return (
    <Screen testID={IDS.screen}>
      <ScrollView className="flex-1">
        <Box padding="md" gap="md">
          <Box className="flex-row justify-between items-center" gap="sm">
            <Button
              size="sm"
              onPress={() => {
                // Штатный `back`: экран не вводит своих переходов и deep links.
                router.back();
              }}
              testID={IDS.back}
              accessibilityLabel={COPY.workspaces.backA11y}
            >
              {COPY.common.back}
            </Button>
            <Text variant="subtitle">{view.title}</Text>
          </Box>

          {/* Форма создания живёт отдельно от списка: отказ создания не
              скрывает уже прочитанные области, а `DEGRADED` объясняет, почему
              запрос не начнётся (AC5). */}
          <Box gap="sm">
            {view.create.open ? (
              <Box gap="sm" padding="sm" radius="md" border="subtle" background="surface">
                <Text variant="label" tone="muted">
                  {TEXTS.createNameLabel}
                </Text>
                <Input
                  value={view.create.name}
                  onChangeText={create.setName}
                  placeholder={TEXTS.createNamePlaceholder}
                  autoCapitalize="none"
                  autoCorrect={false}
                  // Поле доступно и в `DEGRADED`: недоступна кнопка, а не ввод.
                  editable={view.create.editable}
                  testID={IDS.createName}
                  accessibilityLabel={COPY.workspaces.nameA11y}
                />
                <Box className="flex-row" gap="sm" justify="end">
                  {/* Свернуть форму — единственный способ отказаться от
                      намерения, не покидая экран. */}
                  <Button
                    size="sm"
                    onPress={closeCreate}
                    testID={IDS.createCancel}
                    accessibilityLabel={COPY.workspaces.collapseCreateA11y}
                  >
                    {TEXTS.createCancel}
                  </Button>
                  <Button
                    size="sm"
                    onPress={submit}
                    isDisabled={!view.create.canSubmit}
                    testID={IDS.createSubmit}
                    accessibilityLabel={COPY.workspaces.createA11y}
                  >
                    {view.create.submitLabel}
                  </Button>
                </Box>
                {view.create.needsNetworkText === null ? null : (
                  <Text variant="caption" tone="muted">
                    {view.create.needsNetworkText}
                  </Text>
                )}
                {view.create.errorText === null ? null : (
                  <Box gap="sm">
                    <Text variant="caption" tone="danger" testID={IDS.createError}>
                      {view.create.errorCode === null
                        ? view.create.errorText
                        : `${view.create.errorText} (${view.create.errorCode})`}
                    </Text>
                    {/* Повтор — тот же ключ и то же тело: намерение не
                        пересобирается (AC4). */}
                    {view.create.showRetry ? (
                      <Button
                        size="sm"
                        onPress={retryCreate}
                        testID={IDS.createRetry}
                        accessibilityLabel={COPY.workspaces.retryCreateA11y}
                      >
                        {TEXTS.createRetry}
                      </Button>
                    ) : null}
                  </Box>
                )}
              </Box>
            ) : (
              <Box className="flex-row justify-end">
                <Button
                  size="sm"
                  onPress={openCreate}
                  testID={IDS.createOpen}
                  accessibilityLabel={COPY.workspaces.newA11y}
                >
                  {TEXTS.createOpen}
                </Button>
              </Box>
            )}
          </Box>

          {view.kind === 'loading' ? (
            <Box padding="sm" gap="sm">
              {Array.from({ length: LOADING_SKELETON_COUNT }, (_, index) => (
                <Skeleton key={`workspaces-skeleton-${index + 1}`} className="h-12 w-full" />
              ))}
            </Box>
          ) : view.kind === 'empty' ? (
            // Пустой список — состояние, а не ошибка (AC8): ни повтора, ни
            // красного текста.
            <Box padding="lg" gap="sm" align="center" testID={IDS.empty}>
              <Text variant="title">{TEXTS.emptyTitle}</Text>
              <Text variant="caption" tone="muted">
                {view.emptyText}
              </Text>
            </Box>
          ) : view.kind === 'error' ? (
            <Box padding="lg" gap="sm" align="center" testID={IDS.error}>
              <Text variant="title">{TEXTS.listErrorTitle}</Text>
              <Text variant="caption" tone="muted">
                {view.errorText}
              </Text>
              {view.errorCode === null ? null : (
                <Text variant="caption" tone="muted">
                  {`${TEXTS.listErrorCodeLabel}: ${view.errorCode}`}
                </Text>
              )}
              {/* Повтор только там, где он осмыслен: зацикленный курсор не
                  лечится тем же запросом (AC1). */}
              {view.showErrorRetry ? (
                <Button
                  size="sm"
                  onPress={list.reload}
                  testID={IDS.errorRetry}
                  accessibilityLabel={COPY.workspaces.readListA11y}
                >
                  {TEXTS.listErrorRetry}
                </Button>
              ) : null}
            </Box>
          ) : view.kind === 'unsupported' ? (
            // Незнакомое значение enum — не строка с угаданными правами (AD-38).
            <Box padding="lg" gap="sm" align="center" testID={IDS.unsupported}>
              <Text variant="title">{TEXTS.unsupportedTitle}</Text>
              <Text variant="caption" tone="muted">
                {view.unsupportedText}
              </Text>
            </Box>
          ) : (
            <Box testID={IDS.list} gap="sm">
              {/* Счётчики, а не «сколько всего на сервере»: их считает модель
                  строк, поэтому личная область не теряется среди общих (AC8). */}
              <Text variant="caption" tone="muted">
                {`${TEXTS.personalCount(view.personalCount)} · ${TEXTS.sharedCount(
                  view.sharedCount,
                )}`}
              </Text>
              {view.rows.map((row) => {
                // Локальная константа, а не свойство в замыкании: разметка не
                // должна получать `null` там, где действие показано.
                const target = row.activate;

                return (
                  <Box
                    key={row.id}
                    padding="sm"
                    radius="md"
                    border="subtle"
                    background="surface"
                    gap="sm"
                    testID={row.testID}
                  >
                    <Box className="flex-row justify-between items-center" gap="sm" testID={IDS.row}>
                      <Text variant="label">{row.name}</Text>
                      <Box className="flex-row items-center" gap="sm">
                        <Text variant="caption" tone="muted">
                          {row.kindLabel}
                        </Text>
                        {/* Активная область помечена словом (E8-S6, AC7): видно,
                            чьи строки читает список заметок. */}
                        {row.activeBadgeTestID === null ? null : (
                          <Text
                            variant="caption"
                            tone="accent"
                            testID={row.activeBadgeTestID}
                          >
                            {TEXTS.activeBadge}
                          </Text>
                        )}
                        <Text variant="caption" tone="accent" testID={IDS.roleBadge}>
                          {row.roleLabel}
                        </Text>
                      </Box>
                    </Box>
                    {/* Действие строки (E8-S6, AC6): «сделать активным» — не
                        действие над областью, а фильтр чтения, поэтому оно есть и
                        у личной, и у общей области с ролью участника. У
                        `DELETING`/`TOMBSTONED` его нет: модель не даёт
                        `canCreateNotes`, и выбирать там нечего. */}
                    {target === null ? null : (
                      <Box className="flex-row justify-end">
                        <Button
                          size="sm"
                          onPress={() => {
                            activate(target);
                          }}
                          testID={row.activateTestID ?? undefined}
                          accessibilityLabel={COPY.workspaces.activateA11y}
                        >
                          {row.activateLabel ?? TEXTS.activate}
                        </Button>
                      </Box>
                    )}
                    {/* Вход в настройки области (E8-S2, AC9): переименование,
                        удаление и восстановление живут на отдельном экране. У
                        личной области входа нет — действия для неё не существует,
                        а не «спрятано» (AD-10). */}
                    {row.settingsTestID === null ? null : (
                      <Box className="flex-row justify-end">
                        <Button
                          size="sm"
                          onPress={() => {
                            router.push(`/workspace/${row.id}`);
                          }}
                          testID={row.settingsTestID}
                          accessibilityLabel={COPY.workspaces.settingsA11y}
                        >
                          {row.settingsLabel}
                        </Button>
                      </Box>
                    )}
                  </Box>
                );
              })}
            </Box>
          )}
        </Box>
      </ScrollView>
    </Screen>
  );
}
