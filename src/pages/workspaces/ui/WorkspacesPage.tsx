/**
 * Экран рабочых областей: список, создание общей области, роль (E8-S1, AC7, AC8;
 * AD-10, AD-11, AD-38, AD-48, AD-50, AD-51).
 *
 * Композиция срезов живёт здесь, потому что только странице разрешено
 * импортировать несколько срезов (AD-50):
 * - `entities/session` даёт состояние сессии и доступ к токену;
 * - `entities/workspace` — список (`useWorkspaceList`), форму создания
 *   (`useCreateWorkspace`) и чистую модель ролей (`workspaceCapabilities`);
 * - `shared/ui` — единственная дверь к разметке (AD-52).
 *
 * Что решает страница, а что — модель: видимость строк, пустота, отказ,
 * нераспознанное значение и доступность кнопки «Создать» приходят из
 * `workspacesScreenState`. В JSX не остаётся ни одного сравнения `kind`, `role`
 * или `lifecycle` — иначе `PERSONAL` защищался бы в разметке, а не в модели.
 *
 * Чего здесь нет:
 * - сети при открытии **списка заметок**: список областей — отдельное
 *   состояние, а не замена активного workspace (AC8), поэтому `workspaceId` и
 *   `revision` списка заметок не трогаются;
 * - действий над областью: переименование, удаление, восстановление, участники и
 *   приглашения — S2–S5. Для `PERSONAL` их не будет вовсе (AD-10), а здесь нет
 *   ни одного такого `testID` ни для одной области;
 * - кэша: закрыл экран — список забыт, следующий вход спрашивает сервер (AD-51).
 */

import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView } from 'react-native';

import { sessionAuth, useSession } from '@/entities/session';
import { useCreateWorkspace, useWorkspaceList } from '@/entities/workspace';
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

  const [formOpen, setFormOpen] = useState(false);

  const view = workspacesScreenState({ list, form: create, formOpen });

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
              accessibilityLabel="Назад к заметкам"
            >
              Назад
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
                  accessibilityLabel="Название рабочей области"
                />
                <Box className="flex-row" gap="sm" justify="end">
                  {/* Свернуть форму — единственный способ отказаться от
                      намерения, не покидая экран. */}
                  <Button
                    size="sm"
                    onPress={closeCreate}
                    testID={IDS.createCancel}
                    accessibilityLabel="Свернуть форму создания"
                  >
                    {TEXTS.createCancel}
                  </Button>
                  <Button
                    size="sm"
                    onPress={submit}
                    isDisabled={!view.create.canSubmit}
                    testID={IDS.createSubmit}
                    accessibilityLabel="Создать рабочую область"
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
                        accessibilityLabel="Повторить создание"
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
                  accessibilityLabel="Новая рабочая область"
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
                  accessibilityLabel="Прочитать список ещё раз"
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
                {`${TEXTS.personalCountLabel}: ${view.personalCount} · ${TEXTS.sharedCountLabel}: ${view.sharedCount}`}
              </Text>
              {view.rows.map((row) => (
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
                      <Text variant="caption" tone="accent" testID={IDS.roleBadge}>
                        {row.roleLabel}
                      </Text>
                    </Box>
                  </Box>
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
                        accessibilityLabel="Настройки рабочей области"
                      >
                        {row.settingsLabel}
                      </Button>
                    </Box>
                  )}
                </Box>
              ))}
            </Box>
          )}
        </Box>
      </ScrollView>
    </Screen>
  );
}
