/**
 * Экран рабочих областей: список, создание общей области, роль, открытие папки
 * (E8-S1, E8-S7; AC7, AC8; AD-10, AD-11, AD-37, AD-38, AD-48, AD-50, AD-51).
 *
 * С инверсии точки входа это **главный экран** приложения: корень `/` рендерит
 * его, а заметки открываются только внутри области. Второго адреса у экрана нет —
 * поэтому «где я работаю» решается одним местом, а не двумя, и пустое состояние
 * здесь означает «областей нет», а не «заметок нет».
 *
 * Композиция срезов живёт здесь, потому что только странице разрешено
 * импортировать несколько срезов (AD-50):
 * - `entities/session` даёт состояние сессии и доступ к токену;
 * - `entities/workspace` — список (`useWorkspaceList`), форму создания
 *   (`useCreateWorkspace`) и справочник папок (`useWorkspaceDirectory`);
 * - `shared/ui` — единственная дверь к разметке (AD-52).
 *
 * Что решает страница, а что — модель: видимость строк, пустота, отказ,
 * нераспознанное значение, доступность кнопки «Создать» и возможность открыть
 * папку приходят из `workspacesScreenState`. В JSX не остаётся ни одного
 * сравнения `kind`, `role` или `lifecycle` — иначе `PERSONAL` и `READY`
 * защищались бы в разметке, а не в модели.
 *
 * Чего здесь нет:
 * - «активной области» (E8-S7): папка — место, а не режим, поэтому строка
 *   только открывает маршрут `/workspace/<id>/notes?name=…`, а выбор папки не
 *   хранится ни в SQLite, ни в модуле;
 * - сети при открытии **списка заметок**: список областей — отдельное
 *   состояние, а не фильтр списка заметок (AC8);
 * - действий над областью: переименование, удаление, восстановление, участники и
 *   приглашения — S2–S5. Для `PERSONAL` их не будет вовсе (AD-10), а здесь нет
 *   ни одного такого `testID` ни для одной области;
 * - кэша: закрыл экран — список забыт, следующий вход спрашивает сервер (AD-51).
 */

import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView } from 'react-native';

import { sessionAuth, useSession } from '@/entities/session';
import {
  useCreateWorkspace,
  useWorkspaceDirectory,
  useWorkspaceList,
} from '@/entities/workspace';
import {
  COPY,
  FOLDER_SETTINGS_ROUTE,
  folderNotesTarget,
} from '@/shared/config';
import {
  ActionIcon,
  Box,
  Button,
  EmptyState,
  Input,
  Screen,
  Skeleton,
  Text,
  useAppScrollPaddingBottom,
} from '@/shared/ui';

import { workspaceDirectoryRows } from '../model/directoryRows';
import {
  WORKSPACES_SCREEN_TEST_IDS as IDS,
  WORKSPACES_SCREEN_TEXTS as TEXTS,
  workspacesScreenState,
} from '../model/workspacesScreenState';
import type { WorkspacesScreenRow } from '../model/workspacesScreenState';
import { WorkspaceRowItem } from './WorkspaceRowItem';

/** Сколько заглушек показывает первая загрузка: список «не пуст на глаз». */
const LOADING_SKELETON_COUNT = 3;

/**
 * Экран списка рабочих областей.
 *
 * `formOpen` — эфемерное состояние экрана (AD-41): «раскрыта ли форма» не
 * хранится ни в проекции, ни в очереди команд. Список и форма живут в
 * React-состоянии срезов и перечитываются запросом, а не из памяти (AD-51).
 */
