import {
  FlashList,
  type FlashListRef,
  type ListRenderItem,
  type ViewToken,
} from '@shopify/flash-list';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { LayoutAnimation, Platform, UIManager } from 'react-native';

import {
  NoteCard,
  NoteCardSkeleton,
  NoteListRow,
  NoteListRowSkeleton,
  NOTES_PAGE_SIZE,
  buildFirstPageHydrateTargets,
  formatNoteDate,
  mergePrefetchSeedIds,
  useNoteContentPrefetch,
  useNoteSyncStatus,
  useNoteSyncStates,
  useNotesList,
  type NotesListMode,
} from '@/entities/note';
import { SessionNotice, sessionAuth, useSession } from '@/entities/session';
import { usePersonalWorkspace, useWorkspaceDirectory } from '@/entities/workspace';
import { DeleteNoteButton, RestoreNoteButton, trashItemView } from '@/features/delete-note';
import { COPY, FOLDER_SETTINGS_ROUTE, NOTE_ROUTE, ROUTES } from '@/shared/config';
import {
  ActionIcon,
  AppBottomPadded,
  Box,
  Button,
  EmptyState,
  Icon,
  PageHeader,
  Screen,
  Spinner,
  Text,
  useAppScrollPaddingBottom,
  usePageBack,
} from '@/shared/ui';
import { ConflictSheet } from '@/widgets/conflict-sheet';

import {
  folderKindFromDirectory,
  resolveNotesScopeId,
  resolveNotesWorkspaceStatus,
  resolveScreenFolderState,
  type NotesFolder,
} from '../model/folderRoute';
import {
  NOTES_LIST_RESTART_MESSAGE,
  NOTES_LIST_RESTART_TITLE,
  formatNotesSyncStatus,
  resolveConflictSheet,
  resolveNotesFolderBadge,
  resolveNotesListFlashItems,
  resolveNotesListScreen,
  resolveRowPress,
  shouldHoldNotesListForLocalHydrate,
  toConflictSheetConflict,
  type NotesListFlashItem,
} from '../model/screenState';
import { folderName, resolveNoteRowBadge } from '../model/workspaceLabel';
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
 * `usePersonalWorkspace`, движок prefetch внутри `entities/note` и оркестратор
 * сессии. Экран рисуется из SQLite (AD-24), поэтому корзина в `DEGRADED` — не
 * ошибка, а данные с баннером.
 *
 * Скоуп чтения — папка маршрута (E8-S7). С той поры как корень приложения стал
 * списком областей, список заметок монтируется только на
 * `/workspace/<id>/notes?name=…`: папка приходит пропсом `folder` и уходит
 * `workspace_id` в `useNotesList` и `useNoteContentPrefetch`, а вторым маршрутом
 * тот же экран открывает корзину. Создания заметки здесь нет — «+» живёт в нижнем
 * баре и берёт папку из того же маршрута. Смена папки ничего не сбрасывает: ни
 * курсор, ни очередь, ни строки — чистка сессии и сброс движка проекции здесь не
 * вызываются вовсе (AD-24, AD-37).
 *
 * Состояния (E6-S8, AC6) решает чистое ядро `model/screenState.ts`, а не JSX:
 * `trash-empty` — состояние, а не ошибка, а `testID`-контракт
 * (`notes-trash-open`, `notes-trash-list`, `note-restore`, `notes-trash-empty`,
 * `notes-sync-status`, `page-header-subtitle`) проверяется статическим стражем.
 *
 * Верх страницы — общая шапка (`shared/ui/page-header`, CAP-1): заголовок
 * `Notes`/`Trash`, имя папки подзаголовком, справа статус синхронизации и
 * настройки папки. Самодельной верхней строки у экрана больше нет, а правило
 * «история или fallback» для «назад» живёт в `usePageBack`, а не здесь.
 *
 * Контент списка — сетка из двух колонок карточек (`NoteCard`, CAP-3): заголовок,
 * превью, чип типа и дата. Корзина остаётся построчной (`NoteListRow`), а слой
 * данных, пагинация, префетч, видимость строк и оптимистичное удаление не
 * изменились: страница по-прежнему только передаёт карточке те же данные, что
 * раньше отдавала строке.
 */

