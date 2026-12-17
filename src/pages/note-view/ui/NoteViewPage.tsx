/**
 * Экран открытой заметки (E3-S6, AC1–AC5).
 *
 * Композиция трёх срезов живёт здесь, потому что только странице разрешено
 * импортировать несколько срезов одного слоя (AD-50):
 * - `entities/session` даёт состояние сессии и доступ к токену;
 * - `entities/note` открывает заметку по id, отдаёт документ, статус соединения
 *   и защиту от вытеснения;
 * - `shared/ui` — единственная дверь к элементам интерфейса (AD-52).
 *
 * Что решает страница, а что — ядра: «какой экран показать» решает
 * `resolveNoteView` (чистая функция, AC2/AC5), «что в документе» — `entities/note`
 * (AC3/AC4). Здесь остаётся только выбор компонента по готовому решению, поэтому
 * ни одного `if` про сеть, сессию или заголовок в JSX нет.
 *
 * Экран не пишет ни в документ, ни в сокет, ни в базу (AD-27): всё, что он
 * делает, — читает снимок и зовёт `retry` по кнопке.
 */

import { useRouter } from 'expo-router';
import { Pressable, ScrollView, View } from 'react-native';
import { useEffect, useMemo, useRef } from 'react';

import {
  ChecklistEditor,
  ChecklistItemRow,
  EDITOR_WEB_HTML,
  NoteBody,
  NoteConnectionBadge,
  NoteTitle,
  NoteTypeChip,
  describeEditSessionPresentation,
  formatNoteDate,
  toNoteTypeValue,
  useChecklistEditor,
  useOpenNote,
  type NoteTypeChipProps,
} from '@/entities/note';
import { sessionAuth, useSession } from '@/entities/session';
import { resolveChecklistAuthority } from '@/entities/occurrence';
import {
  AddItemButton,
  ChecklistItemDeleteButton,
  ChecklistItemTextInput,
  MoveItemButton,
  ToggleItemButton,
  checklistCheckAction,
} from '@/features/edit-checklist';
import { COPY, NOTE_ROUTE, NOTE_SCHEDULE_ROUTE, ROUTES, folderNotesTarget } from '@/shared/config';
import {
  ActionIcon,
  Box,
  EditorBottomPadded,
  PageHeader,
  Screen,
  Text,
  useAppScrollPaddingBottom,
  usePageBack,
} from '@/shared/ui';
import { EditorHost } from '@/widgets/editor-host';

import { logNoteConnection, logNoteViewOpened } from '../model/noteViewDiagnostics';
import { resolveNoteView } from '../model/noteViewState';
import { NoteViewError } from './NoteViewError';
import { NoteViewLoading } from './NoteViewLoading';
import { NoteViewUnavailable } from './NoteViewUnavailable';

/**
 * `testID` действий чек-листа (E9-S2, AC6; E9-S3, AC5).
 *
 * Словарь живёт здесь, потому что слова страницы — это действия страницы: она
 * единственная знает, что у строки есть поле текста, кнопки перестановки,
 * переключатель отметки и кнопка удаления, а у списка — кнопка добавления.
 * Компоненты получают значения пропсами, литералов в их разметке нет. `testID`
 * списка, строки и пустого состояния ведёт словарь `entities/note`
 * (`CHECKLIST_EDITOR_TEST_IDS`) — он и печатается в разметке.
 */
const NOTE_EDIT_TEST_IDS = {
  pending: 'note-view-edit-pending',
  busy: 'note-view-edit-busy',
  raceLost: 'note-view-edit-race-lost',
  offlineDraft: 'note-view-offline-draft',
  leaseLost: 'note-view-lease-lost',
  versionConflict: 'note-view-version-conflict',
} as const;

const CHECKLIST_ACTION_TEST_IDS = {
  add: 'note-checklist-item-add',
  text: 'note-checklist-item-text',
  remove: 'note-checklist-item-remove',
  moveUp: 'note-checklist-item-move-up',
  moveDown: 'note-checklist-item-move-down',
  toggle: 'note-checklist-item-toggle',
  /**
   * Полоса причины коллизии входящего апдейта (E10-S4, AC4).
   *
   * Новый `testID` — потому что это другое состояние, чем read-only по схеме:
   * документ клиента валиден, приостановлен обмен. Объявление здесь, а не
   * литералом в разметке: слова страницы живут в одном месте.
   */
  collision: 'note-view-checklist-collision',
} as const;

