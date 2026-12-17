/**
 * `useOpenNote` — React-связка открытой заметки (E3-S6, AC6, AC7, AC8).
 *
 * Вся логика жизненного цикла живёт в чистом контроллере `noteSession.ts`
 * (AC8): React Compiler выводит зависимости эффектов из потока данных, поэтому
 * «открыть/закрыть сокет и загрузить контент» нельзя держать на рукописных
 * массивах. Здесь — только привязка: `useMemo` собирает контроллер из зависимостей
 * среза, `useSyncExternalStore` отдаёт снимок, два эффекта вызывают
 * `activate`/`deactivate`.
 *
 * Почему сессия приходит аргументом. `entities/note` не импортирует
 * `entities/session` (кросс-импорт срезов запрещён, AD-50), поэтому страница
 * передаёт `userId`, `epoch`, `sessionState` и объект доступа к токену. Форма
 * `sessionAuth` подходит сюда без приведения.
 *
 * Почему сеть здесь, а не в странице. Страница не импортирует `shared/lib`
 * (Steiger `local/pages-no-shared-lib`): HTTP-клиент, контентный слой и движок
 * соединений живут за публичным API `entities/note` (AD-50, AD-41).
 *
 * Почему `activate` и `deactivate` в разных эффектах. `deactivate` в
 * зависимостях эффекта активации означал бы «закрыть сокет при каждой смене
 * `noteId` или состояния сессии» — то есть лишний разрыв и потерянный backoff.
 * Смена ключа — дело контроллера (одно закрытие и одно открытие, AC8), а
 * размонтирование — единственный повод снять защиту и закрыть соединение.
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import * as Y from 'yjs';

import { ApiError, createApiClient, createFetchTransport, type ApiClient, type HttpTransport } from '@/shared/api';
import {
  acceptFirstNoteVersion,
  acceptSaveBatch,
  buildSaveBatch,
  commitChecklistMutation,
  commitLocalUpdate,
  countDraftUpdates,
  enterOfflineDraft,
  loadNoteContent,
  openNoteDocument,
  readContentUnavailableReason,
  readLocalUnpublishedUpdate,
  readNoteContentState,
  readNoteDraft,
  readFirstVersionUnpublishedSeqs,
  readNoteSaveState,
  receiveRemoteUpdate,
  receiveSavedUpdate,
  resendPendingTail,
  setOpenNoteId,
  type NoteContentClient,
} from '@/shared/lib/content';
import {
  closeRealtime,
  createApiTicketProvider,
  openRealtime,
  type AppStateLike,
} from '@/shared/lib/realtime';
import {
  continueLegacyDraftNote,
  createDraftCopy,
  notifyLocalCommit,
  readDraftNote,
  toNoteInput,
} from '@/shared/lib/sync';
import {
  listByIds,
  openAppDatabase,
  upsertMany,
  writeSavedRevision,
  type Db,
} from '@/shared/lib/storage';

import { deviceAppState } from './deviceAppState';
import { readChecklistScheduleKind } from './checklistScheduleKind';
import { createEditorBridge, type EditorBridgePort } from './editorBridge';
import { withFenceGuard } from './ticketFence';
import {
  createNoteSession,
  type NoteSessionAvailability,
  type NoteSessionChecklistDocument,
  type NoteSessionNote,
  type NoteSessionState,
  type NoteSessionView,
} from './noteSession';
import type {
  EditLeaseGrantOutcome,
  EditLeaseObserveOutcome,
} from './editLeaseController';
import type { EditLeaseHolder, EditReason } from './editSessionState';
import { withTicketDiagnostics } from './ticketDiagnostics';
import { recordDurableStateVector } from './useNotesSync';

/**
 * Доступ к сессии, нужный открытию заметки.
 *
 * Структурный тип, а не импорт `entities/session`: срез остаётся независимым, а
 * `sessionAuth` подходит по форме (AD-50).
 */