/** Сколько скелетонов висит в хвосте, пока читается следующая страница. */
const LOAD_MORE_SKELETON_COUNT = 3;

/**
 * Сетка карточек (CAP-3; `page-layouts.md`, «Список заметок»).
 *
 * `FlashList` не умеет промежуток между колонками, поэтому раскладка собрана
 * отступами: у обёртки элемента — половина промежутка по бокам (`px-1.5`, 6), у
 * контента — остаток до 16 (`16 − 6 = 10`). На экране это ровно 16 по краям и 12
 * между колонками. Промежуток между рядами даёт нижний отступ обёртки (12),
 * верхний отступ списка — 12.
 *
 * `numColumns` — 2 в обычном списке и 1 в корзине: корзина остаётся построчной
 * (`NoteListRow`), сетка и карточный слот меню — только для папки.
 */
const NOTES_GRID_COLUMNS = 2;
const NOTES_GRID_GAP = 12;
const NOTES_GRID_TOP_PADDING = 12;
const NOTES_GRID_CONTENT_PADDING_X = 16 - NOTES_GRID_GAP / 2;

if (
  Platform.OS === 'android' &&
  UIManager.setLayoutAnimationEnabledExperimental !== undefined
) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

/**
 * `testID`-контракт разметки (AC6).
 *
 * Литералы живут в странице, потому что она — разметка: срез действия не знает,
 * как называется её кнопка, а второй словарь идентификаторов разошёлся бы с тем,
 * что проверяет `src/test/__tests__/notesListBoundary.test.ts`.
 */
const NOTES_FOLDER_SETTINGS_TEST_ID = 'notes-folder-settings';
const NOTES_SYNC_STATUS_TEST_ID = 'notes-sync-status';
const NOTES_FOLDER_UNAVAILABLE_TEST_ID = 'notes-list-folder-unavailable';
const NOTES_FOLDER_UNAVAILABLE_BACK_TEST_ID = 'notes-list-folder-unavailable-back';
const NOTES_FOLDER_UNAVAILABLE_TRASH_TEST_ID = 'notes-list-folder-unavailable-trash';
const NOTES_TRASH_LIST_TEST_ID = 'notes-trash-list';
const NOTES_TRASH_EMPTY_TEST_ID = 'notes-trash-empty';
const NOTE_RESTORE_TEST_ID = 'note-restore';
const NOTE_DELETE_TEST_ID = 'note-delete';
const NOTE_PURGE_TEST_ID = 'note-purge';

type NotesListItem = NotesListFlashItem;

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
    return COPY.notes.workspaceAmbiguous;
  }

  if (code === null) {
    // Сети нет и локальной проекции нет: определить область нечем, пока
    // соединение не вернётся (AD-24).
    return COPY.notes.workspaceOffline;
  }

  return COPY.notes.workspaceNoPersonal;
}

export type NotesListPageProps = {
  /**
   * Начальный режим. Корзина — отдельный маршрут (`app/trash.tsx`), поэтому
   * экран получает режим пропсом, а не переключает его сам: бар живёт в
   * layout и ведёт на маршрут.
   */
  readonly initialMode?: NotesListMode;
  /**
   * Папка маршрута (E8-S7). `undefined` — режим `trash`: корзина папку не читает.
   * Список заметок монтируется только внутри области, поэтому «корень — личная
   * папка» больше не маршрут: личный скоуп остался в правилах нижнего бара, а не
   * в этой странице. Папка не хранится ни в SQLite, ни в модуле как «выбор»:
   * перезапуск процесса не должен «вспоминать», где пользователь был (AD-24,
   * AD-41).
   */
  readonly folder?: NotesFolder;
};