export function WorkspacesPage() {
  const router = useRouter();
  const session = useSession();

  const list = useWorkspaceList({ auth: sessionAuth });
  const create = useCreateWorkspace({ auth: sessionAuth, sessionState: session.state });
  const directory = useWorkspaceDirectory();

  const [formOpen, setFormOpen] = useState(false);

  const view = workspacesScreenState({ list, form: create, formOpen });

  /**
   * Успешное чтение списка дописывает справочник папок (миграция v8).
   *
   * Зачем это здесь, а не только в проходе проекции: проход читает `GET
   * /workspaces` при входе и возврате из background, а переименование области
   * приходит этим экраном. Без записи бейдж в корзине показывал бы старое имя до
   * следующего перезапуска — то есть до момента, когда проход снова прочитает
   * список.
   *
   * Что именно писать, решает `workspaceDirectoryRows`: только полный
   * прочитанный ответ (`ready`) даёт строки, `loading`/`error`/`unsupported`/
   * `empty` — `null`, то есть «писать нечего и трогать нечего» (AD-38). Удаление
   * покинутых папок сюда не входит: им владеет проход проекции, у которого
   * полный авторитетный список; экран дописывает и не соревнуется с ним.
   *
   * Строки — контрактные (`list.items`), а не строки экрана: справочник хранит
   * `kind`/`lifecycle` контракта, и перевод в его вход один — в хранилище.
   */
  const rowsToRemember = useMemo(
    () => workspaceDirectoryRows(list.phase, list.items),
    [list.phase, list.items],
  );
  const rememberRows = directory.remember;
  useEffect(() => {
    rememberRows(rowsToRemember);
  }, [rowsToRemember, rememberRows]);

  /**
   * Открытие папки: маршрут с идентификатором, именем и видом области (E8-S7, AC1).
   *
   * Папка — место, а не режим: нажатие ничего не запоминает, а ведёт на
   * `/workspace/<id>/notes?name=…&kind=…`. Имя и вид едут параметрами как
   * подсказка на первый кадр: источник подписи — справочник папок в SQLite (v8),
   * а параметр позволяет показать шапку раньше его чтения и работает для ссылки.
   *
   * Адрес собирает реестр (`folderNotesTarget`), а не эта страница: шаблон пути и
   * состав параметров объявлены один раз, поэтому переименование маршрута не
   * ищется по экранам.
   */
  const openWorkspace = useCallback(
    (row: WorkspacesScreenRow) => {
      router.push(
        folderNotesTarget({
          id: row.id,
          name: row.name,
          kind: row.kind === 'personal' ? 'PERSONAL' : 'SHARED',
        }),
      );
    },
    [router],
  );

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

  const scrollBottomPad = useAppScrollPaddingBottom();

  return (
    <Screen testID={IDS.screen}>
      <ScrollView
        className="flex-1"
        contentContainerStyle={{ paddingBottom: scrollBottomPad }}
      >
        {/* Боковой inset у шапки/формы и у `ListRow` — не у ScrollView:
            иначе scrollbar отступает от края. */}
        <Box gap="md" paddingY="md">
          <Box paddingX="md" gap="md">
          {/* Заголовок как у списка заметок: название и одно действие-иконка.
              «Назад» живёт в нижнем баре и не дублируется на странице. */}
          <Box className="flex-row items-center justify-between" gap="sm">
            <Text variant="title">{view.title}</Text>
            {view.create.open ? null : (
              <ActionIcon
                icon="add"
                label={COPY.workspaces.newA11y}
                onPress={openCreate}
                testID={IDS.createOpen}
              />
            )}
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
            ) : null}
          </Box>
          </Box>

          {view.kind === 'loading' ? (
            <Box paddingX="md" padding="sm" gap="sm">
              {Array.from({ length: LOADING_SKELETON_COUNT }, (_, index) => (
                <Skeleton key={`workspaces-skeleton-${index + 1}`} className="h-12 w-full" />
              ))}
            </Box>
          ) : view.kind === 'empty' ? (
            // Пустой список — состояние, а не ошибка (AC8): ни повтора, ни
            // красного текста.
            <Box paddingX="md">
              <EmptyState
                title={TEXTS.emptyTitle}
                description={view.emptyText ?? undefined}
                descriptionVariant="caption"
                testID={IDS.empty}
              />
            </Box>
          ) : view.kind === 'error' ? (
            <Box padding="lg" paddingX="md" gap="sm" align="center" testID={IDS.error}>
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
            <Box padding="lg" paddingX="md" gap="sm" align="center" testID={IDS.unsupported}>
              <Text variant="title">{TEXTS.unsupportedTitle}</Text>
              <Text variant="caption" tone="muted">
                {view.unsupportedText}
              </Text>
            </Box>
          ) : (
            <Box testID={IDS.list}>
              {view.rows.map((row, index) => (
                <WorkspaceRowItem
                  key={row.id}
                  row={row}
                  currentUserId={session.userId}
                  auth={sessionAuth}
                  bordered={index < view.rows.length - 1}
                  onOpen={openWorkspace}
                  onOpenSettings={(workspaceId) => {
                    router.push({
                      pathname: FOLDER_SETTINGS_ROUTE,
                      params: { workspaceId },
                    });
                  }}
                />
              ))}
            </Box>
          )}
        </Box>
      </ScrollView>
    </Screen>
  );
}
