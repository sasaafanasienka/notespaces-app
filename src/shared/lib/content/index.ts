/**
 * Публичный API контентного слоя (AD-50).
 *
 * Наружу уходит ровно то, что нужно читающему слою и wipe сессии:
 * - `loadNoteContent` — скачать, применить, сохранить снапшот, пересчитать
 *   заголовок;
 * - `readNoteContentState` — состояние контента строки без сети (`loaded` /
 *   `missing` / `unavailable`, AC7);
 * - `readLocalNotePreview` / `readLocalNotePreviews` — read-only превью из
 *   локального снапшота тем же правилом, что `304` (hydrate первой страницы
 *   списка); байты `state` и репозиторий наружу не отдаются;
 * - `readWorkspaceSnapshotKeys` — ключи снимков workspace без байтов `state`
 *   и без HTTP (E3H-S2, AD-54); репозиторий снапшота наружу не отдаётся;
 * - `resetContentAvailability` — забыть отметки недоступности при полном wipe
 *   (AD-37);
 * - `enforceContentBudget` — учёт объёма и LRU-вытеснение по бюджету устройства
 *   в одной транзакции (E2-S6: AC2, AC5, AC6; AD-55), плюс guard'ы, которые
 *   ставят `entities/note` (открытая заметка, пачка prefetch, окно);
 * - `ContentError` — типизированный отказ контентного слоя (AD-38);
 * - `openNoteDocument` — сборка документа из `yjs_snapshot` + tail по `seq`
 *   (E3-S4, AC6);
 * - `commitLocalUpdate` — «сначала база, потом сокет» для локальной правки
 *   (E3-S4, AC3);
 * - `receiveRemoteUpdate` — generation-проверка, карантин, персист, применение
 *   входящего апдейта (E3-S4, AC4, AC5);
 * - `readQuarantined` — карантинные строки для диагностики и решения
 *   пользователя (E3-S4, AC5; AD-35);
 * - `readTailCounters` — два числа хвоста открытой заметки: `COUNT(*)` строк
 *   `yjs_updates` и `SUM(length(update))`, без выбора BLOB'ов и без id в
 *   подписи (E3H-S4, AC3; AD-39);
 * - `compactWithDurableStateVector` — компакция tail'а в снапшот по
 *   `DURABLE_STATE_VECTOR`: покрытие на момент DV, `acked = 1` до переноса,
 *   одна транзакция, без таймера (E3-S5, AC1–AC8; AD-34).
 *
 * Чего здесь нет и почему: кодек, схема документа, репозиторий снапшота и
 * писатель заголовка — внутренние детали движка. Если бы `entities` могла звать
 * `writeSnapshot` или `decodeBase64` напрямую, у контента появился бы второй
 * владелец, а вместе с ним — второй способ обойти guard'ы generation/schema
 * (AD-35, AD-43). Окно prefetch (E2-S5) и бюджет (E2-S6) добавляются сюда же,
 * а не отдельными срезами (AD-54, AD-55). Компакция — тоже: экран (S6) не
 * зовёт её напрямую, а получает результат вызова контентного слоя.
 */

