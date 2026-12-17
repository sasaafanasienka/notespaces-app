/**
 * Публичный API среза `entities/note` (AD-50).
 *
 * Ровно то, что нужно экрану списка: хук чтения строк, строка, её скелетон, тип
 * проекции и — с E2-S4 — состояние контента строки (`contentState`). Ничего «на
 * будущее»: ни селекторов, ни стора, ни доступа к базе; страница не знает, откуда
 * приходят данные (AD-41).
 *
 * Это единственный срез, который обращается к `shared/lib/storage`
 * (`openAppDatabase`, `listByWorkspace`, `count`) и к контентному движку
 * `shared/lib/content` (`useNoteContent`): правило «pages не импортируют
 * shared/lib» проверяет Steiger (AD-50), поэтому дверь к контенту для страницы —
 * именно `entities/note`, а не сам движок. С E2-S3 у среза нет workspace по
 * умолчанию: обязательный `workspaceId` приходит от `entities/workspace`, поэтому
 * список показывает то, что нашлось у пользователя, а не синтетический сид.
 */
export { useNotesList } from './model/useNotesList';
export { useNoteContent } from './model/useNoteContent';
export { useNoteContentPrefetch } from './model/useNoteContentPrefetch';
export type {
  NoteContentPrefetchResult,
  UseNoteContentPrefetchOptions,
} from './model/useNoteContentPrefetch';
export type {
  ContentPrefetchEngine,
  ContentPrefetchSnapshot,
} from './model/contentPrefetch';
export {
  buildFirstPageHydrateTargets,
  clearLocalHydrateSession,
  hydrateLocalNotePreviews,
  joinHydrateTargetsKey,
  mergeLocalHydratePreviews,
  mergePrefetchSeedIds,
  resolveLocalHydrateReady,
} from './model/contentLocalHydrate';
export type {
  ContentLocalHydrateTarget,
  HydrateTargetSource,
} from './model/contentLocalHydrate';
export {
  EMPTY_NOTE_CONTENT_VIEW,
  type NoteContentController,
  type NoteContentControllerDeps,
  type NoteContentView,
} from './model/noteContentState';
export type { NoteContentAuth, NoteContentResult, UseNoteContentOptions } from './model/useNoteContent';
export type {
  NoteContentState,
  NoteContentUnavailableReason,
} from '@/shared/lib/content';
export type { NotesListResult, UseNotesListOptions } from './model/types';
export type { NotesListFailureKind, NotesListMode, NotesListStatus } from './model/types';
export { NOTES_PAGE_SIZE } from './model/types';
export {
  HIDDEN_NOTE_ROW_BADGE,
  NOTE_ROW_CONTENT_NOTICES,
  NOTE_ROW_SYNC_NOTICES,
  formatNoteCard,
  formatNoteContentNotice,
  formatNoteDate,
  formatNoteRow,
  formatNoteSyncNotice,
  resolveNoteRowContentState,
  resolveNoteTypeChipTone,
} from './model/noteRowFormat';
export type {
  FormatNoteCardInput,
  NoteCardView,
  NoteRowContentNotice,
  NoteRowContentState,
  NoteRowSyncNotice,
  NoteRowView,
  NoteRowWorkspaceBadge,
  NoteTypeChipTone,
  ResolveNoteRowContentStateInput,
} from './model/noteRowFormat';
/*
 * Состояние синхронизации заметки (E6-S6). Публичный API отдаёт снимок и одно
 * действие: ни `outbox`-строк, ни `payload_json`, ни `attempts` наружу нет
 * (AD-41, AD-50). Типы движка переиздаются под именами среза, чтобы страница не
 * импортировала `shared/lib`.
 */
export {
  createAppNoteSyncController,
  createNoteSyncController,
  EMPTY_NOTE_SYNC_SNAPSHOT,
  useNoteSyncStates,
} from './model/useNoteSyncState';
export type {
  NoteSyncConflictState,
  NoteSyncController,
  NoteSyncControllerDeps,
  NoteSyncSnapshot,
  NoteSyncState,
  NoteSyncStatesResult,
  UseNoteSyncStatesOptions,
} from './model/useNoteSyncState';
export type { ConflictResolutionBlockedReason } from '@/shared/lib/sync';
/*
 * Оркестратор сессии синхронизации (E6-S7). Публичный API среза отдаёт экрану
 * ровно две вещи: снимок последнего прогона (без текста и payload, AD-39) и
 * жест «синхронизировать сейчас». Типы движка переиздаются под именами среза,
 * чтобы страница не импортировала `shared/lib` (AD-50).
 */