export interface OpenNoteAuth {
  /** Access-токен для `Authorization`; наружу не сохраняется. */
  getAccessToken(): string | null;
  /** Single-flight refresh по `401` (AD-36). */
  refreshAccess(): Promise<void>;
  /** Поколение сессии: его смена закрывает прошлый сокет (AD-36). */
  getEpoch(): number;
  /**
   * Повтор сессии, пока `userId` пуст.
   *
   * Необязателен: тесты и старые вызывающие открывают заметку без него.
   * Своего интервала хук не заводит.
   */
  ensurePrincipal?(): Promise<void>;
}

/** Параметры хука (AC6, AC7). */
export interface UseOpenNoteOptions {
  /** Заметка из маршрута: экран открывает её по id, а не по позиции в списке (AC1). */
  readonly noteId: string;
  /** Пользователь; `null` — сессии нет, сокет не открывается. */
  readonly userId: string | null;
  /** Поколение сессии из снимка: смена закрывает прошлое соединение. */
  readonly epoch: number;
  /** Состояние сессии: сокет — только в `AUTHENTICATED` (AC6). */
  readonly sessionState: NoteSessionState;
  /** Доступ к сессии; в приложении — `sessionAuth` из `entities/session`. */
  readonly auth: OpenNoteAuth;
  /** Транспорт для тестов и подмены; по умолчанию — `fetch` (AD-45). */
  readonly transport?: HttpTransport;
  /** База API; по умолчанию — закреплённая на сборке (AD-45). */
  readonly apiOrigin?: string;
  /** Note-scoped `/v2` база; для тестового транспорта и подмены среды. */
  readonly apiV2Origin?: string;
  /** Готовый клиент; по умолчанию создаётся из сессии. */
  readonly client?: ApiClient;
  /** Открытие базы; по умолчанию — синглтон приложения. */
  readonly openDatabase?: () => Promise<Db>;
  /** Адаптер `AppState`; по умолчанию — настоящий (AC6). */
  readonly appState?: AppStateLike;
}