export {
  ContentError,
  fetchNoteContent,
  loadNoteContent,
  type ContentErrorCode,
  type FetchNoteContentInput,
  type LoadNoteContentInput,
  type LoadNoteContentOptions,
  type NoteContentClient,
  type NoteContentFetchResult,
  type NoteContentLoadResult,
} from './bootstrap';
export {
  clearContentUnavailable,
  isTerminalUnavailableReason,
  markContentUnavailable,
  readContentUnavailableReason,
  readNoteContentState,
  readWorkspaceSnapshotKeys,
  resetContentAvailability,
  resolveContentState,
  type NoteContentState,
  type NoteContentUnavailableReason,
  type NoteSnapshotKey,
} from './state';
export {
  enforceContentBudget,
  enforceContentBudgetInTransaction,
  getContentBudgetState,
  isContentBudgetExhausted,
  resetContentBudgetExhausted,
  resetContentBudgetState,
  setOpenNoteId,
  setPrefetchBatchActive,
  setProtectedNoteIds,
  type ContentBudgetOptions,
  type ContentBudgetState,
  type EvictionOutcome,
  type EvictionReason,
} from './budget/eviction';
export { sortEvictionCandidates, type EvictionCandidate } from './budget/candidates';
export {
  computePrefetchWindow,
  createPrefetchQueue,
  createPrefetchDiagnostics,
  createRateLimiter,
  createSessionBudget,
  getSessionBudget,
  setSessionBudget,
  getContentDiagnostics,
  isAppStatePaused,
  resetContentDiagnostics,
  resolveConcurrency,
  type AppStateLike,
  type PrefetchDiagnostics,
  type PrefetchDiagnosticsSnapshot,
  type PrefetchLoadResult,
  type PrefetchLoader,
  type PrefetchQueue,
  type PrefetchQueueOptions,
  type PrefetchQueueSnapshot,
  type PrefetchTarget,
  type PrefetchWindowInput,
  type PrefetchWindowRow,
  type RateLimiter,
  type RateLimiterOptions,
  type SessionBudget,
  type SessionBudgetOptions,
  type SessionBudgetSnapshot,
} from './prefetch';
export {
  setTitleWriter,
  subscribeTitleWrites,
  type TitleWriteListener,
  type TitleWriter,
} from './title/titleWriter';
/*
 * Заголовок документа: единая точка «какой он» и правило чек-листа (E9-S4;
 * AD-26, AD-47).
 *
 * Наружу уходит ровно две функции. `resolveNoteTitle` — единственный ответ на
 * вопрос «какой заголовок у этого документа»: её зовут единственный писатель
 * `notes.title` и модель экрана, поэтому список и открытая заметка не расходятся.
 * `deriveChecklistTitle` — чистое правило (ручной текст после `trim` → первый
 * непустой пункт после `trim` → `NULL`); оно не читает и не пишет документ.
 * Второй такой точки, второго писателя и второй колонки не появляется.
 */
export { resolveNoteTitle, type ResolvedNoteTitle } from './document/title';
export {
  deriveChecklistTitle,
  type ChecklistTitleItemText,
  type DeriveChecklistTitleInput,
} from './document/checklistTitle';
export {
  openNoteDocument,
  type OpenNoteDocumentInput,
  type OpenNoteDocumentOptions,
  type OpenNoteDocumentResult,
} from './document/open';
/*
 * Первичный снапшот офлайн-созданной заметки (E6-S8, AC1; AD-28).
 *
 * Наружу — одна операция, пишущая строку в транзакции вызывающего: документ v1 и
 * его байты остаются деталями контентного слоя, а `sync` получает атомарность
 * «документ + команда» без второго сборщика документа (AD-43).
 */
export {
  writeInitialSnapshotInTransaction,
  type InitialNoteSnapshotInput,
  type InitialNoteSnapshotResult,
} from './document/create';
/*
 * Явный офлайн-черновик и копия при конфликте (E11-S7; AD-57, AD-58).
 *
 * Наружу — метаданные черновика, вход/чтение локальной версии, запись снапшота
 * копии и атомарная отвязка. Байты остаются в `yjs_snapshot`/`yjs_updates`;
 * `sync` оркестрирует создание копии обычным путём (`CREATE_NOTE`), а контентный
 * слой не импортирует `sync` и не заводит второго пути создания.
 */
