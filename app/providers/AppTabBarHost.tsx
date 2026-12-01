import { usePathname, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { syncNow, useNoteSyncStatus } from '@/entities/note';
import { sessionAuth, useSession } from '@/entities/session';
import { usePersonalWorkspace, useWorkspaceDirectory } from '@/entities/workspace';
import { createAppCreateNoteController } from '@/features/create-note';
import { SignOutButton } from '@/features/auth';
import {
  isNotesFolderPath,
  resolveBarFolderId,
  resolveCreateFolderAvailability,
} from '@/pages/notes-list';
import {
  COPY,
  FOLDER_SETTINGS_ROUTE,
  NOTE_ROUTE,
  ROUTES,
  routePathname,
} from '@/shared/config';
import { Box, Text, useReportAppBottomInset } from '@/shared/ui';
import {
  AppTabBar,
  resolveCreateOptions,
  showsCreateButton,
  type CreateOptionKey,
} from '@/widgets/app-tab-bar';

/**
 * Глобальный нижний бар (AD-50: `app` — слой композиции).
 *
 * Почему в layout, а не на странице. Бар фиксирован на всех экранах: список,
 * открытая заметка, расписание, области, настройки. Держать его в каждой
 * странице значило бы пять копий и пять разных наборов действий; здесь он
 * смонтирован один раз, а действия — навигация и создание — общие.
 *
 * Почему `app`, а не виджет. Виджет отвечает за раскладку и меню, а решения
 * «куда ведёт корзина», «в каком workspace создавать» и «что показать при
 * отказе» требуют сущностей и сессии. Слой `app` имеет право их знать.
 *
 * Почему absolute overlay. Контент экрана на всю высоту устройства и
 * прокручивается под бар; если бы бар был прозрачным, список было бы видно
 * за ним. Высоту репортим в `AppBottomInset`, чтобы списки дали
 * `paddingBottom` и нижняя строка не пряталась под pill.
 */

/** `testID` бара: контракт экранов списка и областей (E6-S8, E8-S6). */
export const NOTES_TRASH_OPEN_TEST_ID = 'notes-trash-open';
export const NOTES_WORKSPACES_OPEN_TEST_ID = 'notes-workspaces-open';
/**
 * `testID` пункта «календарь» (CAP-1).
 *
 * Объявлен рядом с остальными: статический страж и проверка на устройстве ищут
 * пункт бара по идентификатору, а не по подписи из `COPY`.
 */
export const NOTES_CALENDAR_OPEN_TEST_ID = 'notes-calendar-open';

export function AppTabBarHost() {
  const session = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const reportBottomInset = useReportAppBottomInset();

  const workspace = usePersonalWorkspace({
    sessionState: session.state,
    sessionEpoch: session.epoch,
    auth: sessionAuth,
  });

  /**
   * Папки текущего экрана — из пути (E8-S7, AC4, AC5).
   *
   * Бар не хранит состояние, и идентификатор берётся одним способом — из
   * `usePathname`: параметры ссылки подделываются, а второй источник разошёлся бы
   * с маршрутом.
   *
   * Папок две, и это разные вопросы:
   * - `barFolderId` — чьи настройки открывает меню: `/workspace/<id>…` — эта
   *   папка, `/` — личная, остальное — ничего;
   * - `createFolderId` — где создаётся заметка: `/workspace/<id>/notes` — эта
   *   папка, настройки области её не дают (там возможен `DELETING`/`TOMBSTONED`),
   *   а на любом другом экране создание идёт в личную папку, а не в мёртвую
   *   кнопку.
   */
  const barFolderId = resolveBarFolderId({
    pathname,
    personalWorkspaceId: workspace.workspaceId,
  });

  /**
   * Можно ли создать заметку и в какую папку (AC1, AC5).
   *
   * Правило «маршрут + личная папка + карта справочника → решение» живёт в модели
   * (`resolveCreateFolderAvailability`) и проверяется без рендера; бар только
   * зовёт его. Справочник читается только на экране заметок папки: на остальных
   * экранах создание идёт в личную папку, и второй запрос на каждый рост версии
   * проекции был бы платой за знание, которого бар не использует (AD-24, AD-36).
   *
   * Версия — та же формула, что у страницы: после локального действия и прогона
   * синхронизации страница перечитывает справочник, а бар обязан перечитать его
   * тем же поводом, иначе «+» остаётся живым на экране, который уже говорит
   * «папка недоступна».
   */
  const syncStatus = useNoteSyncStatus();
  const directory = useWorkspaceDirectory({
    enabled: isNotesFolderPath(pathname),
    revision: workspace.revision + syncStatus.runs,
    // Смена пользователя: карта в памяти — чужие папки, новый личный id в ней
    // отсутствует (AD-37).
    sessionEpoch: session.epoch,
  });

  const createFolder = resolveCreateFolderAvailability({
    pathname,
    personalWorkspaceId: workspace.workspaceId,
    folders: directory.folders,
  });
  const { canCreate: canCreateNote, folderId: createFolderId } = createFolder;

  /**
   * Пункты меню создания (AC1, AC5).
   *
   * Решение живёт в модели виджета (`resolveCreateOptions`) и проверяется без
   * рендера: бар только передаёт данные. Пустой список и означает «кнопки нет» —
   * отдельного признака видимости нет, поэтому «кнопка есть, а пунктов нет»
   * невозможно.
   */
  const createOptions = resolveCreateOptions({
    folderId: createFolder.folderId,
    canCreate: createFolder.canCreate,
  });

  const [createError, setCreateError] = useState<string | null>(null);

  const createNote = useCallback(async () => {
    if (!canCreateNote || createFolderId === null) return;

    setCreateError(null);

    const controller = createAppCreateNoteController({ workspaceId: createFolderId });

    try {
      const created = await controller.run();

      if (created === null) {
        setCreateError(controller.getState().error ?? COPY.notes.createFailed);
      } else {
        // Сразу в редактор: заметка создана для того, чтобы в ней писать, а не
        // чтобы найти её в списке. Список обновится при возврате (фокус).
        router.push({ pathname: NOTE_ROUTE, params: { noteId: created } });
      }
    } finally {
      controller.dispose();
    }
  }, [canCreateNote, createFolderId, router]);

  const visible = !(session.restoring || session.needsSignIn);

  useEffect(() => {
    if (!visible) {
      reportBottomInset(0);
    }
  }, [visible, reportBottomInset]);

  if (!visible) return null;

  /**
   * Что делает каждый пункт меню создания (AC1, AC5).
   *
   * `Record` по объединению ключей, а не `switch` со `string`: третий пункт,
   * добавленный в модель, не скомпилируется без обработчика здесь — молча
   * ничего не делающий пункт не появится.
   */
  const createCommands: Readonly<Record<CreateOptionKey, () => void>> = {
    note: () => {
      void createNote();
    },
    // Второй вид заметки объявлен в меню недоступным (AD-38): обработчика нет,
    // и это сказано здесь, а не пропущено молча.
    checklist: () => {},
  };

  const inTrash = routePathname(pathname) === ROUTES.trash;
  const inCalendar = routePathname(pathname) === ROUTES.calendar;

  return (
    <View
      pointerEvents="box-none"
      className="absolute inset-x-0 bottom-0"
      style={{ paddingBottom: insets.bottom }}
      onLayout={(event) => {
        reportBottomInset(event.nativeEvent.layout.height);
      }}
    >
      {createError === null ? null : (
        <Box className="mx-4 pb-1">
          <Text variant="hint" tone="danger" testID="app-tab-bar-create-error">
            {createError}
          </Text>
        </Box>
      )}

      <AppTabBar
        // Как и «корзина»: пункт своего экрана не открывает его второй раз, а
        // возвращает к заметкам. Иначе повторные нажатия строили бы стек из
        // одинаковых экранов календаря.
        onCalendar={() => router.push(inCalendar ? ROUTES.notes : ROUTES.calendar)}
        calendarActive={inCalendar}
        onWorkspaces={() => router.push(ROUTES.workspaces)}
        createOptions={createOptions}
        // Ключ приходит из модели, и обработчик объявлен на каждый ключ: бар
        // отдаёт выбор пользователя, хост не разбирает строки.
        onCreate={(key) => {
          createCommands[key]();
        }}
        showCreate={showsCreateButton(createOptions)}
        trashActive={inTrash}
        onTrash={() => router.push(inTrash ? ROUTES.notes : ROUTES.trash)}
        menu={[
          {
            key: 'sync',
            label: COPY.notes.sync,
            icon: 'sync-outline',
            onPress: () => {
              void syncNow();
            },
          },
          {
            key: 'settings',
            label: COPY.notes.workspaceSettings,
            icon: 'settings-outline',
            disabled: barFolderId === null,
            onPress: () => {
              if (barFolderId === null) return;

              router.push({
                pathname: FOLDER_SETTINGS_ROUTE,
                params: { workspaceId: barFolderId },
              });
            },
          },
        ]}
        testIDs={{
          calendar: NOTES_CALENDAR_OPEN_TEST_ID,
          workspaces: NOTES_WORKSPACES_OPEN_TEST_ID,
          trash: NOTES_TRASH_OPEN_TEST_ID,
        }}
        menuFooter={<SignOutButton />}
      />
    </View>
  );
}
