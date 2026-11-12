import { FlashList, type ListRenderItem, type ViewToken } from '@shopify/flash-list';
import { useCallback, useMemo, useRef, useState } from 'react';

import {
  NoteListRow,
  NoteListRowSkeleton,
  useNoteContentPrefetch,
  useNotesList,
  type NoteProjection,
} from '@/entities/note';
import { SessionNotice, sessionAuth, useSession } from '@/entities/session';
import { useActiveWorkspace } from '@/entities/workspace';
import { SignOutButton } from '@/features/auth';
import { Box, Button, Screen, Text } from '@/shared/ui';

import { NotesListEmpty } from './NotesListEmpty';

/**
 * Экран списка заметок (AC1–AC7).
 *
 * Композиция трёх срезов живёт здесь, потому что только странице разрешено
 * импортировать несколько срезов одного слоя (AD-50):
 * - `entities/session` даёт состояние сессии и доступ к токену;
 * - `entities/workspace` по нему находит личный workspace и обновляет проекцию;
 * - `entities/note` читает строки этого workspace из SQLite.
 *
 * Данные и строка приходят только из `@/entities/note`: страница не обращается к
 * движку хранилища и не знает про SQLite (AD-41). Список — `FlashList` 2.3.3,
 * ключ строки — `id` (AC5), догрузка — по `onEndReached`, первая страница — 50
 * строк.
 *
 * Состояния (AC5–AC8):
 * - workspace ещё не найден (`resolving`) — не менее восьми скелетонов строк;
 * - workspace не определён (`missing`/`error`) — текст причины и, где имеет
 *   смысл, повтор обновления;
 * - `loading`/`ready`/`empty`/`error` — как в эпике 1;
 * - отказ обновления проекции при известном workspace — баннер над списком,
 *   данные при этом остаются на экране (AC7).
 *
 * Сеть отсюда не инициируется (AC10): её запускает движок проекции внутри
 * `useActiveWorkspace`, а список читается из базы.
 */

/** Сколько скелетонов показывается на первой загрузке (AC6, UX-DR5: не меньше 8). */
const FIRST_LOAD_SKELETON_COUNT = 8;

/** Сколько скелетонов висит в хвосте, пока читается следующая страница (AC5). */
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

const FIRST_LOAD_SKELETONS = createSkeletonItems(FIRST_LOAD_SKELETON_COUNT, 'first');
const LOAD_MORE_SKELETONS = createSkeletonItems(LOAD_MORE_SKELETON_COUNT, 'more');

const keyExtractor = (item: NotesListItem): string => item.id;

const getItemType = (item: NotesListItem): string => item.kind;

