import { FlashList, type ListRenderItem, type ViewToken } from '@shopify/flash-list';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';

import {
  NoteListRow,
  NoteListRowSkeleton,
  syncNow,
  useNoteContentPrefetch,
  useNoteSyncStatus,
  useNoteSyncStates,
  useNotesList,
  type NoteProjection,
} from '@/entities/note';
import { SessionNotice, sessionAuth, useSession } from '@/entities/session';
import { useActiveWorkspace } from '@/entities/workspace';
import { SignOutButton } from '@/features/auth';
import { Box, Button, Screen, Text } from '@/shared/ui';
import { ConflictSheet } from '@/widgets/conflict-sheet';

import {
  NOTES_LIST_RESTART_MESSAGE,
  NOTES_LIST_RESTART_TITLE,
  formatNotesSyncStatus,
  resolveConflictSheet,
  resolveNotesListScreen,
  resolveRowPress,
  toConflictSheetConflict,
} from '../model/screenState';
import { NotesListEmpty } from './NotesListEmpty';
import { NotesListError } from './NotesListError';

/**
 * Экран списка заметок (E2-S7, AC1–AC5).
 *
 * Композиция трёх срезов живёт здесь, потому что только странице разрешено
 * импортировать несколько срезов одного слоя (AD-50):
 * - `entities/session` даёт состояние сессии и доступ к токену;
 * - `entities/workspace` по нему находит личный workspace и обновляет проекцию;
 * - `entities/note` читает строки этого workspace из SQLite и состояние контента.
 *
 * Данные и строка приходят только из `@/entities/note`: страница не обращается к
 * движку хранилища и не знает про SQLite (AD-41). Список — `FlashList` 2.3.3,
 * ключ строки — `id`, догрузка — по `onEndReached`, первая страница — 50 строк.
 *
 * Состояния экрана (AC3) решает чистое ядро `model/screenState.ts`, а не JSX:
 * `loading` — не менее восьми скелетонов, `empty` — не ошибка, `error` — с
 * повтором, `DEGRADED` — баннер и данные, `REJECTED` — экран входа (его
 * показывает gate в `app/_layout.tsx`, страница в этом состоянии ничего не
 * рисует). Здесь остаётся только выбор компонента по готовому решению.
 *
 * Сеть отсюда не инициируется (AC1): её запускает движок проекции внутри
 * `useActiveWorkspace` и движок prefetch внутри `entities/note`, а список
 * читается из базы.
 */

/** Сколько скелетонов висит в хвосте, пока читается следующая страница. */
const LOAD_MORE_SKELETON_COUNT = 3;

/**
 * Элемент списка: заметка либо скелетон.
 *
 * Один тип на оба случая нужен, чтобы `FlashList` оставался смонтированным при
 * переходе «скелетоны → данные»: иначе первый кадр со списком пересоздавал бы
 * скролл-контейнер и добавлял работу на холодном старте.
 */
type NotesListItem =
  | { readonly kind: 'note'; readonly id: string; readonly note: NoteProjection }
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

      router.push('/note/' + noteId);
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
  // `enabled` — только `AUTHENTICATED`: в `DEGRADED` токен не обновлён (AC3).
  const prefetch = useNoteContentPrefetch(visibleIds, {
    workspaceId: workspace.workspaceId,
    auth: sessionAuth,
    enabled: session.state === 'AUTHENTICATED',
    revision: workspace.revision,
  });

  const { rows, status, hasMore, loadingMore, error, failureKind, total, loadMore, retry } =
    useNotesList({
      workspaceId: workspace.workspaceId,
      // Рост версии проекции перезапускает чтение: после входа строки появляются
      // уже после того, как список прочитал пустую базу (AC6, AC7).
      revision: workspace.revision,
    });

  /** Решение «какой экран показать» — чистое ядро (AC3). */
  const screen = useMemo(
    () =>
      resolveNotesListScreen({
        restoring: session.restoring,
        sessionState: session.state,
        workspaceStatus: workspace.status,
        listStatus: status,
        // Вид отказа решает, есть ли у экрана повтор (E3H-S4, AC2).
        listFailureKind: failureKind,
      }),
    [session.restoring, session.state, workspace.status, status, failureKind],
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
   */
  const renderItem: ListRenderItem<NotesListItem> = useCallback(
    ({ item }) =>
      item.kind === 'skeleton' ? (
        <NoteListRowSkeleton />
      ) : (
        <NoteListRow
          note={item.note}
          title={prefetch.titles.get(item.note.id)}
          contentState={prefetch.contentStateFor(item.note)}
          sync={states.states.get(item.note.id)}
          onPress={openNote}
        />
      ),
    [prefetch.titles, prefetch.contentStateFor, openNote, states.states],
  );

  const items = useMemo<readonly NotesListItem[]>(() => {
    if (screen.kind === 'loading' || screen.kind === 'restoring') {
      return createSkeletonItems(screen.skeletonCount, 'first');
    }

    const notes = rows.map<NotesListItem>((note) => ({
      kind: 'note',
      id: note.id,
      note,
    }));

    // Скелетоны — только в хвосте и только во время догрузки.
    return loadingMore ? [...notes, ...LOAD_MORE_SKELETONS] : notes;
  }, [rows, screen.kind, screen.skeletonCount, loadingMore]);

  const handleEndReached = useCallback(() => {
    loadMore();
  }, [loadMore]);

  const footer = useMemo(() => {
    if (error === null || screen.kind !== 'list') {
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

  return (
    <Screen testID="notes-list-screen">
      <Box padding="md" gap="sm">
        <Box className="flex-row" justify="between" align="center">
          <Text variant="title">Заметки</Text>
          <Text variant="caption" tone="muted" testID="notes-list-total">
            {total === null ? 'Локальная база' : `Всего: ${total}`}
          </Text>
        </Box>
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
        {/* Индикатор и жест синхронизации (E6-S7, AC3): текст и доступность
            кнопки решает чистая модель, а не JSX. */}
        <Box className="flex-row justify-between items-center" gap="sm">
          <Text variant="caption" tone={syncView.tone} testID="notes-sync-status">
            {syncView.label}
          </Text>
          <Button
            size="sm"
            onPress={requestSyncNow}
            isDisabled={!syncView.canSync}
            testID="notes-sync-now"
          >
            {syncView.actionLabel}
          </Button>
        </Box>
      </Box>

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
          title="Не удалось прочитать заметки"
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
            testID="notes-list"
          />
        </Box>
      )}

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