export {
  createNotesSyncController,
  recordDurableStateVector,
  resetNotesSyncForTests,
  syncNow,
  useNoteSyncStatus,
  useNotesSync,
} from './model/useNotesSync';
export type {
  NotesSyncAuth,
  NotesSyncController,
  NotesSyncHandle,
  NotesSyncOptions,
  NotesSyncSnapshot,
  RecordedDurableStateVector,
} from './model/useNotesSync';
export type {
  SyncSkipReason,
  SyncTriggerOutcome,
  SyncTriggerReason,
} from '@/shared/lib/sync';
export { NoteListRow } from './ui/NoteListRow';
export type { NoteListRowProps } from './ui/NoteListRow';
export { NoteListRowSkeleton } from './ui/NoteListRowSkeleton';
/*
 * Карточка сетки списка (CAP-3). Публичный API отдаёт три модуля: саму карточку,
 * её скелетон и чип типа. Страница собирает меню и данные, карточка рисует
 * готовый вид — решение «что в первой строке» живёт в `formatNoteCard`, а не в
 * разметке (AD-52).
 */
export { NoteCard } from './ui/NoteCard';
export type { NoteCardProps } from './ui/NoteCard';
export { NoteCardSkeleton } from './ui/NoteCardSkeleton';
export type { NoteCardSkeletonProps } from './ui/NoteCardSkeleton';
export { NoteTypeChip } from './ui/NoteTypeChip';
export type { NoteTypeChipProps } from './ui/NoteTypeChip';
export type { NoteProjection } from './model/types';

/*
 * Открытая заметка (E3-S6). Публичный API среза — ровно то, что нужно странице
 * `note-view`: документ читается через хук, тело разбирается чистым ядром, а
 * компоненты показывают готовые данные. Ни `Y.Doc`, ни сокет, ни движок
 * соединений наружу не отдаются (AD-27, AD-41, AD-50).
 */
export { useOpenNote } from './model/useOpenNote';
export type { OpenNoteAuth, OpenNoteResult, UseOpenNoteOptions } from './model/useOpenNote';
export { useNoteEditContext } from './model/useNoteEditContext';
/*
 * Мост WebView (E4-S2). Публичный API отдаёт странице ровно две вещи: строку
 * ассета редактора и порт моста. Ни конверта, ни base64, ни `Y.Doc` наружу нет:
 * виджет получает готовые сообщения пропсами (AD-27, AD-50).
 */
export { createEditorBridge, EDITOR_WEB_HTML } from './model/editorBridge';
export type { EditorBridgePort } from './model/editorBridge';
export type {
  NoteMirrorRefusalCode,
  NoteMirrorUpdateResult,
  NoteSessionEditorDocument,
} from './model/noteSession';
/*
 * Причина read-only (E4-S4). Тип предиката контентного слоя переиздаётся, потому
 * что странице нельзя импортировать `shared/lib` (Steiger `local/pages-no-shared-lib`),
 * а полоска read-only решается по этой причине.
 */
export type { NoteEditabilityReason } from '@/shared/lib/content';
export {
  EDIT_MODES,
  EDIT_REASONS,
  INITIAL_EDIT_SESSION_STATE,
  SAVE_STATUSES,
  SAVE_STATUS_TEST_IDS,
  applyLeaseFree,
  applyLeaseGrant,
  applyLeaseObservation,
  applySaveStatus,
  applySavedRevision,
  busyReason,
  canEdit,
  canInput,
  canPublish,
  createEditSessionState,
  describeEditSessionPresentation,
  describeSaveStatus,
  editAction,
  enterOfflineDraft,
  finishEditing,
  leaseLost,
  markTechnicalReadOnly,
  needsCopy,
  refuseEdit,
  requestEdit,
  setOwnUserId,
  setTechnicalReadOnly,
} from './model/editSessionState';
export type {
  BusyReason,
  EditAction,
  EditActionCopyKey,
  EditActionTestId,
  EditGrant,
  EditLeaseHolder,
  EditMode,
  EditReason,
  EditSessionPresentation,
  EditSessionState,
  LeaseGrantInput,
  LeaseObservationInput,
  LeaseObservationView,
  SaveStatus,
  SaveStatusPresentation,
} from './model/editSessionState';
export {
  createEditLeaseController,
  DEFAULT_EDIT_LEASE_TIMERS,
} from './model/editLeaseController';
export type {
  EditLeaseController,
  EditLeaseControllerOptions,
  EditLeaseGrantOutcome,
  EditLeaseObserveOutcome,
  EditLeaseTimers,
} from './model/editLeaseController';
export { createNoteSession, INITIAL_NOTE_SESSION_VIEW } from './model/noteSession';
export type {
  NoteChecklistMutationResult,
  NoteChecklistRefusalCode,
  NoteSessionActivation,
  NoteSessionAvailability,
  NoteSessionChecklistCommit,
  NoteSessionChecklistDocument,
  NoteSessionController,
  NoteSessionDeps,
  NoteSessionDocumentLimit,
  NoteSessionNote,
  NoteSessionPhase,
  NoteSessionRealtimePort,
  NoteSessionState,
  NoteSessionUnavailableReason,
  NoteSessionView,
} from './model/noteSession';
/*
 * Экран чек-листа (E9-S2). Публичный API отдаёт ровно то, что нужно странице:
 * готовое решение (`checklistEditorState`), хук-композицию порта и модели,
 * разметку списка и строки, словари `testID`/текстов. Ни `Y.Doc`, ни движка, ни
 * второго пути записи наружу нет (AD-27, AD-41, AD-50).
 */