/**
 * Какая доля строки должна быть на экране, чтобы она считалась видимой (AC1).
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
  const workspace = useActiveWorkspace({
    sessionState: session.state,
    // Поколение сессии: после явного выхода и нового входа проекция обязана
    // выгрузиться заново, даже если состояние уже снова `AUTHENTICATED` (AC6).
    sessionEpoch: session.epoch,
    auth: sessionAuth,
  });

  /**
   * Видимые id — единственное, что страница передаёт prefetch (AC9).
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
  // `enabled` — только `AUTHENTICATED`: в `DEGRADED` токен не обновлён (AC7).
  const prefetch = useNoteContentPrefetch(visibleIds, {
    workspaceId: workspace.workspaceId,
    auth: sessionAuth,
    enabled: session.state === 'AUTHENTICATED',
    revision: workspace.revision,
  });

  const { rows, status, hasMore, loadingMore, error, total, loadMore, retry } = useNotesList({
    workspaceId: workspace.workspaceId,
    // Рост версии проекции перезапускает чтение: после входа строки появляются
    // уже после того, как список прочитал пустую базу (AC6, AC7).
    revision: workspace.revision,
  });

  /**
   * Строка с заголовком из скачанного окна (AD-47, E2-S5 AC5).
   *
   * Заголовок приходит из `useNoteContentPrefetch` и показывается сразу: запись
   * `notes.title` идёт отдельным соединением (AD-25), и перечитывание списка
   * сразу после неё ещё видит `NULL`. Без заголовка строка показывает
   * плейсхолдер (тип и дату), а не пустую строку.
   */
  const renderItem: ListRenderItem<NotesListItem> = useCallback(
    ({ item }) =>
      item.kind === 'skeleton' ? (
        <NoteListRowSkeleton />
      ) : (
        <NoteListRow note={item.note} title={prefetch.titles.get(item.note.id)} />
      ),
    [prefetch.titles],
  );

  // Пока workspace не найден, список не читается (`workspaceId: null`) —
  // показываем скелетоны, а не «заметок нет» (AC5).
  const resolving = workspace.status === 'resolving';
  const listStatus = resolving ? 'loading' : status;

  const items = useMemo<readonly NotesListItem[]>(() => {
    if (listStatus === 'loading' || resolving) {
      return FIRST_LOAD_SKELETONS;
    }

    const notes = rows.map<NotesListItem>((note) => ({
      kind: 'note',
      id: note.id,
      note,
    }));

    // Скелетоны — только в хвосте и только во время догрузки (AC5).
    return loadingMore ? [...notes, ...LOAD_MORE_SKELETONS] : notes;
  }, [rows, listStatus, loadingMore, resolving]);

  const handleEndReached = useCallback(() => {
    loadMore();
  }, [loadMore]);

  const footer = useMemo(() => {
    if (error === null || listStatus !== 'ready') {
      return null;
    }

    // Отказ догрузки: прочитанное остаётся на экране, рядом — повтор (AC8).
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
  }, [error, listStatus, retry]);

  /**
   * Баннер отказа обновления проекции (AC7).
   *
   * Показывается, когда workspace уже известен, а последний проход упал: список
   * продолжает читаться из SQLite, данные не очищаются, `count` локальный.
   */
  const refreshBanner = useMemo(() => {
    if (workspace.error === null) {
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
  }, [workspace.error, workspace.refresh]);

  return (
    <Screen testID="notes-list-screen">
      <Box padding="md" gap="sm">
        <Text variant="title">Заметки</Text>
        <Box className="flex-row" justify="between" align="center">
          <Text variant="caption" tone="muted" testID="notes-list-total">
            {total === null ? 'Локальная база' : `Всего: ${total}`}
          </Text>
          {/* Явный выход живёт в `features/auth` (AC6): на устройстве его
              нужно нажать, чтобы проверить wipe и возврат на экран входа.
              Отдельная строка под заголовком — чтобы подтверждение выхода не
              наезжало на заголовок; финальная подача шапки — E2-S7. */}
          <SignOutButton />
        </Box>
        {/* `DEGRADED` не выкидывает из приложения (AC8), но объясняет, почему
            изменения недоступны: баннер приходит из `entities/session`. */}
        <SessionNotice />
        {refreshBanner}
      </Box>

      {workspace.status === 'missing' ? (
        <Box padding="lg" gap="md" align="center" testID="notes-list-workspace-missing">
          <Text variant="subtitle" tone="danger">
            Рабочая область не найдена
          </Text>
          <Text tone="muted" align="center">
            {describeWorkspaceError(workspace.workspaceError)}
          </Text>
        </Box>
      ) : workspace.status === 'error' ? (
        <Box padding="lg" gap="md" align="center" testID="notes-list-workspace-error">
          <Text variant="subtitle" tone="danger">
            Не удалось определить рабочую область
          </Text>
          <Text tone="muted" align="center">
            {workspace.error ?? 'Нужно соединение с сервером — заметки останутся в базе.'}
          </Text>
          <Button onPress={workspace.refresh} testID="notes-list-workspace-retry">
            Повторить
          </Button>
        </Box>
      ) : listStatus === 'empty' ? (
        <NotesListEmpty />
      ) : listStatus === 'error' ? (
        <Box padding="lg" gap="md" align="center" testID="notes-list-error">
          <Text variant="subtitle" tone="danger">
            Не удалось прочитать заметки
          </Text>
          <Text tone="muted" align="center">
            {error ?? 'База не ответила.'}
          </Text>
          <Button onPress={retry} testID="notes-list-retry">
            Повторить
          </Button>
        </Box>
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
    </Screen>
  );
}