/** Результат хука: состояние экрана плюс повтор загрузки (AC2). */
export interface OpenNoteResult extends NoteSessionView {
  /** Повторяет загрузку, не теряя показанный контент (AC2). */
  retry: () => void;
  /**
   * Порт моста WebView или `null`, если редактору здесь не место (E4-S2, AC5).
   *
   * Страница передаёт его виджету пропсами: сам виджет `shared/lib` не
   * импортирует (AD-50), а `null` означает «нативный read-only» — `CHECKLIST`,
   * неизвестная схема или ещё не открытый документ.
   */
  editor: EditorBridgePort | null;
  /**
   * Порт чек-листа или `null`, если здесь его нет (E9-S2, AC1–AC5).
   *
   * Страница передаёт его в `useChecklistEditor`: сам срез не импортирует
   * `Y.Doc` и не пишет в документ (AD-27, AD-50). `null` — заметка не
   * `CHECKLIST`, документ не открыт или дверь записи не подключена; тогда экран
   * рисует пункты read-only.
   */
  checklist: NoteSessionChecklistDocument | null;
  /** Явный вход в редактирование (E11-S2): онлайн-acquire права. */
  requestEdit: () => void;
  /** Явное завершение редактирования: flush, release и возврат в просмотр. */
  finishEdit: () => Promise<void>;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Серверный держатель из `LEASE_BUSY.details.currentHolder` (AD-56). */
function currentHolderOf(error: ApiError): EditLeaseHolder | null {
  const raw = error.raw;
  if (raw === undefined) return null;

  const details = raw['details'];
  if (!isRecord(details)) return null;

  const holder = details['currentHolder'];
  if (!isRecord(holder)) return null;

  const holderUserId = holder['holderUserId'];
  const editSessionId = holder['editSessionId'];
  const expiresAt = holder['expiresAt'];

  if (
    typeof holderUserId !== 'string' ||
    typeof editSessionId !== 'string' ||
    typeof expiresAt !== 'string'
  ) {
    return null;
  }

  return { holderUserId, editSessionId, expiresAt };
}

/** Код `Problem` → типизированная причина модели права; неизвестное — UNSUPPORTED. */
function editReasonOf(error: ApiError): EditReason {
  if (error.kind === 'network') return 'SERVICE_UNAVAILABLE';
  if (error.kind === 'aborted') return 'UNSUPPORTED';

  switch (error.code) {
    case 'LEASE_BUSY':
    case 'LEASE_NOT_HELD':
    case 'LEASE_EXPIRED':
    case 'LEASE_RELEASED':
    case 'LEASE_STALE_FENCE':
    case 'SAVED_REVISION_CONFLICT':
    case 'NOTE_BUSY':
    case 'NOTE_DELETED':
    case 'NOTE_GENERATION_STALE':
    case 'NOTE_NOT_READY':
    case 'ACCESS_REVOKED':
    case 'SESSION_REVOKED':
    case 'UPGRADE_REQUIRED':
    case 'UNSUPPORTED_PROTOCOL':
    case 'DOCUMENT_SCHEMA_INVALID':
    case 'MESSAGE_TOO_LARGE':
    case 'SERVICE_UNAVAILABLE':
      return error.code;
    case 'RATE_LIMITED':
      return 'SERVICE_UNAVAILABLE';
    case 'FORBIDDEN':
      return 'ACCESS_REVOKED';
    case 'NOT_FOUND':
    case 'GONE':
      return 'NOTE_DELETED';
    default:
      return 'UNSUPPORTED';
  }
}

function leaseFailureFromError(error: unknown): {
  readonly code: EditReason;
  readonly retryable: boolean;
  readonly holder?: EditLeaseHolder | null;
} {
  if (!(error instanceof ApiError)) {
    return { code: 'SERVICE_UNAVAILABLE', retryable: true };
  }

  const retryable =
    error.kind === 'network' ||
    error.code === 'RATE_LIMITED' ||
    error.code === 'SERVICE_UNAVAILABLE';
  const code = editReasonOf(error);

  return code === 'LEASE_BUSY'
    ? { code, retryable, holder: currentHolderOf(error) }
    : { code, retryable };
}

function grantOutcomeFromError(error: unknown): EditLeaseGrantOutcome {
  return { ok: false, ...leaseFailureFromError(error) };
}

function observeOutcomeFromError(error: unknown): EditLeaseObserveOutcome {
  const failure = leaseFailureFromError(error);
  return { ok: false, code: failure.code, retryable: failure.retryable };
}

/**
 * Открывает заметку по id и держит её, пока смонтирован экран (AC6, AC7).
 *
 * Возвращает ровно то, что нужно странице: заголовок и блоки тела из документа,
 * состояние загрузки, состояние соединения и повтор. Ни документа, ни сокета
 * наружу не отдаёт: экран не имеет права писать в `Y.Doc` или в сокет (AD-27).
 */
export function useOpenNote(options: UseOpenNoteOptions): OpenNoteResult {
  const { noteId, userId, epoch, sessionState, auth } = options;
  const openDatabase = options.openDatabase ?? openAppDatabase;
  const appState = options.appState ?? deviceAppState;

  const transport = useMemo(
    () => options.transport ?? createFetchTransport(),
    [options.transport],
  );

  const client = useMemo(
    () =>
      options.client ??
      createApiClient({
        transport,
        apiOrigin: options.apiOrigin,
        apiV2Origin: options.apiV2Origin,
        getAccessToken: () => auth.getAccessToken(),
        onUnauthorized: () => auth.refreshAccess(),
      }),
    [options.client, transport, options.apiOrigin, options.apiV2Origin, auth],
  );

  const controller = useMemo(
    () =>
      createNoteSession({
        readNote: async (id): Promise<NoteSessionNote | null> => {
          const db = await openDatabase();
          const rows = await listByIds(db.driver, [id]);
          const row = rows[0];

          if (row !== undefined) {
            // E11-S6: CREATING-строка скрыта от других и для создателя остаётся
            // его локальным черновиком до первой сохранённой версии.
            if (row.lifecycle === 'CREATING') {
              const draft = await readDraftNote(db.driver, id);

              if (draft !== null) return draft;
            }

            return {
              noteId: row.id,
              noteType: row.type,
              generation: row.noteGeneration,
              // Папка и дата — из той же строки проекции, что уже прочитана
              // (CAP-2, CAP-4; AD-24): второго запроса и второго источника нет,
              // новых полей схемы не появляется. По `workspaceId` экран строит
              // fallback «назад», по `updatedAt` — мета-строку заметки.
              workspaceId: row.workspaceId,
              updatedAt: row.updatedAt,
              // Вид подтверждённого расписания — из той же строки проекции, что уже
              // прочитана (E9-S3, AC3, AC4; AD-20): второго запроса и второго
              // читателя `schedules` не появляется, а неизвестный ответ остаётся
              // неизвестным, а не превращается в «наверное, документ» (AD-38).
              scheduleKind: readChecklistScheduleKind(row.rawJson),
            };
          }

          // Черновика нет в проекции: он живёт в outbox и локальном снапшоте
          // (E6-S8, AC2; AD-24, AD-28). `draft: true` — признак, по которому
          // контроллер не запрашивает тикет и не открывает сокет до `READY`.
          const draft = await readDraftNote(db.driver, id);

          // E11-S7, AC4: локальный черновик новой заметки из 1.1.0 при явном
          // открытии продолжается новым обычным `CREATE_NOTE` (барьер S6):
          // старая команда остаётся durable в `LEGACY_UNSENT`.
          if (draft !== null) {
            await continueLegacyDraftNote(db.driver, id);
          }

          return draft;
        },

        readAvailability: async (note): Promise<NoteSessionAvailability> => {
          const db = await openDatabase();
          const state = await readNoteContentState(db.driver, note.noteId, note.generation);
          const reason = readContentUnavailableReason(note.noteId, note.generation);

          if (state === 'unavailable') {
            return { state, reason: reason ?? 'SCHEMA_UNSUPPORTED' };
          }

          return state === 'loaded' ? { state, reason: null } : { state: 'missing', reason: null };
        },

        openDocument: async (note) => {
          const result = await openNoteDocument(
            {
              noteId: note.noteId,
              generation: note.generation,
              noteType: note.noteType,
              // E11-S7: обычная заметка открывается сохранённой версией
              // (view-first); черновик новой заметки — целиком, потому что
              // сохранённой версии у неё ещё нет.
              includeUnpublished: note.draft === true,
            },
            { openDatabase },
          );

          return result.doc;
        },

        downloadContent: async (note) => {
          const contentClient: NoteContentClient = client;

          return loadNoteContent(
            { client: contentClient },
            { noteId: note.noteId, noteType: note.noteType, noteGeneration: note.generation },
          );
        },

        receiveUpdate: async (input) =>
          receiveRemoteUpdate({
            noteId: input.noteId,
            generation: input.generation,
            update: input.update,
            doc: input.doc,
          }),

        // DV не компактится здесь: порядок «тикеты → обмен → компакция» держит
        // оркестратор сессии (E6-S7, AC6), а контроллер только запоминает
        // последний DV. Второго пути компакции нет: функция та же, вызов — шаг
        // сессии.
        recordDurableStateVector: (input) => recordDurableStateVector(input),

        // Локальный коммит правки будит сессию событием среза (E6-S7, AC3):
        // контент не импортирует `shared/lib/sync`, уведомление идёт портом.
        onLocalCommit: () => notifyLocalCommit('content'),

        // Правка из зеркала идёт тем же координатором, что и локальная правка
        // контентного слоя (E4-S3, AC1): порядок «строка в `yjs_updates` →
        // `sendUpdate`», лимиты кадра и апдейта и дебаунс заголовка — его, а не
        // контроллера. Здесь только проводка: без неё путь правки остался бы
        // мёртвым кодом (AD-5, AD-26, AD-34).
        commitLocalUpdate: async (input) => commitLocalUpdate(input),

        // Дверь записи пунктов чек-листа (E9-S2): та же, что у всего контента —
        // схема → поколение → предел → `applyUpdate` → `commitLocalUpdate`
        // (AD-5, AD-34, AD-43). Контроллер не открывает базу сам, поэтому сюда
        // приходит готовый порт с тем же `openDatabase`, что и у остальных
        // операций среза (AD-25, AD-50).
        commitChecklistMutation: async (input) =>
          commitChecklistMutation(input, { openDatabase }),

        // Переотправка неподтверждённого хвоста на `connected` (E9-S5, AC1, AC2;
        // AD-5, AD-30, AD-34, AD-35). Триггер — существующее событие соединения,
        // которое контроллер уже слушает; функция только читает `readTail` пары
        // и зовёт `sendUpdate` теми же байтами. Ни таймера, ни шага сессии, ни
        // второго владельца хвоста: без этой проводки модуль остался бы мёртвым
        // кодом, а правка без сети — «сохранённой и никуда не поехавшей».
        resendPendingTail: async (input) => resendPendingTail(input, { openDatabase }),

        // E11-S7: явный офлайн-черновик, копия при конфликте и view-first.
        readDraft: async (scope) => {
          const db = await openDatabase();
          return readNoteDraft(db.driver, scope);
        },
        enterOfflineDraft: async (input) => enterOfflineDraft(input, { openDatabase }),
        applyLocalUnpublished: async ({ noteId, generation, doc }) => {
          const local = await readLocalUnpublishedUpdate({ noteId, generation }, { openDatabase });
          if (local === null) return false;
          Y.applyUpdate(doc, local.update);
          return true;
        },
        hasLocalUnpublished: async (scope) => {
          const db = await openDatabase();
          const saved = await readNoteSaveState(scope, { openDatabase });
          if (saved.unpublishedCount > 0) return true;
          return (await countDraftUpdates(db.driver, scope)) > 0;
        },
        createDraftCopy: async ({ noteId, generation }) => {
          const db = await openDatabase();
          return createDraftCopy(db.driver, { noteId, generation });
        },
        reloadDocument: async (note) => {
          const result = await openNoteDocument(
            {
              noteId: note.noteId,
              generation: note.generation,
              noteType: note.noteType,
              includeUnpublished: false,
            },
            { openDatabase },
          );
          return result.doc;
        },

        // Граница сохранённой версии (E11-S4): durable ревизия, save-пакет,
        // подтверждение с публикацией/компакцией и приём SAVED_UPDATE.
        readSaveState: async (input) => readNoteSaveState(input, { openDatabase }),
        buildSaveBatch: async (input) => buildSaveBatch(input, { openDatabase }),
        acceptSaveBatch: async (input) => acceptSaveBatch(input, { openDatabase }),
        receiveSavedUpdate: async (input) => receiveSavedUpdate(input, { openDatabase }),
        persistSavedRevision: async ({ noteId, generation, savedRevision }) => {
          const db = await openDatabase();
          await writeSavedRevision(db.driver, { noteId, generation, savedRevision });
        },

        // Барьер CREATING→READY (E11-S6, AC2): первая версия полного документа
        // и атомарный переход в обычную сессию с выданным lease/fence.
        readFirstVersionSeqs: async (scope) =>
          readFirstVersionUnpublishedSeqs(scope, { openDatabase }),
        completeFirstNoteVersion: async (input) => {
          try {
            const result = await client.saveFirstNoteVersion({
              noteId: input.noteId,
              editSessionId: input.editSessionId,
              requestId: input.requestId,
              update: input.update,
            });

            const db = await openDatabase();

            // READY + сохранённая ревизия/публикация durable до применения grant.
            await upsertMany(db.driver, [toNoteInput(result.note)]);
            await acceptFirstNoteVersion(
              {
                noteId: input.noteId,
                generation: result.note.noteGeneration,
                savedRevision: result.savedRevision,
                seqs: input.seqs,
                stateVectorBase64: result.stateVector,
                // Черновик 1.1.0 (E11-S7) гасится вместе с первой версией;
                // для обычной новой заметки это no-op.
                draft: true,
              },
              { openDatabase },
            );

            return {
              ok: true,
              lease: result.lease,
              savedRevision: result.savedRevision,
              duplicate: result.duplicate,
            };
          } catch (error) {
            const failure = leaseFailureFromError(error);
            return {
              ok: false,
              code: failure.code,
              // CREATE_NOTE мог ещё не подтвердиться: это тот же барьер и тот же
              // requestId, поэтому NOTE_NOT_READY повторяем ограниченно.
              retryable: failure.retryable || failure.code === 'NOTE_NOT_READY',
            };
          }
        },

        // Онлайн-acquire/release права записи (E11-S2; AD-56): не outbox и не
        // DEGRADED. Ошибка API разбирается по `code`, без текста `detail`.
        acquireEditLease: async ({ noteId, editSessionId, requestId }) => {
          try {
            const result = await client.acquireNoteLease({
              noteId,
              editSessionId,
              requestId,
            });

            return { ok: true, lease: result.lease };
          } catch (error) {
            return grantOutcomeFromError(error);
          }
        },

        renewEditLease: async ({ noteId, editSessionId, fence, requestId }) => {
          try {
            const result = await client.renewNoteLease({
              noteId,
              editSessionId,
              fence,
              requestId,
            });

            return { ok: true, lease: result.lease };
          } catch (error) {
            return grantOutcomeFromError(error);
          }
        },

        observeEditLease: async ({ noteId }) => {
          try {
            const observation = await client.observeNoteLease({ noteId });
            return { ok: true, observation };
          } catch (error) {
            return observeOutcomeFromError(error);
          }
        },

        releaseEditLease: async ({ noteId, editSessionId, fence }) => {
          await client.releaseNoteLease({ noteId, editSessionId, fence });
        },

        realtime: { open: openRealtime, close: closeRealtime },
        // Fence снаружи диагностики (E6-S5, AC3): заметка отозванного workspace
        // получает типизированный `ACCESS_REVOKED` из набора fence'а, и запрос
        // тикета не уходит в сеть вовсе. Обратный порядок означал бы, что отказ
        // сначала выглядит как сетевой отказ тикета, — то есть ложь о причине.
        ticketProvider: withFenceGuard(
          withTicketDiagnostics(createApiTicketProvider(client)),
        ),
        appState,
        getEpoch: () => auth.getEpoch(),
        setOpenNoteId,
        recoverPrincipal:
          auth.ensurePrincipal === undefined
            ? undefined
            : () => auth.ensurePrincipal?.() ?? Promise.resolve(),
      }),
    [client, auth, openDatabase, appState],
  );

  const view = useSyncExternalStore(
    controller.subscribe,
    controller.getView,
    controller.getView,
  );

  // Активация на монтирование и на каждую смену ключа. Чистки здесь нет
  // намеренно: закрытие прошлой сессии делает `activate` (AC8), а
  // размонтирование обрабатывает следующий эффект.
  useEffect(() => {
    void controller.activate({ userId, noteId, epoch, sessionState });
  }, [controller, userId, noteId, epoch, sessionState]);

  // Размонтирование: сокет закрыт, документ уничтожен, защита от вытеснения
  // снята (AC7). Отдельный эффект — чтобы смена `sessionState` не закрывала
  // соединение, которое движок сам разбудит (AC10).
  useEffect(
    () => () => {
      controller.deactivate();
    },
    [controller],
  );

  const retry = useCallback(() => {
    void controller.retry();
  }, [controller]);

  const requestEdit = useCallback(() => {
    void controller.requestEdit();
  }, [controller]);

  const finishEdit = useCallback(() => controller.finishEdit(), [controller]);

  /**
   * Порт моста пересоздаётся вместе с документом, а не на каждый кадр.
   *
   * `hasDocument` — единственная зависимость, которая меняется при открытии:
   * пока документа нет, порта нет; когда он появился, порт получает гейт
   * `TEXT` + схема от контроллера (AC5). Гейт стоит здесь, а не в JSX: страница
   * не имеет права читать `meta` документа (AD-50).
   */
  const editor = useMemo(
    () => createEditorBridge(view.hasDocument ? controller.readEditorDocument() : null),
    [controller, view.hasDocument, view.documentRevision],
  );

  /**
   * Порт чек-листа пересоздаётся на каждое изменение документа (E9-S2, AC1).
   *
   * `checklistRevision` растёт у `CHECKLIST` при каждой транзакции, поэтому модель
   * экрана перечитывает пункты ровно тогда, когда они могли измениться. У `TEXT`
   * счётчик остаётся нулём, и лишних пересозданий нет.
   */
  const checklist = useMemo(
    () => (view.hasDocument ? controller.readChecklistDocument() : null),
    [controller, view.hasDocument, view.checklistRevision],
  );

  return { ...view, retry, editor, checklist, requestEdit, finishEdit };
}
