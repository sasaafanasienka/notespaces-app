import { FlashList, type ListRenderItem, type ViewToken } from '@shopify/flash-list';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';

import {
  NoteListRow,
  NoteListRowSkeleton,
  formatNoteDate,
  syncNow,
  useNoteContentPrefetch,
  useNoteSyncStatus,
  useNoteSyncStates,
  useNotesList,
  type NoteProjection,
  type NotesListMode,
} from '@/entities/note';
import { SessionNotice, sessionAuth, useSession } from '@/entities/session';
import {
  knownWorkspaceCandidates,
  resolveActiveWorkspace,
  useActiveWorkspace,
  useWorkspaceSelection,
} from '@/entities/workspace';
import { SignOutButton } from '@/features/auth';
import { createAppCreateNoteController } from '@/features/create-note';
import { DeleteNoteButton, RestoreNoteButton, trashItemView } from '@/features/delete-note';
import { Box, Button, Screen, Text } from '@/shared/ui';
import { AppTabBar } from '@/widgets/app-tab-bar';
import { ConflictSheet } from '@/widgets/conflict-sheet';

import {
  NOTES_LIST_RESTART_MESSAGE,
  NOTES_LIST_RESTART_TITLE,
  formatNotesSyncStatus,
  resolveConflictSheet,
  resolveNotesActiveWorkspace,
  resolveNotesListScreen,
  resolveRowPress,
  toConflictSheetConflict,
} from '../model/screenState';
import { NotesListEmpty } from './NotesListEmpty';
import { NotesListError } from './NotesListError';

/**
 * Экран списка заметок и корзины (E2-S7, E6-S8).
 *
 * Композиция срезов живёт здесь, потому что только странице разрешено
 * импортировать несколько срезов одного слоя (AD-50):
 * - `entities/session` даёт состояние сессии и доступ к токену;
 * - `entities/workspace` по нему находит личный workspace и обновляет проекцию;
 * - `entities/note` читает строки этого workspace, черновики outbox и состояние
 *   синхронизации;
 * - `features/create-note`/`features/delete-note` — единственные инициаторы
 *   создания, удаления и восстановления (E6-S8, AC6). Страница не импортирует
 *   движок и не строит команды.
 *
 * Сеть отсюда не инициируется: её запускает движок проекции внутри
 * `useActiveWorkspace`, движок prefetch внутри `entities/note` и оркестратор
 * сессии. Экран рисуется из SQLite (AD-24), поэтому корзина в `DEGRADED` — не
 * ошибка, а данные с баннером.
 *
 * Активный workspace (E8-S6) — фильтр этого чтения: страница получает его из
 * `resolveActiveWorkspace` и передаёт его `workspace_id` в `useNotesList`,
 * `useNoteContentPrefetch` и создание заметки. Переключение не сбрасывает ни
 * курсор, ни очередь, ни строки: чистка сессии и сброс движка проекции здесь не
 * вызываются вовсе (AD-24, AD-37).
 *
 * Состояния (E6-S8, AC6) решает чистое ядро `model/screenState.ts`, а не JSX:
 * `trash-empty` — состояние, а не ошибка, а `testID`-контракт
 * (`notes-trash-open`, `notes-trash-list`, `note-restore`, `notes-trash-empty`)
 * проверяется статическим стражем.
 */

/** Сколько скелетонов висит в хвосте, пока читается следующая страница. */
const LOAD_MORE_SKELETON_COUNT = 3;

/**
 * `testID`-контракт разметки (AC6).
 *
 * Литералы живут в странице, потому что она — разметка: срез действия не знает,
 * как называется её кнопка, а второй словарь идентификаторов разошёлся бы с тем,
 * что проверяет `src/test/__tests__/notesListBoundary.test.ts`.
 */
const NOTES_TRASH_OPEN_TEST_ID = 'notes-trash-open';
const NOTES_WORKSPACES_OPEN_TEST_ID = 'notes-workspaces-open';
const NOTES_ACTIVE_WORKSPACE_TEST_ID = 'notes-active-workspace';
const NOTES_ACTIVE_WORKSPACE_LABEL_TEST_ID = 'notes-active-workspace-label';
const NOTES_TRASH_LIST_TEST_ID = 'notes-trash-list';
const NOTES_TRASH_EMPTY_TEST_ID = 'notes-trash-empty';
const NOTE_RESTORE_TEST_ID = 'note-restore';
const NOTE_DELETE_TEST_ID = 'note-delete';
const NOTE_PURGE_TEST_ID = 'note-purge';