export {
  countDraftUpdates,
  detachLocalDraftInTransaction,
  enterOfflineDraft,
  readLocalDocumentStateInTransaction,
  readLocalUnpublishedUpdate,
  readNoteDraft,
  setDraftCopyNoteIdInTransaction,
  type DraftLocalUpdate,
  type DraftScope,
  type EnterOfflineDraftInput,
  type EnterOfflineDraftOutcome,
  type NoteDraftRecord,
} from './draft/draftRepository';
export { writeSnapshotStateInTransaction } from './snapshot/snapshotRepository';
/*
 * Метаданные снапшота без байтов (E6-S8, AC1; AD-55, AD-54).
 *
 * Списку черновиков нужны дата создания и наличие документа, а не `state`:
 * читать мегабайты ради строки списка — ровно та работа, которую запрещает
 * бюджет. Отдельной двери к `state` здесь нет, поэтому вызывающий не может
 * прочитать документ в обход `openNoteDocument`.
 */
export {
  readSnapshotMeta as readNoteSnapshotMeta,
} from './snapshot/snapshotRepository';
export type { NoteSnapshotMeta } from './snapshot/types';
/*
 * Локальное превью снапшота (список / `304`).
 *
 * Наружу — только чтение: entities hydrate первой страницы без сети и без
 * доступа к `writeSnapshot` / private bootstrap. Правило текста одно —
 * `readDocumentPreview` внутри.
 */
export {
  readLocalNotePreview,
  readLocalNotePreviews,
  type LocalNotePreviewTarget,
} from './snapshot/localPreview';
/*
 * Имена корней схемы v1 (E3-S6, AD-43).
 *
 * Экран открытой заметки читает `Y.Text('title')` и `Y.XmlFragment('body')`, и
 * второй литерал этих имён разошёлся бы с guard'ом схемы молча. Публикуются
 * ровно имена, а не функции схемы: материализация корней и проверка формы
 * остаются внутри контентного слоя.
 */
export { CHECKLIST_ROOT, TEXT_ROOT, TITLE_ROOT } from './document/schema';
/*
 * Чтение пунктов чек-листа (E7-S4, E7-S7; AD-20, AD-43, AD-49).
 *
 * Наружу — два read-only ридера. `readChecklistItems` отдаёт `{ id, text }` в
 * порядке документа и `checked` не возвращает вовсе (для recurring-расписания
 * авторитетен overlay occurrence). `readChecklistItemsWithChecked` добавляет
 * `checked` — только для `ONE_TIME` и заметки без расписания, где авторитетен
 * документ (AD-49): путь overlay его не зовёт. Оба обходят `items` одним кодом и
 * в документ не пишут. Полная схема элемента — R6.
 */
export {
  CHECKLIST_ERROR_CODES,
  ChecklistReadError,
  readChecklistItems,
  readChecklistItemsWithChecked,
  type ChecklistErrorCode,
  type ChecklistItem,
  type ChecklistItemWithChecked,
} from './checklist/read';
/*
 * Форма элемента чек-листа и её единственная дверь записи (E9-S1; AD-4, AD-5,
 * AD-25, AD-34, AD-38, AD-43).
 *
 * Наружу уходит ровно то, что нужно экрану и модели: контрактный состав полей,
 * писатели одного пункта и `commitChecklistMutation` — путь «схема → предел →
 * `applyUpdate` → `commitLocalUpdate`. Ни `Y.applyUpdate`, ни `appendUpdate`
 * снаружи не зовутся: иначе у правки пункта появился бы второй путь, который
 * обошёл бы durable-before-send и проверку предела (AD-5, AD-25). Разбор формы
 * (`readChecklistItemFields`) и помощник сравнения публикуются вместе с полями:
 * экран не собирает документ сам и не заводит второе описание элемента.
 */