export function NotesListPage({ initialMode = 'list', folder }: NotesListPageProps = {}) {
  const session = useSession();
  const router = useRouter();

  const workspace = usePersonalWorkspace({
    sessionState: session.state,
    // Поколение сессии: после явного выхода и нового входа проекция обязана
    // выгрузиться заново, даже если состояние уже снова `AUTHENTICATED` (AC6).
    sessionEpoch: session.epoch,
    auth: sessionAuth,
  });

  /**
   * Режим экрана (E6-S8, AC6; E8-S7, AC5).
   *
   * `list`/`trash` — два маршрута одного экрана. Режим нужен до первого чтения
   * строк: корзина папку не читает вовсе, и от этого зависит и `workspaceId`, и
   * подпись в шапке.
   */
  const [mode] = useState<NotesListMode>(initialMode);

  /**
   * Скоуп чтения — папка маршрута, а не «активная область» (E8-S7, AC1–AC5).
   *
   * Правило живёт в `model/folderRoute.ts`, потому что рендерера в стеке нет:
   * «папка маршрута → личная папка → `null`» и «корзина папку не читает» обязаны
   * проверяться на входах и выходах чистой функции. Страница не берёт «первую из
   * списка»: списка областей у неё нет вовсе.
   */
  const folderId = folder?.id ?? null;
  const scopeWorkspaceId = resolveNotesScopeId({
    folderId,
    personalWorkspaceId: workspace.workspaceId,
    mode,
  });

  /**
   * Состояние резолва workspace для экрана (E8-S7, AC1, AC4).
   *
   * Папка маршрута известна по построению — `ready`, даже когда личная папка не
   * резолвится. Корень `/` остаётся единственным местом, где `missing`/`error`
   * проекции ещё показываются. Правило живёт в `model/folderRoute.ts`: решения
   * не принимаются в разметке.
   */
  const workspaceStatus = resolveNotesWorkspaceStatus({
    folderId,
    status: workspace.status,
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

  /**
   * Локальная ревизия (E6-S8, AC6).
   *
   * Растёт после каждого действия пользователя: постановка команды не меняет
   * проекцию, и без неё строка не появилась бы или не исчезла бы до следующего
   * pull.
   */
  const [localRevision, setLocalRevision] = useState(0);

  /**
   * Справочник папок (миграция v8).
   *
   * Корзина одна на устройство: её строки приходят из разных областей, а
   * «Восстановить» возвращает заметку именно в свою папку — поэтому имя папки
   * обязано быть видно рядом с типом. Папки читаются из локальной таблицы, а не
   * из `GET /workspaces` (AD-36): экран рисуется офлайн.
   *
   * С E8-S7 справочник нужен и обычному списку: шапка папки подписывается именем
   * из него, иначе холодный старт на `/workspace/<id>/notes` показывал бы бейдж
   * без подписи, хотя имя уже лежит на диске. Корень `/` имён не показывает, но
   * чтение одно и то же — платить отдельным режимом незачем.
   */
  const directory = useWorkspaceDirectory({
    enabled: initialMode === 'trash' || folder !== undefined,
    revision: workspace.revision + localRevision + syncStatus.runs,
    // Смена пользователя поднимает epoch: карта в памяти — это чужие папки, и
    // новый личный id в ней отсутствует (AD-37).
    sessionEpoch: session.epoch,
  });

  /**
   * Состояние папки из справочника (AC1–AC5).
   *
   * Сеть за этим не ходит (AD-36): справочник `workspaces` уже на диске, а правило
   * «режим + карта → состояние» живёт в модели и проверяется без рендера. Здесь
   * только вызов: второй экземпляр правила разошёлся бы с баром.
   */
  const folderState = resolveScreenFolderState({
    mode,
    folderId: scopeWorkspaceId,
    folders: directory.folders,
    directoryRead: directory.folders.size > 0,
  });

  /**
   * Что подписать в шапке (E8-S7, AC2, AC3).
   *
   * Порядок источников: справочник папок из SQLite (v8) → параметр маршрута →
   * вид папки. Справочник — основной: он переживает холодный старт и перезапуск,
   * а `?name=` приходит из ссылки и служит подсказкой до его чтения. У корня `/`
   * параметра нет, и подпись называет вид — «Личная».
   *
   * Имя берётся через `folderName`, а не `folderLabel`: шапка называет папку,
   * в которую пользователь уже вошёл, и удаление её на другом устройстве не
   * должно оставить шапку без подписи. Ограничение `READY` живёт в бейдже строки
   * корзины (`folderLabel`), где имя обещает `Restore`.
   */
  const homeFolderKind = workspace.workspaceId === null ? null : 'PERSONAL';
  const directoryFolder =
    folder === undefined ? undefined : directory.folders.get(folder.id);
  const folderBadge = resolveNotesFolderBadge({
    directoryName: folder === undefined ? null : folderName(directoryFolder),
    routeName: folder?.name ?? null,
    directoryKind: folderKindFromDirectory(directoryFolder?.kind),
    kind: folder === undefined ? homeFolderKind : folder.kind,
  });

  const bumpLocalRevision = useCallback(() => {
    setLocalRevision((value) => value + 1);
  }, []);

  /**
   * Optimistic delete: строка сначала анимируется (fade → collapse), outbox
   * пишется параллельно. Перечитываем список только когда оба сигнала готовы —
   * иначе FlashList выкинет ячейку до конца анимации или покажет «воскресшую»
   * строку, если reload обогнал delete.
   */
  const listRef = useRef<FlashListRef<NotesListItem>>(null);
  const [exitingIds, setExitingIds] = useState<ReadonlySet<string>>(() => new Set());
  const deleteExitGate = useRef(
    new Map<string, { readonly animDone: boolean; readonly deleteDone: boolean }>(),
  );

  const beginDeleteExit = useCallback((noteId: string) => {
    deleteExitGate.current.set(noteId, { animDone: false, deleteDone: false });
    setExitingIds((previous) => {
      if (previous.has(noteId)) {
        return previous;
      }

      const next = new Set(previous);
      next.add(noteId);

      return next;
    });
  }, []);

  const cancelDeleteExit = useCallback((noteId: string) => {
    deleteExitGate.current.delete(noteId);
    setExitingIds((previous) => {
      if (!previous.has(noteId)) {
        return previous;
      }

      const next = new Set(previous);
      next.delete(noteId);

      return next;
    });
  }, []);

  const finalizeDeleteExit = useCallback(
    (noteId: string, part: 'anim' | 'delete') => {
      const current = deleteExitGate.current.get(noteId) ?? {
        animDone: false,
        deleteDone: false,
      };
      const next = {
        animDone: part === 'anim' ? true : current.animDone,
        deleteDone: part === 'delete' ? true : current.deleteDone,
      };
      deleteExitGate.current.set(noteId, next);

      if (!next.animDone || !next.deleteDone) {
        return;
      }

      deleteExitGate.current.delete(noteId);
      setExitingIds((previous) => {
        if (!previous.has(noteId)) {
          return previous;
        }

        const copy = new Set(previous);
        copy.delete(noteId);

        return copy;
      });
      // FlashList: без prepare соседние ячейки не подъедут за collapse.
      listRef.current?.prepareForLayoutAnimationRender();
      LayoutAnimation.configureNext({
        duration: 220,
        update: { type: LayoutAnimation.Types.easeInEaseOut },
        delete: {
          type: LayoutAnimation.Types.easeInEaseOut,
          property: LayoutAnimation.Properties.opacity,
        },
      });
      bumpLocalRevision();
    },
    [bumpLocalRevision],
  );

  // Возврат с экрана заметки (в том числе сразу после создания): перечитываем
  // список, иначе новая заметка появится только после синхронизации. Первый
  // фокус пропускается: начальное чтение уже делает `useNotesList`, и второй
  // запрос на монтировании только мигал бы скелетонами.
  const firstFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) {
        firstFocus.current = false;

        return;
      }

      bumpLocalRevision();
    }, [bumpLocalRevision]),
  );

  const { rows, drafts, status, hasMore, loadingMore, error, failureKind, loadMore, retry } =
    useNotesList({
      // Корзина читает `TOMBSTONED` всех папок: папка ей не нужна, и ждать её
      // резолва экран больше не обязан (E6-S8, AC6; E8-S7, AC5).
      workspaceId: scopeWorkspaceId,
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

      router.push({ pathname: NOTE_ROUTE, params: { noteId } });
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

  /**
   * Первая страница list (+ drafts) → локальный hydrate preview до paint строк.
   *
   * Только `NOTES_PAGE_SIZE` из `rows`: `loadMore` не меняет hydrateKey/gate.
   * Trash не передаёт цели: gate и сетевой seed выключены.
   */
  const hydrateTargets = useMemo(() => {
    if (mode !== 'list') {
      return [];
    }

    return buildFirstPageHydrateTargets(drafts, rows, NOTES_PAGE_SIZE);
  }, [mode, drafts, rows]);

  const prefetchSeedIds = useMemo(() => {
    if (mode !== 'list') {
      return [];
    }

    return mergePrefetchSeedIds(
      hydrateTargets.map((target) => target.noteId),
      visibleIds,
    );
  }, [mode, hydrateTargets, visibleIds]);

  // Префетч окна: заголовки появятся только из скачанного контента (AD-47).
  // `enabled` — только `AUTHENTICATED`: в `DEGRADED` токен не обновлён (AC3), а в
  // корзине префетча нет вовсе: `TOMBSTONED` не показывается в обычном списке и
  // не попадает в его окно (E6-S8, AC7). Локальный hydrate идёт и в DEGRADED.
  const prefetch = useNoteContentPrefetch(prefetchSeedIds, {
    // Корзина не привязана к папке: префетчу там нечего делать, а окно
    // строится только для списка (E6-S8, AC7; E8-S7, AC5).
    workspaceId: scopeWorkspaceId,
    auth: sessionAuth,
    enabled: session.state === 'AUTHENTICATED' && mode === 'list',
    revision: workspace.revision,
    hydrateTargets: mode === 'list' ? hydrateTargets : [],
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
        // Мёртвая папка — надстройка над `workspace-missing`, а не новый вид
        // списка (AC1, AC2).
        folderState,
      }),
    [session.restoring, session.state, workspaceStatus, status, failureKind, mode, folderState],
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
   * Действия строки — из `features/*` в меню трёх точек (E6-S8, AC6): в списке
   * «Удалить», в корзине — «Восстановить» / «Удалить навсегда». Срок purge —
   * caption рядом с бейджами, не отдельный блок под карточкой. Черновик в
   * обычном списке рисуется той же строкой: заголовка у него нет, поэтому виден
   * плейсхолдер «тип и дата» (AD-47).
   */
  const holdForLocalHydrate = shouldHoldNotesListForLocalHydrate({
    mode,
    screenKind: screen.kind,
    localHydrateReady: prefetch.localHydrateReady,
  });

  const items = useMemo(
    () =>
      resolveNotesListFlashItems({
        screenKind: screen.kind,
        skeletonCount: screen.skeletonCount,
        holdForLocalHydrate,
        mode,
        drafts,
        rows,
        loadingMore,
        loadMoreSkeletonCount: LOAD_MORE_SKELETON_COUNT,
      }),
    [
      drafts,
      mode,
      rows,
      screen.kind,
      screen.skeletonCount,
      loadingMore,
      holdForLocalHydrate,
    ],
  );

  const renderItem: ListRenderItem<NotesListItem> = useCallback(
    ({ item, index }) => {
      const bordered = index < items.length - 1;

      if (item.kind === 'skeleton') {
        // Скелетоны идут в той же сетке, что и карточки: заглушка не должна
        // менять раскладку в момент, когда данные пришли.
        return mode === 'list' ? (
          <Box className="flex-auto px-1.5 pb-3">
            <NoteCardSkeleton />
          </Box>
        ) : (
          <NoteListRowSkeleton bordered={bordered} />
        );
      }

      // В корзине строка не открывается: удалённая заметка не редактируется, а
      // единственные действия — «Восстановить» и явная очистка (AD-46). Нажатие
      // увело бы в редактор и в сокет, которого у `TOMBSTONED` быть не должно.
      const noteId = item.note.id;
      const syncState = states.states.get(noteId);

      /*
       * Обычный список — карточка сетки (CAP-3). Источники те же, что были у
       * строки: заголовок и превью из prefetch, состояние контента из prefetch,
       * снимок синхронизации из `entities/note`, нажатие из `openNote`. Меню
       * по-прежнему собирает страница, а карточка отдаёт только слот 40×40.
       */
      if (mode === 'list') {
        return (
          <Box className="flex-auto px-1.5 pb-3">
            <NoteCard
              note={item.note}
              title={prefetch.titles.get(noteId)}
              preview={prefetch.previews.get(noteId)}
              contentState={prefetch.contentStateFor(item.note)}
              sync={syncState}
              onPress={openNote}
              exiting={exitingIds.has(noteId)}
              onExitComplete={() => {
                finalizeDeleteExit(noteId, 'anim');
              }}
              menu={
                item.draft ? undefined : (
                  <DeleteNoteButton
                    noteId={noteId}
                    baseVersion={item.note.version}
                    onWillDelete={() => {
                      beginDeleteExit(noteId);
                    }}
                    onChanged={() => {
                      finalizeDeleteExit(noteId, 'delete');
                    }}
                    onFailed={() => {
                      cancelDeleteExit(noteId);
                    }}
                    testID={NOTE_DELETE_TEST_ID}
                    appearance="menu"
                  />
                )
              }
            />
          </Box>
        );
      }

      const trashView = trashItemView(item.note, formatNoteDate);
      const trashMeta =
        trashView?.purgeDaysLeft === null || trashView?.purgeDaysLeft === undefined
          ? null
          : COPY.notes.trashDaysLeft(trashView.purgeDaysLeft);

      return (
        <NoteListRow
          note={item.note}
          title={prefetch.titles.get(noteId)}
          preview={prefetch.previews.get(noteId)}
          contentState={prefetch.contentStateFor(item.note)}
          sync={undefined}
          onPress={undefined}
          hideSync
          metaCaption={trashMeta}
          workspaceBadge={resolveNoteRowBadge({
            mode,
            workspaceId: item.note.workspaceId,
            folders: directory.folders,
          })}
          bordered={bordered}
          exiting={exitingIds.has(noteId)}
          onExitComplete={() => {
            finalizeDeleteExit(noteId, 'anim');
          }}
          menu={
            trashView === null ? undefined : (
              <RestoreNoteButton
                view={trashView}
                onChanged={bumpLocalRevision}
                restoreTestID={NOTE_RESTORE_TEST_ID}
                purgeTestID={NOTE_PURGE_TEST_ID}
                appearance="menu"
              />
            )
          }
        />
      );
    },
    [
      mode,
      items.length,
      prefetch.titles,
      prefetch.previews,
      prefetch.contentStateFor,
      openNote,
      states.states,
      bumpLocalRevision,
      exitingIds,
      beginDeleteExit,
      cancelDeleteExit,
      finalizeDeleteExit,
      directory.folders,
    ],
  );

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
          {COPY.common.retry}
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

    // Корзина читается только из SQLite и в области не нуждается: отказ прохода
    // проекции к её данным не относится, а баннер с повтором здесь был бы
    // подсказкой про чужую загрузку (E6-S8, AC6; AD-36).
    if (mode === 'trash') {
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
          {COPY.notes.refreshFailed(workspace.error)}
        </Text>
        <Button size="sm" onPress={workspace.refresh} testID="notes-list-refresh-retry">
          {COPY.common.refreshAgain}
        </Button>
      </Box>
    );
  }, [workspace.error, workspace.refresh, screen.kind, mode]);

  // `REJECTED`/`LOGGED_OUT`: экран входа показывает gate (AC3, AC4). Пустой
  // список с ошибкой здесь означал бы «заметок нет» вместо «нужен вход».
  // Overlay tab bar: список уходит под pill, clearance — измеренная высота бара.
  // Хук до early-return: иначе нарушим rules of hooks на `sign-in`.
  const scrollBottomPad = useAppScrollPaddingBottom();

  /**
   * Режим экрана — до разметки: от него зависит и сетка, и нижний отступ.
   *
   * Корзина остаётся построчной (CAP-3, «Корзина остаётся построчной»): у неё
   * одна колонка, свой `NoteListRow` и своя мета-строка со сроком удаления.
   */
  const inTrash = mode === 'trash';

  /**
   * Отступы контента списка (`page-layouts.md`).
   *
   * Обычный список — сетка: верхний 12, по бокам «16 минус половина промежутка»
   * (10), снизу прежний `useAppScrollPaddingBottom`. Корзина остаётся
   * edge-to-edge: боковой inset даёт `ListRow` внутри строки.
   */
  const listContentStyle = useMemo(
    () =>
      inTrash
        ? { paddingBottom: scrollBottomPad }
        : {
            paddingTop: NOTES_GRID_TOP_PADDING,
            paddingHorizontal: NOTES_GRID_CONTENT_PADDING_X,
            paddingBottom: scrollBottomPad,
          },
    [inTrash, scrollBottomPad],
  );

  /**
   * «Назад» списка (CAP-2): история, а без неё — корень приложения.
   *
   * Родитель места — список областей: заметки живут только внутри папки, и
   * второго адреса у корня нет (`ROUTES.workspaces` — тот же `/`). Хук до
   * early-return по той же причине, что и `useAppScrollPaddingBottom`.
   */
  const goBack = usePageBack({ fallback: ROUTES.workspaces });

  if (screen.kind === 'sign-in') {
    return null;
  }

  const folderSettingsId = folder?.id ?? null;

  /**
   * Подзаголовок шапки — имя папки (header-contract.md).
   *
   * Бейдж папки стал подзаголовком, а не отдельной меткой: в корзине его нет
   * вовсе (корзина общая для всех папок), и подписи для скринридера тоже — она
   * есть ровно там, где нарисовано имя.
   */
  const folderHeader = inTrash || !folderBadge.visible ? undefined : folderBadge;
  const headerSubtitle = folderHeader?.label;
  const headerSubtitleAccessibilityLabel = folderHeader?.accessibilityLabel;

  /**
   * Правая зона шапки (header-contract.md): статус синхронизации и настройки
   * папки — только у списка. В корзине их нет: корзина общая для всех папок, и
   * ни статус папки, ни её настройки к ней не относятся.
   */
  const headerActions = inTrash ? undefined : (
    <>
      <Box
        className="flex-row items-center"
        testID={NOTES_SYNC_STATUS_TEST_ID}
        accessibilityLabel={syncView.label}
      >
        {syncStatus.running ? (
          <Spinner size="sm" testID="notes-sync-spinner" />
        ) : (
          <Icon
            name={
              syncView.tone === 'danger'
                ? 'alert-circle'
                : syncStatus.runs > 0
                  ? 'checkmark-circle'
                  : 'cloud-offline-outline'
            }
            size={22}
            tone={
              syncView.tone === 'danger'
                ? 'danger'
                : syncStatus.runs > 0
                  ? 'success'
                  : 'muted'
            }
          />
        )}
      </Box>

      {/* Настройки папки — существующий маршрут для `folder.id`, не новая
          функция: шестерёнка только открывает `/workspace/<id>`. */}
      {folderSettingsId === null ? null : (
        <ActionIcon
          icon="settings-outline"
          label={COPY.notes.workspaceSettings}
          onPress={() => {
            router.push({
              pathname: FOLDER_SETTINGS_ROUTE,
              params: { workspaceId: folderSettingsId },
            });
          }}
          iconSize={24}
          testID={NOTES_FOLDER_SETTINGS_TEST_ID}
        />
      )}
    </>
  );

  return (
    <Screen testID="notes-list-screen">
      {/*
        Шапка вне прокрутки (CAP-1): она остаётся на месте в любом состоянии
        страницы — загрузка, пусто, ошибка, недоступная папка, корзина. Папка
        стала подзаголовком (`page-header-subtitle`), а не отдельным бейджем.
      */}
      <PageHeader
        title={inTrash ? COPY.notes.trashTitle : COPY.notes.title}
        subtitle={headerSubtitle}
        subtitleAccessibilityLabel={headerSubtitleAccessibilityLabel}
        onBack={goBack}
        actions={headerActions}
      />

      {/*
        Баннеры — под шапкой и не прячут её (CAP-6). `DEGRADED` не выкидывает из
        приложения (AC3), но объясняет, почему изменения недоступны: баннер
        приходит из `entities/session`.
      */}
      {screen.showDegradedBanner || refreshBanner !== null ? (
        <Box padding="md" gap="sm">
          {screen.showDegradedBanner ? <SessionNotice /> : null}
          {refreshBanner}
        </Box>
      ) : null}

      {screen.kind === 'list' || screen.kind === 'trash-list' ? (
        <Box fill>
          <FlashList
            ref={listRef}
            data={items}
            renderItem={renderItem}
            keyExtractor={keyExtractor}
            getItemType={getItemType}
            /*
              Сетка карточек (CAP-3): две колонки в обычном списке, одна в
              корзине. `masonry` не включается — все карточки ряда одной высоты,
              её выравнивает сама сетка по самой высокой карточке.
            */
            numColumns={inTrash ? 1 : NOTES_GRID_COLUMNS}
            masonry={false}
            onEndReached={hasMore ? handleEndReached : null}
            onEndReachedThreshold={0.5}
            onViewableItemsChanged={handleViewableItemsChanged}
            viewabilityConfig={VIEWABILITY_CONFIG}
            contentContainerStyle={listContentStyle}
            ListFooterComponent={footer}
            extraData={{
              previews: prefetch.previews,
              exitingIds,
              workspaceFolders: directory.folders,
            }}
            testID={inTrash ? NOTES_TRASH_LIST_TEST_ID : 'notes-list'}
          />
        </Box>
      ) : (
        <AppBottomPadded>
          {screen.kind === 'workspace-missing' ? (
            screen.folderGone ? (
              // Папка недоступна (AC1, AC2): причина вместо пустого списка и два
              // явных действия. `replace`, а не `push`: иначе системный «назад»
              // возвращает на этот же экран, из которого пользователь только что
              // ушёл. Действия приходят пропсом действия, а не слотом повтора:
              // повтора здесь нет (`canRetry: false`), и кнопка «Повторить» в
              // этой роли обещала бы не то.
              <NotesListError
                testID={NOTES_FOLDER_UNAVAILABLE_TEST_ID}
                title={COPY.notes.folderUnavailableTitle}
                message={COPY.notes.folderUnavailableMessage}
                actions={[
                  {
                    label: COPY.notes.folderUnavailableBack,
                    testID: NOTES_FOLDER_UNAVAILABLE_BACK_TEST_ID,
                    onPress: () => {
                      router.replace(ROUTES.workspaces);
                    },
                  },
                  {
                    label: COPY.notes.folderUnavailableTrash,
                    testID: NOTES_FOLDER_UNAVAILABLE_TRASH_TEST_ID,
                    onPress: () => {
                      router.replace(ROUTES.trash);
                    },
                  },
                ]}
              />
            ) : (
              <NotesListError
                testID="notes-list-workspace-missing"
                title={COPY.notes.workspaceMissingTitle}
                message={describeWorkspaceError(workspace.workspaceError)}
              />
            )
          ) : screen.kind === 'workspace-error' ? (
            <NotesListError
              testID="notes-list-workspace-error"
              title={COPY.notes.workspaceErrorTitle}
              message={workspace.error ?? COPY.notes.workspaceOfflineMessage}
              onRetry={workspace.refresh}
              retryTestID="notes-list-workspace-retry"
            />
          ) : screen.kind === 'empty' ? (
            <NotesListEmpty />
          ) : screen.kind === 'trash-empty' ? (
            // Пустая корзина — состояние, а не ошибка (E6-S8, AC6): нет ни повтора,
            // ни красного текста, только объяснение и `testID`.
            <EmptyState
              title={COPY.notes.trashEmptyTitle}
              description={COPY.notes.trashEmptyText}
              descriptionVariant="caption"
              testID={NOTES_TRASH_EMPTY_TEST_ID}
            />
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
              title={inTrash ? COPY.notes.readErrorTrash : COPY.notes.readErrorNotes}
              message={error ?? COPY.notes.readErrorDefault}
              onRetry={retry}
              retryTestID="notes-list-retry"
            />
          ) : null}
        </AppBottomPadded>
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