/**
 * Элемент списка: заметка либо скелетон.
 *
 * Один тип на оба случая нужен, чтобы `FlashList` оставался смонтированным при
 * переходе «скелетоны → данные»: иначе первый кадр со списком пересоздавал бы
 * скролл-контейнер и добавлял работу на холодном старте.
 */
type NotesListItem =
  | {
      readonly kind: 'note';
      readonly id: string;
      readonly note: NoteProjection;
      /** Черновик из outbox: у него нет версии, удалять нечего (E6-S8, AC1). */
      readonly draft: boolean;
    }
  | { readonly kind: 'skeleton'; readonly id: string };

function createSkeletonItems(count: number, prefix: string): readonly NotesListItem[] {
  return Array.from({ length: count }, (_, index) => ({
    kind: 'skeleton' as const,
    id: `${prefix}-skeleton-${index + 1}`,
  }));
}

const LOAD_MORE_SKELETONS = createSkeletonItems(LOAD_MORE_SKELETON_COUNT, 'more');

const keyExtractor = (item: NotesListItem): string => item.id;

const getItemType = (item: NotesListItem): string => item.kind;

/**
 * Какая доля строки должна быть на экране, чтобы она считалась видимой (AC5).
 *
 * Половина карточки — компромисс: при `1.0` окно prefetch схлопывалось бы на
 * быстром скролле (строки проходят между кадрами измерения), при `0` в окно
 * попадали бы строки, которых пользователь ещё не видит.
 */
const VIEWABILITY_CONFIG = { itemVisiblePercentThreshold: 50 } as const;

/** Причина, по которой рабочая область не определена (AC1, AD-24). */
function describeWorkspaceError(code: string | null): string {
  if (code === 'WORKSPACE_AMBIGUOUS') {
    return 'У аккаунта больше одной личной рабочей области — список не может выбрать одну.';
  }

  if (code === null) {
    // Сети нет и локальной проекции нет: определить область нечем, пока
    // соединение не вернётся (AD-24).
    return 'Нет сети и локальных данных: подключитесь к сети, чтобы определить рабочую область.';
  }

  return 'У аккаунта нет личной рабочей области, доступной этой сборке.';
}