export type NoteViewPageProps = {
  /** Заметка из маршрута `note/[noteId]` — открытие по id, а не по позиции (AC1). */
  readonly noteId: string;
};

/**
 * Открытая заметка: индикатор соединения, заголовок и тело (AC3, AC4, AC5).
 *
 * `ScrollView` — потому что документ длиннее экрана: без прокрутки последние
 * блоки были бы недоступны, а «read-only» не значит «нельзя прочитать».
 */
export function NoteViewPage({ noteId }: NoteViewPageProps) {
  const session = useSession();
  const router = useRouter();

  const note = useOpenNote({
    noteId,
    userId: session.userId,
    epoch: session.epoch,
    sessionState: session.state,
    auth: sessionAuth,
  });

  /**
   * Куда идёт отметка пункта (E9-S3, AC3, AC4; AD-20, AD-49).
   *
   * Авторитет считает **одна** существующая функция `resolveChecklistAuthority`
   * (E7-S4, без изменений), а режим действия — чистый перевод её ответа
   * (`checklistCheckAction`). Вид расписания приходит из подтверждённой проекции
   * заметки (порт сессии), а не из разметки и не из второго резолвера. Композиция
   * двух слоёв живёт здесь, потому что только странице разрешено импортировать
   * несколько срезов (AD-50).
   */
  const scheduleKind = note.checklist?.scheduleKind ?? null;
  const checkAction = checklistCheckAction({
    scheduleKind,
    authority:
      scheduleKind === null
        ? null
        : resolveChecklistAuthority(note.noteType, scheduleKind),
  });

  /**
   * Экран чек-листа (E9-S2, AC1–AC5; E9-S3, AC1–AC5).
   *
   * Хук — тонкая композиция порта сессии и модели: строки, пустое состояние,
   * доступность действий (в том числе перестановки и отметки) уже посчитаны чистой
   * функцией, а запись идёт портом в единственную дверь контентного слоя. Страница
   * не держит документ и не применяет Yjs-апдейты сама (AD-27, AD-50). В режиме
   * `overlay` документ не пишется вовсе: отметка принадлежит дню, а день
   * выбирается на экране расписания (E7-S7, без изменений).
   */
  const checklist = useChecklistEditor({
    document: note.checklist,
    noteType: note.noteType,
    checkMode: checkAction.mode,
    // «Сохранено, но ещё не передано» — факт из снимка сессии (E9-S5, AC1):
    // страница его не считает и хвост не читает, она только передаёт дальше.
    pendingSend: note.pendingSend,
    // E11-S5: число чужих клиентов/awareness больше не условие доступности
    // перестановки; право и режим решает сессия, а не presence.
    // Коллизия входящего апдейта (E10-S4, AC4): тот же способ — факт снимка;
    // модель выключает правку, строки остаются видимыми.
    collisionCode: note.checklistCollisionCode,
    // Явный режим 2.0.0 (E11-S2): в просмотре редакторских контролов нет.
    // E11-S7: явный офлайн-черновик тоже разрешает контролы (правки durable,
    // без публикации).
    interactive:
      (note.edit.mode === 'editing' && note.edit.grant !== null) ||
      (note.edit.mode === 'draft' && note.edit.draftOrigin === 'offline'),
  });

  const editPresentation = describeEditSessionPresentation(note.edit);

  const view = resolveNoteView({
    restoring: session.restoring,
    sessionState: session.state,
    phase: note.phase,
    hasDocument: note.hasDocument,
    hasTitle: note.title.trim() !== '',
    connection: note.connection,
    unavailableReason: note.unavailableReason,
    error: note.error,
    documentLimit: note.documentLimit,
    // Правка включена ровно по решению контентного слоя (E4-S4, AC4): признак
    // приходит в снимке сессии, а страница его не выводит и не переписывает
    // (AD-43, AD-50).
    editable: note.editable,
    readOnlyReason: note.readOnlyReason,
    // Чек-лист решается своим предикатом (E9-S2, AC1, AC5): страница только
    // передаёт решение дальше, она не читает `meta` и не выводит режим сама.
    noteType: note.noteType,
    checklistReadOnlyReason: note.checklistReadOnlyReason,
    checklistCollisionCode: note.checklistCollisionCode,
    hasBlocks: note.blocks.length > 0,
    edit: editPresentation,
  });

  /**
   * Замеры AC11: один лог на открытие и по строке на смену соединения.
   *
   * Штамп монтирования — начало отсчёта «тап → первый блок»: экран монтируется
   * сразу после навигации, поэтому разница с моментом тапа на устройстве —
   * время самой навигации. Значения печатаются, а не хранятся: числа живут в
   * `measurements.md`.
   */
  const mountedAt = useRef(Date.now());
  const openedLogged = useRef(false);
  const previousSignal = useRef<string | null>(null);

  useEffect(() => {
    if (view.kind !== 'content' || openedLogged.current) {
      return;
    }

    openedLogged.current = true;
    logNoteViewOpened({
      mountToFirstBlockMs: Date.now() - mountedAt.current,
      blocks: note.blocks.length,
      spans: note.blocks.reduce((total, block) => total + block.spans.length, 0),
      documentBytes: note.documentBytes,
    });
  }, [view.kind, note.blocks, note.documentBytes]);

  useEffect(() => {
    const signal = `${note.connection}|${note.connectionCode ?? ''}`;

    // Первый снимок логируется всегда: иначе «соединение не открылось вовсе» и
    // «открылось и сразу упало» выглядели бы в logcat одинаково — тишиной.
    if (previousSignal.current === signal) {
      return;
    }

    previousSignal.current = signal;
    logNoteConnection(note.connection, Date.now() - mountedAt.current, note.connectionCode);
  }, [note.connection, note.connectionCode]);

  // `REJECTED`/`LOGGED_OUT`: маршрут закрыт gate'ом в `app/_layout.tsx`. Пустой
  // экран заметки здесь означал бы «контента нет», а не «нужен вход» (AC2).
  // Хук до early-return: иначе нарушим rules of hooks на `sign-in`.
  const scrollBottomPad = useAppScrollPaddingBottom();

  /**
   * Родитель места для «назад» без истории (CAP-2).
   *
   * Заметка живёт в папке, поэтому fallback — список заметок этой папки:
   * `workspaceId` приходит из уже прочитанной строки `notes` (AD-24), а адрес
   * собирает реестр маршрутов, а не страница. У черновика строки ещё нет, и
   * папка неизвестна: тогда fallback — корень приложения. «Назад» без fallback
   * не остаётся ни в одном случае.
   */
  const backFallback = useMemo(
    () =>
      note.workspaceId === null
        ? ROUTES.workspaces
        : folderNotesTarget({ id: note.workspaceId }),
    [note.workspaceId],
  );

  const goBack = usePageBack({ fallback: backFallback });

  /**
   * «Назад» в 2.0.0: сначала финальный flush хвоста и освобождение права
   * (E11-S4, AC5), затем штатный back. Если сохранение не принято, локальный
   * хвост остаётся durable, а приложение не показывает ложное «сохранено».
   */
  const leavePage = (): void => {
    void note.finishEdit().finally(() => {
      goBack();
    });
  };

  /**
   * Единственный вход в расписание (CAP-4, CAP-5; `page-layouts.md`).
   *
   * Кнопка даты есть ровно там, где есть панель форматирования: панель — часть
   * редактора, а редактор существует только при разрешённой правке. Во всех
   * остальных состояниях (загрузка, ошибка, недоступность, read-only, чек-лист)
   * та же кнопка стоит в шапке. Маршрут только открывается: экран расписания и
   * правила повторений не меняются.
   */
  const openSchedule = (): void => {
    router.push({
      pathname: NOTE_SCHEDULE_ROUTE,
      params: { noteId },
    });
  };

  /**
   * Есть ли нижняя панель с действиями.
   *
   * Условие обязано совпадать с веткой разметки ниже, иначе на экране окажется
   * либо два входа в расписание, либо ни одного. Ветка разметки проверяет то же
   * самое (`note.editor === null || !note.editable`) и не переписывается: её
   * ждёт страж read-only.
   */
  const hasEditor = view.kind === 'content' && view.showEditor && note.editor !== null;

  const editLabel =
    view.editAction === null
      ? null
      : view.editAction.copyKey === 'noteView.done'
        ? COPY.noteView.done
        : view.editAction.copyKey === 'noteView.requestingEdit'
          ? COPY.noteView.requestingEdit
          : COPY.noteView.edit;
  const editReasonText =
    view.editRaceLostText ??
    view.editBusyText ??
    view.editPendingText ??
    view.editRefusalText;
  const editAccessibilityLabel =
    editLabel === null
      ? null
      : view.editAction !== null && !view.editAction.enabled && editReasonText !== null
        ? COPY.noteView.editUnavailableA11y(editReasonText)
        : editLabel;

  const onEditAction = (): void => {
    if (view.editAction === null) return;

    if (view.editAction.kind === 'done') {
      void note.finishEdit();
      return;
    }

    if (view.editAction.enabled) {
      note.requestEdit();
    }
  };

  /** «Open copy» открывает обычную заметку-копию (E11-S7, AC3). */
  const openCopy = (): void => {
    const copyNoteId = note.edit.copyNoteId;
    if (copyNoteId === null) return;
    router.push({ pathname: NOTE_ROUTE, params: { noteId: copyNoteId } });
  };

  /**
   * Тип для чипа: снимок сессии отдаёт `noteType` строкой, а чип принимает
   * значение проекции. Маппинг — существующий `toNoteTypeValue` (незнакомое
   * значение не превращается в `TEXT`, AD-38), второго списка типов нет.
   */
  const noteTypeValue = toNoteTypeValue(note.noteType);

  if (view.kind === 'sign-in') {
    return null;
  }

  return (
    <Screen testID="note-view-screen">
      {/*
        Шапка вне прокрутки (CAP-1): заголовок заметки живёт в контенте и
        прокручивается вместе с ним, поэтому шапка несёт только «назад» и
        правые действия — статус соединения (без роли кнопки) и дату, пока
        нижней панели нет. Дата в шапке и дата в панели одновременно не видны:
        ровно один вход в расписание на состояние (CAP-5, `page-layouts.md`).
      */}
      <PageHeader
        onBack={leavePage}
        actions={
          <>
            <NoteConnectionBadge
              status={note.connection}
              label={view.connectionLabel}
              testID={view.connectionTestID}
            />
            {hasEditor ? null : (
              /*
                Переход на расписание (E7-S5, AC6; CAP-5). Пока панели нет —
                загрузка, ошибка, недоступность, read-only, чек-лист, просмотр —
                кнопка живёт здесь: расписание принадлежит заметке, а вернуться из
                него нужно штатным `back`. Маршрут вложенный (`/note/<id>/schedule`),
                поэтому существующий `note/[noteId]` не меняется и глубокие
                ссылки не вводятся.
              */
              <ActionIcon
                icon="calendar-outline"
                label={COPY.noteView.openScheduleA11y}
                onPress={openSchedule}
                iconSize={24}
                testID="note-schedule-open"
              />
            )}
            {view.editAction === null || editLabel === null ? null : (
              <EditModeAction
                testID={view.editAction.testId}
                label={editLabel}
                accessibilityLabel={editAccessibilityLabel ?? editLabel}
                disabled={!view.editAction.enabled}
                onPress={onEditAction}
              />
            )}
          </>
        }
      />

      {view.kind === 'loading' ? <NoteViewLoading count={view.skeletonCount} /> : null}

      {view.kind === 'unavailable' ? (
        <NoteViewUnavailable reason={view.unavailableText ?? COPY.noteView.reasonUnknown} />
      ) : null}

      {view.kind === 'error' ? (
        <NoteViewError
          message={view.errorText ?? COPY.errors.noteContentLoad}
          onRetry={note.retry}
        />
      ) : null}

      {/*
        Чек-лист (E9-S2, AC1–AC5). Строки, пустое состояние и отказ чтения решены
        `checklistEditorState`, доступность действий — тоже она; страница только
        собирает разметку и раздаёт `testID` из словарей (AC6). Полоски предела и
        read-only — те же, что у нативного `TEXT`: второй текст и второй экран не
        заводятся (UX-DR3, AD-43).
      */}
      {view.kind === 'checklist' ? (
        <ScrollView
          className="flex-1"
          testID="note-view-content"
          contentContainerStyle={{ paddingBottom: scrollBottomPad }}
        >
          <Box padding="md" gap="md">
            {/*
              Те же полоски, что у нативного `TEXT`: один компонент, один текст,
              один `testID` (E3H-S3, AC2; E4-S4, AC1; UX-DR3). Второй полоски и
              второго текста у чек-листа нет.
            */}
            <NoteEditNotices
              pendingText={view.editPendingText}
              busyText={view.editBusyText}
              raceLostText={view.editRaceLostText}
              refusalText={view.editRefusalText}
              offlineDraftText={view.offlineDraftText}
              leaseLostText={view.leaseLostText}
              versionConflictText={view.versionConflictText}
              openCopy={view.openCopy}
              onOpenCopy={openCopy}
              saveStatus={view.editSaveStatus}
            />
            <NoteViewStripes
              documentLimitText={view.documentLimitText}
              readOnlyText={view.readOnlyText}
              /*
                Коллизия входящего апдейта (E10-S4, AC4): та же полоса, свой
                `testID` из словаря страницы и текст из решения. Строки пунктов
                остаются ниже: read-only не значит «пусто».
              */
              collision={
                view.checklistCollisionText === null
                  ? null
                  : {
                      text: view.checklistCollisionText,
                      testID: CHECKLIST_ACTION_TEST_IDS.collision,
                    }
              }
            />
            {/*
              Мета-строка «чип + дата» — над заголовком и до пунктов (CAP-4,
              `page-layouts.md`). У чек-листа она та же: тип и дата принадлежат
              заметке, а не виду её тела.
            */}
            <NoteMetaRow type={noteTypeValue} updatedAt={note.updatedAt} />
            {view.showTitle ? <NoteTitle title={note.title} /> : null}
            {view.showChecklistControls ? (
              <ChecklistEditor
                state={checklist.state}
                interactive
                footer={
                  <AddItemButton
                    testID={CHECKLIST_ACTION_TEST_IDS.add}
                    editor={checklist.state}
                    onAdd={checklist.addItem}
                  />
                }
                renderRow={(row, testID) => (
                  <ChecklistItemRow
                    key={row.id}
                    testID={testID}
                    text={
                      <ChecklistItemTextInput
                        testID={CHECKLIST_ACTION_TEST_IDS.text}
                        value={row.text}
                        editor={checklist.state}
                        onCommit={(text) => checklist.setItemText(row.id, text)}
                      />
                    }
                    /*
                      Перестановка (E9-S3, AC1, AC5): доступность пришла решением
                      модели (`canMoveUp`/`canMoveDown`), поэтому первый пункт не
                      поднимается, а последний не опускается — без `disabled`-логики
                      в разметке. Обе кнопки идут в тот же порт сессии, что и правка
                      текста: второй путь записи не появляется.
                    */
                    move={
                      <>
                        <MoveItemButton
                          testID={CHECKLIST_ACTION_TEST_IDS.moveUp}
                          direction="up"
                          enabled={row.canMoveUp}
                          onMove={() => checklist.moveUp(row.id)}
                        />
                        <MoveItemButton
                          testID={CHECKLIST_ACTION_TEST_IDS.moveDown}
                          direction="down"
                          enabled={row.canMoveDown}
                          onMove={() => checklist.moveDown(row.id)}
                        />
                      </>
                    }
                    /*
                      Отметка (E9-S3, AC3, AC4): в документном режиме пишет порт
                      сессии, в режиме overlay недоступна с причиной, потому что
                      авторитет `checked` — overlay дня, а день здесь не выбран.
                    */
                    toggle={
                      <ToggleItemButton
                        testID={CHECKLIST_ACTION_TEST_IDS.toggle}
                        checked={row.checked}
                        enabled={checklist.state.canToggle}
                        reason={checkAction.reason}
                        onToggle={() => checklist.setItemChecked(row.id, row.nextChecked)}
                      />
                    }
                    actions={
                      <ChecklistItemDeleteButton
                        testID={CHECKLIST_ACTION_TEST_IDS.remove}
                        editor={checklist.state}
                        onRemove={() => checklist.removeItem(row.id)}
                      />
                    }
                  />
                )}
              />
            ) : (
              /*
               * Просмотр 2.0.0 (E11-S2, AC1): строки и отметки читаются, но ни
               * полей, ни add/remove/move/toggle, ни меню действий не
               * монтируется. Это не «disabled-контролы»: их просто нет.
               */
              <ChecklistEditor
                state={checklist.state}
                interactive={false}
                renderRow={(row, testID) => (
                  <ChecklistItemRow
                    key={row.id}
                    testID={testID}
                    text={
                      <>
                        <Text variant="body">{row.text}</Text>
                        <Text variant="caption" tone="muted">
                          {row.checked ? COPY.checklist.done : COPY.checklist.notDone}
                        </Text>
                      </>
                    }
                  />
                )}
              />
            )}
          </Box>
        </ScrollView>
      ) : null}

      {view.kind === 'content' ? (
        note.editor === null || !view.showEditor ? (
          <ScrollView
            className="flex-1"
            testID="note-view-content"
            contentContainerStyle={{ paddingBottom: scrollBottomPad }}
          >
            <Box padding="md" gap="md">
              <NoteEditNotices
                pendingText={view.editPendingText}
                busyText={view.editBusyText}
                raceLostText={view.editRaceLostText}
                refusalText={view.editRefusalText}
                offlineDraftText={view.offlineDraftText}
                leaseLostText={view.leaseLostText}
                versionConflictText={view.versionConflictText}
                openCopy={view.openCopy}
                onOpenCopy={openCopy}
                saveStatus={view.editSaveStatus}
              />
              {/*
                Предел и read-only — полоски внутри контента (E3H-S3, AC2;
                E4-S4, AC1; UX-DR3): заголовок и тело остаются, вид не меняется,
                кнопки нет. Один компонент на оба вида — чек-лист и нативный
                `TEXT`: второго текста и второго `testID` не заводится.
              */}
              <NoteViewStripes
                documentLimitText={view.documentLimitText}
                readOnlyText={view.readOnlyText}
              />
              {/*
                Мета-строка «чип + дата» над заголовком (CAP-4): тип заметки и
                дата изменения из уже прочитанной строки `notes`, нового поля и
                второго источника нет.
              */}
              <NoteMetaRow type={noteTypeValue} updatedAt={note.updatedAt} />
              {view.showTitle ? <NoteTitle title={note.title} /> : null}
              <NoteBody blocks={note.blocks} />
              {/*
                Пустое состояние решает `resolveNoteView` (E4-S3, AC5): в правке
                надписи нет — пустой документ там показывает пустой параграф с
                курсором внутри бандла редактора (UX-DR5).
              */}
              {view.showEmptyNote ? (
                <Text variant="caption" tone="muted" testID="note-view-empty">
                  {COPY.noteView.emptyNote}
                </Text>
              ) : null}
            </Box>
          </ScrollView>
        ) : (
          /*
           * Редактор (E4-S2). Условие включения решил `entities/note`
           * (`noteType === 'TEXT'` и известная схема), а с E4-S4 — предикат
           * контентного слоя в снимке сессии: `editable === false` означает, что
           * ввода быть не должно, даже если порт моста уже создан (схема
           * перестала быть известной при живом редакторе). Прокрутка внутри
           * WebView, а не снаружи: вложенный ScrollView отобрал бы у редактора
           * жесты.
           */
          <Box fill padding="md" gap="md" testID="note-view-content">
            <NoteEditNotices
              pendingText={view.editPendingText}
              busyText={view.editBusyText}
              raceLostText={view.editRaceLostText}
              refusalText={view.editRefusalText}
              offlineDraftText={view.offlineDraftText}
              leaseLostText={view.leaseLostText}
              versionConflictText={view.versionConflictText}
              openCopy={view.openCopy}
              onOpenCopy={openCopy}
              saveStatus={view.editSaveStatus}
            />
            <NoteViewStripes
              documentLimitText={view.documentLimitText}
              readOnlyText={null}
            />
            {/*
              Полоски read-only здесь нет намеренно: в эту ветку попадает только
              документ с разрешённой правкой, а `editable === false` уводит в
              нативный read-only выше — туда же, где стоит полоска (E4-S4, AC1).
            */}
            {/*
              Заголовок в режиме правки рисует сам редактор — поле внутри бандла
              (S1/S2). Нативный `NoteTitle` над ним давал на устройстве два
              заголовка подряд (E4-S6, отклонение 8 стори S3) и ре-рендер страницы
              на каждое нажатие в заголовке. Поэтому он остался только в fallback,
              когда WebView не поднялся (UX-DR4): там без него заголовка нет вовсе.
            */}
            {/*
              Мета-строка остаётся нативной и стоит над `EditorBottomPadded`:
              чип и дата приходят из снимка сессии, а не из документа, поэтому
              внутрь WebView им нельзя (CAP-4, `page-layouts.md`).
            */}
            <NoteMetaRow type={noteTypeValue} updatedAt={note.updatedAt} />
            {/*
              Запас под плавающую нижнюю навигацию и клавиатуру (CAP-2, CAP-3).
              Панель форматирования теперь закреплена внутри страницы у нижнего
              края области редактирования, поэтому край этот должен быть выше
              pill: высоту бара страница не знает, её сообщает `shared/ui`.
            */}
            <EditorBottomPadded testID="note-view-editor-area">
              <EditorHost
                bridge={note.editor}
                html={EDITOR_WEB_HTML}
                fallback={
                  <>
                    {view.showTitle ? <NoteTitle title={note.title} /> : null}
                    <NoteBody blocks={note.blocks} />
                  </>
                }
                onOpenSchedule={openSchedule}
                testID="note-view-editor"
              />
            </EditorBottomPadded>
          </Box>
        )
      ) : null}
    </Screen>
  );
}