export {
  CHECKLIST_ITEM_FIELDS,
  ChecklistSchemaError,
  collectUnknownItemFields,
  createChecklistText,
  isChecklistItemField,
  readChecklistItemFields,
  sameChecklistItem,
  type ChecklistItemField,
  type ChecklistItemFields,
} from './checklist/item';
export {
  ChecklistWriteError,
  createItemMap,
  findLiveItemIndex,
  insertItem,
  moveItem,
  removeItemById,
  setItemChecked,
  setItemText,
  type CreateItemMapOptions,
  type NewChecklistItemInput,
  type NewChecklistItemShape,
} from './checklist/write';
export {
  CHECKLIST_EDIT_ORIGIN,
  commitChecklistMutation,
  type ChecklistMutation,
  type ChecklistMutationRefusalCode,
  type CommitChecklistMutationInput,
  type CommitChecklistMutationOptions,
  type CommitChecklistMutationResult,
} from './checklist/edit';
/*
 * Политика перестановки — вариант A (E10-S3; AD-4, AD-38, AD-43).
 *
 * Наружу — чистая функция и её коды: «сессия не видит других клиентов» и «документ
 * проходит v1» решаются одним местом, а не `if` в двери записи и не второй
 * проверкой на экране. Модуль не импортирует Yjs, realtime и сущности и не читает
 * документ, поэтому его таблица истинности проверяется без движка и базы.
 */
/*
 * Версия схемы и её чтение из документа (E4-S2, AD-43).
 *
 * Гейт «редактор включается только для `TEXT` и известной схемы» живёт в
 * `entities/note`, а не в странице: странице нельзя импортировать движок
 * (AD-50). Поэтому наружу уходит ровно `DOCUMENT_SCHEMA_VERSION` и функция
 * чтения версии, а не сам guard формы документа.
 */
export { DOCUMENT_SCHEMA_VERSION, readDocumentSchemaVersion } from './document/schema';
/*
 * Предикат редактируемости (E4-S4, AC4; AD-43, AD-50).
 *
 * «Править можно только `TEXT` и только при известной схеме» — одно решение на
 * весь клиент: его читают контроллер открытой заметки (порт моста и отказ на пути
 * правки) и гейт `entities/note`. В экране это правило не переписывается —
 * странице движок недоступен (AD-50), а второй источник истины разошёлся бы с
 * guard'ом схемы молча.
 */
export {
  resolveChecklistEditability,
  resolveNoteEditability,
  type ChecklistEditability,
  type ChecklistEditabilityInput,
  type NoteEditability,
  type NoteEditabilityInput,
  type NoteEditabilityReason,
} from './document/editability';
/*
 * Метка транзакции зеркала (E4-S2, AD-27).
 *
 * Контентный слой владеет `Y.Doc` и подписывается на его обновления, поэтому
 * «это изменение пришло из WebView» — его понятие, а не понятие виджета.
 */
export { EDITOR_MIRROR_ORIGIN } from '../../config/editor';
/*
 * Мост WebView ↔ нативный `Y.Doc` (E4-S2, AD-27, AD-33, AD-38, AD-43).
 *
 * Наружу — чистый протокол без React и без `Y.Doc`: конверт, чанки, сторона
 * моста и `clientID`. Мост не персистит и не шлёт кадры — он отдаёт апдейт тому,
 * кто его вызвал (S3).
 */