export function NotesListPage() {
  const session = useSession();
  const router = useRouter();

  const workspace = useActiveWorkspace({
    sessionState: session.state,
    // Поколение сессии: после явного выхода и нового входа проекция обязана
    // выгрузиться заново, даже если состояние уже снова `AUTHENTICATED` (AC6).
    sessionEpoch: session.epoch,
    auth: sessionAuth,
  });

  /**
   * Активный workspace — выбор пользователя, а не следствие резолва (E8-S6, AC1,
   * AC3, AC5).
   *
   * Кандидаты — то, что экран действительно знает без второго онлайн-чтения:
   * личная область из проекции и сделанный в этом процессе выбор. Правило
   * «выбор → PERSONAL → `null`» живёт в `resolveActiveWorkspace`; страница не
   * решает его повторно и никогда не берёт «первую из списка».
   *
   * Переключение — фильтр чтения: здесь меняется только `workspaceId`, который
   * получает `useNotesList`, поэтому ни курсор, ни очередь, ни строки не трогаются
   * (AD-24, AD-37).
   */
  const selection = useWorkspaceSelection();
  const active = useMemo(
    () =>
      resolveActiveWorkspace({
        selection: selection === null ? null : selection.workspaceId,
        personalWorkspaceId: workspace.workspaceId,
        workspaces: knownWorkspaceCandidates({
          personalWorkspaceId: workspace.workspaceId,
          selection,
        }),
      }),
    [selection, workspace.workspaceId],
  );
  const activeWorkspaceId = active === null ? null : active.id;
  const activeHeader = useMemo(() => resolveNotesActiveWorkspace(active), [active]);

  /**
   * Состояние резолва workspace для экрана (E8-S6, AC8).
   *
   * `workspace-missing` означает «workspace не определён», а не «ничего не
   * выбрано»: если активный workspace известен, он определён, даже когда личный
   * не резолвится (например, `WORKSPACE_AMBIGUOUS` при явно выбранной общей
   * области — выбирать тогда есть что).
   */
  const workspaceStatus = active === null ? workspace.status : 'ready';

  /**
   * Снимок синхронизации и открытый лист конфликта (E6-S6, AC5–AC7; E6-S7, AC3).
   *
   * Снимок приходит из публичного API `entities/note`, а не из движка: страница не
   * импортирует `shared/lib` (AD-50). Рост версии проекции перечитывает его так
   * же, как список: после pull мог появиться `NOTE_UPSERT`, после push — `REJECTED`.
   * Счётчик прогонов сессии — второй повод перечитать: оркестратор пишет `PARKED`
   * и `REJECTED` уже после ответа сервера, когда проекция не менялась.
   */
  const syncStatus = useNoteSyncStatus();
  const syncView = useMemo(() => formatNotesSyncStatus(syncStatus), [syncStatus]);
  const states = useNoteSyncStates({
    revision: workspace.revision + syncStatus.runs,
    problemCodes: syncStatus.problemCodes,
  });
  const [openEntityId, setOpenEntityId] = useState<string | null>(null);

  /** Явный жест (AC3): прогон просит смонтированный оркестратор. */
  const requestSyncNow = useCallback(() => {
    void syncNow();
  }, []);

  /**
   * Режим экрана и локальная ревизия (E6-S8, AC6).
   *
   * Режим — `list`/`trash`: корзина читается из той же SQLite, поэтому сеть её не
   * ломает. Локальная ревизия растёт после каждого действия пользователя:
   * постановка команды не меняет проекцию, и без неё строка не появилась бы или
   * не исчезла бы до следующего pull.
   */
  const [mode, setMode] = useState<NotesListMode>('list');
  const [localRevision, setLocalRevision] = useState(0);

  const bumpLocalRevision = useCallback(() => {
    setLocalRevision((value) => value + 1);
  }, []);

  const [createError, setCreateError] = useState<string | null>(null);

  /**
   * Создание из меню «+» (E6-S8, AC1): та же дверь, что была у кнопки, —
   * контроллер `features/create-note`. Страница только запускает его и
   * показывает отказ; транзакцию и команду по-прежнему пишет срез.
   */
  const createNote = useCallback(async () => {
    if (activeWorkspaceId === null) return;

    setCreateError(null);

    const controller = createAppCreateNoteController({
      workspaceId: activeWorkspaceId,
      onCreated: bumpLocalRevision,
    });

    try {
      const created = await controller.run();

      if (created === null) {
        setCreateError(controller.getState().error ?? 'Не удалось создать заметку.');
      }
    } finally {
      controller.dispose();
    }
  }, [activeWorkspaceId, bumpLocalRevision]);

  const openTrash = useCallback(() => {
    setMode('trash');
    bumpLocalRevision();
  }, [bumpLocalRevision]);

  const closeTrash = useCallback(() => {
    setMode('list');
    bumpLocalRevision();
  }, [bumpLocalRevision]);

  /**
   * Вход в список рабочих областей (E8-S1, AC8; E8-S6, AC1).
   *
   * Отдельный маршрут, а не режим этого экрана: список областей — второе
   * онлайн-чтение, и смешивать его с read-моделью SQLite значило бы завести
   * второй путь данных. Выбор активной области живёт на том экране, но это не
   * lifecycle: возврат с него не перечитывает и не чистит ничего — меняется
   * только фильтр списка (E8-S6, AC2).
   */
  const openWorkspaces = useCallback(() => {
    router.push('/workspaces');
  }, [router]);

  const { rows, drafts, status, hasMore, loadingMore, error, failureKind, total, loadMore, retry } =
    useNotesList({
      workspaceId: activeWorkspaceId,
      mode,
      // Рост версии проекции перезапускает чтение: после входа и после pull
      // строки появляются уже после того, как список прочитал пустую базу, а
      // после действия пользователя — локальная ревизия (E6-S8, AC6).
      revision: workspace.revision + localRevision + syncStatus.runs,
    });

  /**
   * Нажатие по строке (E3-S6, AC1; E6-S6, AC7).
   *
   * Что делать — открыть заметку или лист конфликта — решает чистая функция
   * `resolveRowPress`: конфликт обязан быть виден до чтения, иначе пользователь
   * откроет заметку, не узнав, что его изменение не сохранено. Маршрут строится
   * по `id` строки, а не по позиции в списке.
   */
  const openNote = useCallback(
    (noteId: string) => {
      if (resolveRowPress(states.states.get(noteId)) === 'open-sheet') {
        setOpenEntityId(noteId);

        return;
      }

      router.push({ pathname: '/note/[noteId]', params: { noteId } });
    },
    [router, states.states],
  );

  /** Видимый лист конфликта: только пока у сущности есть `PARKED` (AC6). */
  const sheet = useMemo(
    () => resolveConflictSheet({ states: states.states, openEntityId }),
    [states.states, openEntityId],
  );

  /**
   * Пропсы листа: перевод публичного снимка в вид модели.
   *
   * Перевод — здесь, а не в виджете: лист не знает ни `commandId`, ни `resolution`,
   * а страница не собирает поля руками (AC6, AD-50).
   */
  const sheetConflict = useMemo(
    () => (sheet.conflict === null ? null : toConflictSheetConflict(sheet.conflict)),
    [sheet.conflict],
  );

  /**
   * Видимые id — единственное, что страница передаёт prefetch (AC5).
   *
   * Список сам решает, какие строки видны, но окно строит движок: страница не
   * знает ни про 2 экрана вперёд, ни про лимиты. Состояние хранится ключом, а не
   * массивом: `onViewableItemsChanged` вызывается на каждый кадр прокрутки, и
   * новый массив с теми же id перезапускал бы сборку окна.
   */
  const [visibleIds, setVisibleIds] = useState<readonly string[]>([]);
  const visibleKeyRef = useRef('');

  const handleViewableItemsChanged = useCallback(
    ({ viewableItems }: { readonly viewableItems: readonly ViewToken<NotesListItem>[] }) => {
      const ids: string[] = [];

      for (const token of viewableItems) {
        if (!token.isViewable || token.item.kind !== 'note') {
          continue;
        }

        ids.push(token.item.id);
      }

      const key = ids.join('\u0000');

      if (key === visibleKeyRef.current) {
        return;
      }

      visibleKeyRef.current = key;
      setVisibleIds(ids);
    },
    [],
  );

  // Префетч окна: заголовки появятся только из скачанного контента (AD-47).
  // `enabled` — только `AUTHENTICATED`: в `DEGRADED` токен не обновлён (AC3), а в
  // корзине префетча нет вовсе: `TOMBSTONED` не показывается в обычном списке и
  // не попадает в его окно (E6-S8, AC7).
  const prefetch = useNoteContentPrefetch(mode === 'list' ? visibleIds : [], {
    workspaceId: activeWorkspaceId,
    auth: sessionAuth,
    enabled: session.state === 'AUTHENTICATED',
    revision: workspace.revision,
  });

  /** Решение «какой экран показать» — чистое ядро (AC3, E6-S8 AC6). */
  const screen = useMemo(
    () =>
      resolveNotesListScreen({
        restoring: session.restoring,
        sessionState: session.state,
        workspaceStatus,
        listStatus: status,
        // Вид отказа решает, есть ли у экрана повтор (E3H-S4, AC2).
        listFailureKind: failureKind,
        mode,
      }),
    [session.restoring, session.state, workspaceStatus, status, failureKind, mode],
  );

  /**
   * Строка с заголовком из скачанного окна (AD-47, E2-S5 AC5).
   *
   * Заголовок приходит из `useNoteContentPrefetch` и показывается сразу: запись
   * `notes.title` идёт отдельным соединением (AD-25), и перечитывание списка
   * сразу после неё ещё видит `NULL`. Без заголовка строка показывает
   * плейсхолдер (тип и дату), а не пустую строку.
   *
   * `contentState` решает `entities/note`: `loaded` — заголовок есть,
   * `missing` — ещё не скачано, `unavailable` — контент недоступен без сети
   * (AD-55). Строка не ходит ни в базу, ни в сеть (AC2).
   *
   * Действие под строкой — из `features/*` (E6-S8, AC6): в обычном списке
   * «Удалить», в корзине — срок очистки и действия строки. Черновик в обычном
   * списке рисуется той же строкой: заголовка у него нет, поэтому виден
   * плейсхолдер «тип и дата» (AD-47).
   */
  const renderItem: ListRenderItem<NotesListItem> = useCallback(
    ({ item }) => {
      if (item.kind === 'skeleton') {
        return <NoteListRowSkeleton />;
      }

      // В корзине строка не открывается: удалённая заметка не редактируется, а
      // единственные действия — «Восстановить» и явная очистка (AD-46). Нажатие
      // увело бы в редактор и в сокет, которого у `TOMBSTONED` быть не должно.
      const row = (
        <NoteListRow
          note={item.note}
          title={prefetch.titles.get(item.note.id)}
          contentState={prefetch.contentStateFor(item.note)}
          sync={states.states.get(item.note.id)}
          onPress={mode === 'trash' ? undefined : openNote}
        />
      );

      if (mode === 'trash') {
        const view = trashItemView(item.note, formatNoteDate);

        return (
          <Box>
            {row}
            <Box padding="md" gap="sm">
              {view.purgeAfterLabel === null ? null : (
                <Text variant="caption" tone="muted">
                  {`В корзине ${view.purgeAfterLabel}`}
                </Text>
              )}
              <RestoreNoteButton
                view={view}
                onChanged={bumpLocalRevision}
                restoreTestID={NOTE_RESTORE_TEST_ID}
                purgeTestID={NOTE_PURGE_TEST_ID}
              />
            </Box>
          </Box>
        );
      }

      return (
        <Box>
          {row}
          {/* У черновика нет серверной версии и строки `notes`: `DELETE_NOTE`
              против него невозможен, поэтому и кнопки удаления нет (AC1, AC3). */}
          {item.draft ? null : (
            <Box padding="md">
              <DeleteNoteButton
                noteId={item.note.id}
                baseVersion={item.note.version}
                onChanged={bumpLocalRevision}
                testID={NOTE_DELETE_TEST_ID}
              />
            </Box>
          )}
        </Box>
      );
    },
    [mode, prefetch.titles, prefetch.contentStateFor, openNote, states.states, bumpLocalRevision],
  );

  const items = useMemo<readonly NotesListItem[]>(() => {
    if (screen.kind === 'loading' || screen.kind === 'restoring') {
      return createSkeletonItems(screen.skeletonCount, 'first');
    }

    // Черновики идут первыми: они ещё не имеют `updated_at` в проекции, а
    // пользователь только что их создал (E6-S8, AC1).
    const draftRows = mode === 'list' ? drafts : [];
    const draftIds = new Set(draftRows.map((draft) => draft.id));
    const noteRows = mode === 'list' ? [...draftRows, ...rows] : rows;
    const notes = noteRows.map<NotesListItem>((note) => ({
      kind: 'note',
      id: note.id,
      note,
      draft: draftIds.has(note.id),
    }));

    // Скелетоны — только в хвосте и только во время догрузки.
    return loadingMore ? [...notes, ...LOAD_MORE_SKELETONS] : notes;
  }, [drafts, mode, rows, screen.kind, screen.skeletonCount, loadingMore]);

  const handleEndReached = useCallback(() => {
    loadMore();
  }, [loadMore]);

  const footer = useMemo(() => {
    if (error === null || (screen.kind !== 'list' && screen.kind !== 'trash-list')) {
      return null;
    }

    // Отказ догрузки: прочитанное остаётся на экране, рядом — повтор (AC3).
    return (
      <Box padding="md" gap="sm" align="center">
        <Text variant="caption" tone="danger">
          {error}
        </Text>
        <Button size="sm" onPress={retry} testID="notes-list-footer-retry">
          Повторить
        </Button>
      </Box>
    );
  }, [error, screen.kind, retry]);

  /**
   * Баннер отказа обновления проекции (AC3).
   *
   * Показывается, когда workspace уже известен, а последний проход упал: список
   * продолжает читаться из SQLite, данные не очищаются, `count` локальный.
   * На экранах ошибки баннер не нужен: там уже есть и причина, и повтор, а два
   * красных блока с двумя кнопками — шум.
   */
  const refreshBanner = useMemo(() => {
    if (workspace.error === null) {
      return null;
    }

    if (
      screen.kind === 'error' ||
      screen.kind === 'restart-required' ||
      screen.kind === 'workspace-error'
    ) {
      return null;
    }

    return (
      <Box padding="sm" gap="sm" testID="notes-list-refresh-error">
        <Text variant="caption" tone="danger">
          {`Не удалось обновить заметки: ${workspace.error}`}
        </Text>
        <Button size="sm" onPress={workspace.refresh} testID="notes-list-refresh-retry">
          Обновить ещё раз
        </Button>
      </Box>
    );
  }, [workspace.error, workspace.refresh, screen.kind]);

  // `REJECTED`/`LOGGED_OUT`: экран входа показывает gate (AC3, AC4). Пустой
  // список с ошибкой здесь означал бы «заметок нет» вместо «нужен вход».
  if (screen.kind === 'sign-in') {
    return null;
  }

  const inTrash = mode === 'trash';
  const totalLabel =
    total === null
      ? 'Локальная база'
      : inTrash
        ? `В корзине: ${total}`
        : `Всего: ${total}`;

  return (
    <Screen testID="notes-list-screen">
      <Box padding="md" gap="sm">
        <Box className="flex-row" justify="between" align="center">
          <Text variant="title">{inTrash ? 'Корзина' : 'Заметки'}</Text>
          <Text variant="caption" tone="muted" testID="notes-list-total">
            {totalLabel}
          </Text>
        </Box>
        {/* Активный workspace (E8-S6, AC1, AC7): видно, чьи строки читает
            список. Подпись и её наличие решает `resolveNotesActiveWorkspace`;
            когда workspace не определён, строки нет — экран покажет своё
            существующее состояние `notes-list-workspace-missing`. */}
        {activeHeader.visible ? (
          <Box
            className="flex-row items-center"
            gap="sm"
            testID={NOTES_ACTIVE_WORKSPACE_TEST_ID}
          >
            <Text variant="caption" tone="muted">
              {activeHeader.caption}
            </Text>
            <Text variant="label" testID={NOTES_ACTIVE_WORKSPACE_LABEL_TEST_ID}>
              {activeHeader.label}
            </Text>
          </Box>
        ) : null}
        {/* Явный выход живёт в `features/auth` (AC4): только `AUTHENTICATED`/
            `DEGRADED`, потому что в `REJECTED`/`LOGGED_OUT` экран уже на входе.
            Отдельная строка — чтобы подтверждение не сжимало заголовок. */}
        {screen.showSignOut ? (
          <Box className="flex-row justify-end">
            <SignOutButton />
          </Box>
        ) : null}
        {/* `DEGRADED` не выкидывает из приложения (AC3), но объясняет, почему
            изменения недоступны: баннер приходит из `entities/session`. */}
        {screen.showDegradedBanner ? <SessionNotice /> : null}
        {refreshBanner}
        {/* Действия экрана переехали в нижний бар: создание — меню «+», корзина —
            отдельный пункт, области и бургер — рядом. Здесь остаётся только
            состояние синхронизации и отказ создания. */}
        <Text variant="caption" tone={syncView.tone} testID="notes-sync-status">
          {syncView.label}
        </Text>
        {createError === null ? null : (
          <Text variant="caption" tone="danger" testID="notes-create-error">
            {createError}
          </Text>
        )}
      </Box>

      <Box fill>
      {screen.kind === 'workspace-missing' ? (
        <NotesListError
          testID="notes-list-workspace-missing"
          title="Рабочая область не найдена"
          message={describeWorkspaceError(workspace.workspaceError)}
        />
      ) : screen.kind === 'workspace-error' ? (
        <NotesListError
          testID="notes-list-workspace-error"
          title="Не удалось определить рабочую область"
          message={
            workspace.error ?? 'Нужно соединение с сервером — заметки останутся в базе.'
          }
          onRetry={workspace.refresh}
          retryTestID="notes-list-workspace-retry"
        />
      ) : screen.kind === 'empty' ? (
        <NotesListEmpty />
      ) : screen.kind === 'trash-empty' ? (
        // Пустая корзина — состояние, а не ошибка (E6-S8, AC6): нет ни повтора,
        // ни красного текста, только объяснение и `testID`.
        <Box padding="lg" gap="sm" align="center" testID={NOTES_TRASH_EMPTY_TEST_ID}>
          <Text variant="title">Корзина пуста</Text>
          <Text variant="caption" tone="muted">
            Удалённые заметки появятся здесь и будут доступны для восстановления до
            срока, который называет сервер.
          </Text>
        </Box>
      ) : screen.kind === 'restart-required' ? (
        // База новее приложения (E3H-S4, AC2): прямо про перезапуск, без кнопки —
        // повторять нечего, и `retry` контроллера открытие снова не зовёт.
        <NotesListError
          testID="notes-list-restart-required"
          title={NOTES_LIST_RESTART_TITLE}
          message={NOTES_LIST_RESTART_MESSAGE}
        />
      ) : screen.kind === 'error' ? (
        <NotesListError
          testID="notes-list-error"
          title={inTrash ? 'Не удалось прочитать корзину' : 'Не удалось прочитать заметки'}
          message={error ?? 'База не ответила.'}
          onRetry={retry}
          retryTestID="notes-list-retry"
        />
      ) : (
        <Box fill>
          <FlashList
            data={items}
            renderItem={renderItem}
            keyExtractor={keyExtractor}
            getItemType={getItemType}
            onEndReached={hasMore ? handleEndReached : null}
            onEndReachedThreshold={0.5}
            onViewableItemsChanged={handleViewableItemsChanged}
            viewabilityConfig={VIEWABILITY_CONFIG}
            ListFooterComponent={footer}
            testID={inTrash ? NOTES_TRASH_LIST_TEST_ID : 'notes-list'}
          />
        </Box>
      )}
      </Box>

      <AppTabBar
        canGoBack={router.canGoBack()}
        onBack={() => router.back()}
        onWorkspaces={openWorkspaces}
        createOptions={[
          {
            key: 'note',
            label: 'Новая заметка',
            hint: 'Текст',
            icon: 'document-text-outline',
          },
          {
            key: 'checklist',
            label: 'Чек-лист',
            hint: 'скоро',
            icon: 'checkbox-outline',
            disabled: true,
          },
        ]}
        onCreate={() => {
          void createNote();
        }}
        trashActive={inTrash}
        onTrash={inTrash ? closeTrash : openTrash}
        menu={[
          {
            key: 'sync',
            label: syncView.actionLabel,
            hint: syncView.label,
            icon: 'sync-outline',
            disabled: !syncView.canSync,
            onPress: requestSyncNow,
          },
          {
            key: 'settings',
            label: 'Настройки области',
            icon: 'settings-outline',
            disabled: activeWorkspaceId === null,
            onPress: () => {
              if (activeWorkspaceId === null) return;

              router.push({
                pathname: '/workspace/[workspaceId]',
                params: { workspaceId: activeWorkspaceId },
              });
            },
          },
        ]}
        testIDs={{
          workspaces: NOTES_WORKSPACES_OPEN_TEST_ID,
          trash: NOTES_TRASH_OPEN_TEST_ID,
        }}
      />

      {/* Лист конфликта монтируется по публичному API виджета (AD-50): решение
          о видимости принято `resolveConflictSheet`, а закрытие только скрывает
          лист — `PARKED` остаётся `PARKED` до явной резолюции (AC6). */}
      {sheetConflict === null ? null : (
        <ConflictSheet
          conflict={sheetConflict}
          onResolve={() => {
            states.resolve(sheetConflict.entityId);
          }}
          onClose={() => {
            setOpenEntityId(null);
          }}
        />
      )}
    </Screen>
  );
}