/**
 * Действие режима в шапке (E11-S2, UX-DR2/UX-DR11).
 *
 * Текстовая компактная кнопка с видимой подписью из `COPY`, областью нажатия
 * 44 и одной строкой. Disabled-состояние несёт `accessibilityState` и доступное
 * имя с причиной; это не второе действие и не дубль статуса в контенте.
 */
function EditModeAction({
  testID,
  label,
  accessibilityLabel,
  disabled,
  onPress,
}: {
  readonly testID: string;
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      onPress={disabled ? undefined : onPress}
      disabled={disabled}
      hitSlop={8}
      className="h-11 min-w-11 items-center justify-center"
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
    >
      <Text variant="body" tone={disabled ? 'muted' : 'accent'} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * Статусы/уведомления режима под шапкой (E11-S2, AC3; UX-DR9).
 *
 * Существующая форма полоски (surface, border-subtle, radius md, caption),
 * live-region и доступный текст. Busy и pending — статус, а не второе действие;
 * race-lost не дублирует busy; типизированный отказ не маскируется под busy.
 */
function NoteEditNotices({
  pendingText,
  busyText,
  raceLostText,
  refusalText,
  offlineDraftText,
  leaseLostText,
  versionConflictText,
  openCopy,
  onOpenCopy,
  saveStatus,
}: {
  readonly pendingText: string | null;
  readonly busyText: string | null;
  readonly raceLostText: string | null;
  readonly refusalText: string | null;
  readonly offlineDraftText: string | null;
  readonly leaseLostText: string | null;
  readonly versionConflictText: string | null;
  readonly openCopy: {
    readonly label: string;
    readonly testId: string;
  } | null;
  readonly onOpenCopy: () => void;
  readonly saveStatus: {
    readonly text: string;
    readonly testId: string;
    readonly tone: 'muted' | 'danger';
  } | null;
}) {
  const notices = [
    offlineDraftText === null
      ? null
      : {
          testID: NOTE_EDIT_TEST_IDS.offlineDraft,
          text: offlineDraftText,
          tone: 'muted' as const,
          action: null,
        },
    leaseLostText === null
      ? null
      : {
          testID: NOTE_EDIT_TEST_IDS.leaseLost,
          text: leaseLostText,
          tone: 'muted' as const,
          action: openCopy,
        },
    versionConflictText === null
      ? null
      : {
          testID: NOTE_EDIT_TEST_IDS.versionConflict,
          text: versionConflictText,
          tone: 'muted' as const,
          action: openCopy,
        },
    pendingText === null
      ? null
      : {
          testID: NOTE_EDIT_TEST_IDS.pending,
          text: pendingText,
          tone: 'muted' as const,
          action: null,
        },
    busyText === null
      ? null
      : {
          testID: NOTE_EDIT_TEST_IDS.busy,
          text: busyText,
          tone: 'muted' as const,
          action: null,
        },
    raceLostText === null
      ? null
      : {
          testID: NOTE_EDIT_TEST_IDS.raceLost,
          text: raceLostText,
          tone: 'muted' as const,
          action: null,
        },
    refusalText === null
      ? null
      : { testID: undefined, text: refusalText, tone: 'danger' as const, action: null },
    saveStatus === null
      ? null
      : { testID: saveStatus.testId, text: saveStatus.text, tone: saveStatus.tone, action: null },
  ].filter((notice): notice is NonNullable<typeof notice> => notice !== null);

  return (
    <>
      {notices.map((notice) => (
        <View
          key={`${notice.testID ?? 'refusal'}:${notice.text}`}
          accessible
          accessibilityLiveRegion="polite"
          accessibilityLabel={notice.text}
        >
          <Box
            padding="sm"
            gap="sm"
            radius="md"
            border="subtle"
            background="surface"
            testID={notice.testID}
          >
            <Text variant="caption" tone={notice.tone}>
              {notice.text}
            </Text>
            {notice.action === null ? null : (
              <Pressable
                onPress={onOpenCopy}
                hitSlop={8}
                className="h-11 min-w-11 items-center justify-center self-start"
                testID={notice.action.testId}
                accessibilityRole="button"
                accessibilityLabel={notice.action.label}
              >
                <Text variant="body" tone="accent">
                  {notice.action.label}
                </Text>
              </Pressable>
            )}
          </Box>
        </View>
      ))}
    </>
  );
}

/**
 * Полоски предела и read-only внутри открытого контента
 * (E3H-S3, AC2; E4-S4, AC1; UX-DR3; E9-S2, AC5).
 *
 * Почему компонент, а не две копии разметки. Полоски нужны трём видам — нативному
 * `TEXT`, чек-листу и редактору (там только предел) — и раньше были списаны в
 * каждом месте. Копия означала бы второй `testID`, второй текст и вторую полоску,
 * которую пользователь увидел бы дважды; поэтому разметка одна, а тексты приходят
 * из решения (`resolveNoteView`), а не из литералов. Причина эфемерная: в SQLite
 * она не пишется (AD-41).
 *
 * Объявлен после страницы намеренно: страж `src/test/editor/readOnly.test.ts`
 * проверяет, что полоска стоит **внутри** контента по порядку разметки.
 */
function NoteViewStripes({
  documentLimitText,
  readOnlyText,
  collision,
}: {
  readonly documentLimitText: string | null;
  readonly readOnlyText: string | null;
  /**
   * Полоса коллизии входящего апдейта (E10-S4, AC4): текст и `testID` вместе.
   *
   * Пара, а не два независимых пропса: полоса без текста и текст без `testID` —
   * два способа показать одно состояние дважды. Остальные виды чек-листа и
   * `TEXT`-контент её не передают.
   */
  readonly collision?: { readonly text: string; readonly testID: string } | null;
}) {
  return (
    <>
      {documentLimitText === null ? null : (
        <Box
          padding="sm"
          gap="sm"
          radius="md"
          border="subtle"
          background="surface"
          testID="note-view-document-too-large"
        >
          <Text variant="caption" tone="muted">
            {documentLimitText}
          </Text>
        </Box>
      )}
      {readOnlyText === null ? null : (
        <Box
          padding="sm"
          gap="sm"
          radius="md"
          border="subtle"
          background="surface"
          testID="note-view-editor-read-only"
        >
          <Text variant="caption" tone="muted">
            {readOnlyText}
          </Text>
        </Box>
      )}
      {collision === undefined || collision === null ? null : (
        <Box
          padding="sm"
          gap="sm"
          radius="md"
          border="subtle"
          background="surface"
          testID={collision.testID}
        >
          <Text variant="caption" tone="muted">
            {collision.text}
          </Text>
        </Box>
      )}
    </>
  );
}

/**
 * Мета-строка открытой заметки: чип типа слева, дата изменения справа (CAP-4).
 *
 * Почему компонент, а не три копии разметки. Строка нужна всем трём видам
 * контента — чек-листу, нативному read-only `TEXT` и редактору — и порядок в
 * ней («чип, потом дата», дата одной строкой с многоточием) — часть контракта
 * `page-layouts.md`. Копия означала бы второй `testID` и вторую дату, которые
 * пользователь увидел бы дважды.
 *
 * Почему дата может отсутствовать. У черновика строки `notes` ещё нет, и
 * `updatedAt` равен `null`: дата неизвестна, и пустая строка вместо неё была бы
 * дырой в вёрстке. Чип при этом остаётся — тип заметки известен всегда.
 *
 * Объявлен после страницы намеренно: страж композиции проверяет, что мета-строка
 * стоит в разметке **над** заголовком и над редактором.
 */
function NoteMetaRow({
  type,
  updatedAt,
}: {
  readonly type: NoteTypeChipProps['type'];
  readonly updatedAt: string | null;
}) {
  return (
    <Box
      className="flex-row"
      align="center"
      justify="between"
      gap="sm"
      testID="note-view-meta"
    >
      <NoteTypeChip type={type} testID="note-view-type" />
      {updatedAt === null ? null : (
        <Text
          variant="hint"
          tone="muted"
          numberOfLines={1}
          className="shrink"
          testID="note-view-date"
        >
          {formatNoteDate(updatedAt)}
        </Text>
      )}
    </Box>
  );
}