export {
  allocateMirrorClientId,
  createEditorBridgeSession,
  encodeBridgeEnvelope,
  encodeBridgeSequence,
  isEditorBridgeMessageType,
  isReservedClientId,
  parseBridgeMessage,
  RESERVED_CLIENT_ID,
  splitIntoChunks,
  type EditorBridgeDirection,
  type EditorBridgeEnvelope,
  type EditorBridgeParseResult,
  type EditorBridgeReceive,
  type EditorBridgeRejectionCode,
  type EditorBridgeSequence,
  type EditorBridgeSequenceType,
  type EditorBridgeSession,
  type EditorBridgeSessionOptions,
} from './bridge';
export {
  ACCESS_REVOKED_CODE,
  AccessRevokedError,
  assertNoteWritable,
  fenceNotes,
  fenceWorkspace,
  fenceWorkspaceNotes,
  isNoteFenced,
  isWorkspaceFenced,
  resetFence,
  resetFenceForTests,
  unfenceNotes,
  unfenceWorkspace,
  type FenceScope,
} from './access/fence';
export {
  commitLocalUpdate,
  readLocalDocumentLimit,
  type CommitLocalUpdateInput,
  type CommitLocalUpdateOptions,
  type CommitLocalUpdateResult,
  type LocalDocumentLimit,
} from './tail/outgoing';
export {
  receiveRemoteUpdate,
  type ReceiveRemoteUpdateInput,
  type ReceiveRemoteUpdateOptions,
  type ReceiveRemoteUpdateResult,
} from './tail/incoming';
/*
 * Переотправка неподтверждённого хвоста (E9-S5, AC1, AC2; AD-5, AD-30, AD-34,
 * AD-35).
 *
 * Наружу — одна функция чтения-отправки: `readTail` по паре
 * `(noteId, generation)`, фильтр `acked = 0 && quarantined = 0`, порядок `seq`,
 * стоп на первом `false`. Она ничего не пишет и `acked` не ставит — это делает
 * только компакция по `DURABLE_STATE_VECTOR`. Вызов живёт в `entities/note` на
 * существующем событии «соединение установлено»: второго триггера, таймера и
 * шага сессии не появляется. Репозиторий хвоста наружу не отдаётся: иначе у
 * вызывающего появился бы второй путь к `yjs_updates`.
 */
export {
  resendPendingTail,
  type ResendPendingTailInput,
  type ResendPendingTailOptions,
  type ResendPendingTailOutcome,
} from './tail/resend';
/*
 * Граница сохранённой версии (E11-S4, AC2, AC3, AC7; AD-57).
 *
 * Наружу уходят сборка save-пакета, подтверждение `SAVE_RESULT SAVED`, приём
 * `SAVED_UPDATE` и чтение durable ревизии. Пакет — префикс неопубликованного
 * хвоста; подтверждение помечает его `published` и двигает `savedRevision`, а
 * компакция остаётся доказанной только по DV/Q1.
 */
export {
  buildSaveBatch,
  type BuildSaveBatchInput,
  type BuildSaveBatchOptions,
  type BuildSaveBatchOutcome,
  type SaveBatch,
} from './save/saveBatch';
export {
  acceptSaveBatch,
  type AcceptSaveBatchInput,
  type AcceptSaveBatchOptions,
  type AcceptSaveBatchResult,
} from './save/acceptSave';
export {
  acceptFirstNoteVersion,
  prepareFirstNoteVersion,
  readFirstVersionUnpublishedSeqs,
  type AcceptFirstNoteVersionInput,
  type FirstVersionScope,
  type PrepareFirstNoteVersionOutcome,
} from './save/firstVersion';
export {
  readNoteSaveState,
  receiveSavedUpdate,
  type NoteSaveState,
  type ReadNoteSaveStateInput,
  type ReadNoteSaveStateOptions,
  type ReceiveSavedUpdateInput,
  type ReceiveSavedUpdateOptions,
  type ReceiveSavedUpdateOutcome,
} from './save/saveState';
export {
  isTailQuarantineReason,
  readQuarantined,
  TAIL_QUARANTINE_REASONS,
  type ReadQuarantinedOptions,
} from './tail/quarantine';
export {
  readTailCounters,
  resolveTailCountersView,
  type TailCounters,
  type TailCountersView,
  type TailCountersViewInput,
} from './tail/tailCounters';
export {
  compactWithDurableStateVector,
  type CompactWithDurableStateVectorInput,
  type CompactWithDurableStateVectorOptions,
  type CompactionReason,
  type CompactionResult,
} from './compaction';
export type {
  AppendUpdateInput,
  QuarantineTailInput,
  ReadTailInput,
  TailQuarantineReason,
  TailScope,
  TailSeqScope,
  TailUpdate,
} from './tail/types';