export { createChecklistEditor, useChecklistEditor } from './model/useChecklistEditor';
export type {
  ChecklistEditorResult,
  UseChecklistEditorOptions,
} from './model/useChecklistEditor';
export {
  CHECKLIST_CHECK_MODES,
  CHECKLIST_EDITOR_KINDS,
  resolveChecklistEditorState,
} from './model/checklistEditorState';
export type {
  ChecklistCheckMode,
  ChecklistCheckReadMode,
  ChecklistEditorCounts,
  ChecklistEditorItem,
  ChecklistEditorKind,
  ChecklistEditorRead,
  ChecklistEditorRow,
  ChecklistEditorState,
  ChecklistEditorStateInput,
} from './model/checklistEditorState';
/*
 * Вид подтверждённого расписания (E9-S3, AC3, AC4): данные, а не режим. Режим
 * авторитета `checked` выводит чистая функция среза действий
 * (`checklistCheckAction`), и второго резолвера не появляется (AD-20, AD-49).
 */
export { readChecklistScheduleKind } from './model/checklistScheduleKind';
export type {
  NoteChecklistScheduleKind,
  NoteChecklistScheduleRead,
} from './model/checklistScheduleKind';
export {
  CHECKLIST_EDITOR_TEXTS,
  CHECKLIST_EDITOR_TEST_IDS,
  ChecklistEditor,
} from './ui/ChecklistEditor';
export type { ChecklistEditorProps } from './ui/ChecklistEditor';
export { ChecklistItemRow } from './ui/ChecklistItemRow';
export type { ChecklistItemRowProps } from './ui/ChecklistItemRow';
export {
  EMPTY_NOTE_BODY,
  NOTE_BODY_WARNING_CODES,
  NOTE_TEXT_MARKS,
  readNoteBody,
  readNoteTitle,
} from './model/noteBody';
export type {
  NoteBodyBlock,
  NoteBodyDocument,
  NoteBodyWarning,
  NoteBodyWarningCode,
  NoteHeadingBlock,
  NoteParagraphBlock,
  NoteTextMark,
  NoteTextSpan,
} from './model/noteBody';
export { NoteBody } from './ui/NoteBody';
export type { NoteBodyProps } from './ui/NoteBody';
export { NoteConnectionBadge } from './ui/NoteConnectionBadge';
export type { NoteConnectionBadgeProps } from './ui/NoteConnectionBadge';
export { NoteTitle } from './ui/NoteTitle';
export type { NoteTitleProps } from './ui/NoteTitle';
/*
 * Состояние соединения — тип движка, который срез переиздаёт: странице нельзя
 * импортировать `shared/lib` (Steiger `local/pages-no-shared-lib`), а четыре
 * состояния AC5 — часть публичного контракта экрана.
 */
export type { RealtimeConnectionStatus } from '@/shared/lib/realtime';
/*
 * Тип значения `type` из строки `notes` — маппинг движка, который срез
 * переиздаёт по той же причине, что и `RealtimeConnectionStatus`: странице
 * нельзя импортировать `shared/lib`, а чип типа получает значение проекции.
 * Второго списка `TEXT`/`CHECKLIST` в разметке не появляется (AD-38).
 */
export { toNoteTypeValue } from '@/shared/lib/storage';
