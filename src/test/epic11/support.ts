/**
 * Двухклиентский/двухдевайсный harness Epic 11 (E11-S8, AC4; AD-33, AD-56–AD-59).
 *
 * Каждый клиент — независимая сборка: своя настоящая SQLite (`openTestDatabase`),
 * свой настоящий `Y.Doc` и свой `noteSession`. Общий fake v2-сервер в памяти
 * реализует lease/fence/savedRevision, `SAVE`/`SAVE_RESULT`, `SAVED_UPDATE`,
 * `LEASE_STATE`, first-saved-version и характерные типизированные исходы
 * контракта. Реальной сети/WebView нет: транспорт — вызовы портов.
 *
 * Наружу уходят только коды/счётчики/состояния; контент в лог/отчёт не пишется.
 */

import * as Y from 'yjs';

import {
  acceptFirstNoteVersion,
  acceptSaveBatch,
  buildSaveBatch,
  commitChecklistMutation,
  commitLocalUpdate,
  countDraftUpdates,
  enterOfflineDraft,
  openNoteDocument,
  readContentUnavailableReason,
  readLocalUnpublishedUpdate,
  readNoteContentState,
  readNoteDraft,
  readFirstVersionUnpublishedSeqs,
  readNoteSaveState,
  receiveRemoteUpdate,
  receiveSavedUpdate,
} from '@/shared/lib/content';
import { decodeBase64, encodeBase64 } from '@/shared/lib/content/codec';
import { writeSnapshot } from '@/shared/lib/content/snapshot/snapshotRepository';
import {
  createNoteSession,
  type NoteSessionController,
  type NoteSessionDeps,
  type NoteSessionState,
  type NoteSessionView,
} from '@/entities/note/model/noteSession';
import type { EditLeaseGrantOutcome } from '@/entities/note/model/editLeaseController';
import { INITIAL_REALTIME_STATUS, type RealtimeStatus } from '@/shared/lib/realtime';
import { createDraftCopy, readDraftNote } from '@/shared/lib/sync';
import {
  insertMany,
  listByIds,
  upsertMany,
  writeSavedRevision,
  type Db,
} from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

const WORKSPACE_ID = '01JWORK0000000000000000001';
const USER_A = '01JUSER00000000000000000A1';
const USER_B = '01JUSER00000000000000000B1';
const SERVER_TIME = '2026-12-16T00:00:00.000Z';

export interface ServerLease {
  readonly holderUserId: string;
  readonly editSessionId: string;
  readonly fence: number;
  readonly expiresAt: string;
  readonly noteGeneration: number;
  readonly workspaceAuthorizationEpoch: number;
  readonly acquiredAt: string;
}

export interface ServerNote {
  readonly id: string;
  readonly workspaceId: string;
  readonly type: 'TEXT' | 'CHECKLIST';
  lifecycle: 'CREATING' | 'READY' | 'TOMBSTONED';
  readonly noteGeneration: number;
  readonly version: number;
  readonly updatedAt: string;
  doc: Y.Doc;
  savedRevision: number;
  lease: ServerLease | null;
  fenceCounter: number;
  accessRevoked: boolean;
}

export interface ServerSink {
  readonly clientId: string;
  readonly userId: string;
  readonly noteId: string;
  onLeaseState?: (observation: {
    readonly noteId: string;
    readonly state: string;
    readonly lease: ServerLease | null;
    readonly savedRevision: number;
    readonly noteGeneration: number;
  }) => void;
  onSaveResult?: (result: {
    readonly requestId: string;
    readonly status: 'SAVED' | 'REJECTED';
    readonly savedRevision?: number;
    readonly stateVector?: string;
    readonly duplicate?: boolean;
    readonly error?: { readonly code: string; readonly fatal: boolean };
  }) => void;
  onSavedUpdate?: (saved: {
    readonly noteId: string;
    readonly savedRevision: number;
    readonly update: string;
  }) => void;
  onAccessRevoked?: () => void;
  onNoteDeleted?: () => void;
}

export class FakeV2Server {
  readonly notes = new Map<string, ServerNote>();
  private readonly sinks = new Map<string, Set<ServerSink>>();
  readonly stats = {
    acquisitionRequests: 0,
    saveRequests: 0,
    rejectedSaves: 0,
    firstVersionRequests: 0,
    deleteRequests: 0,
  };

  addNote(input: {
    readonly id: string;
    readonly type?: 'TEXT' | 'CHECKLIST';
    readonly lifecycle?: 'CREATING' | 'READY' | 'TOMBSTONED';
    readonly doc?: Y.Doc;
    readonly savedRevision?: number;
    readonly generation?: number;
  }): ServerNote {
    const note: ServerNote = {
      id: input.id,
      workspaceId: WORKSPACE_ID,
      type: input.type ?? 'TEXT',
      lifecycle: input.lifecycle ?? 'READY',
      noteGeneration: input.generation ?? 1,
      version: 1,
      updatedAt: SERVER_TIME,
      doc: input.doc ?? new Y.Doc(),
      savedRevision: input.savedRevision ?? 1,
      lease: null,
      fenceCounter: 0,
      accessRevoked: false,
    };
    this.notes.set(note.id, note);
    return note;
  }

  note(noteId: string): ServerNote {
    const note = this.notes.get(noteId);
    if (note === undefined) throw new Error(`server note ${noteId} is missing`);
    return note;
  }

  register(sink: ServerSink): () => void {
    let set = this.sinks.get(sink.noteId);
    if (set === undefined) {
      set = new Set();
      this.sinks.set(sink.noteId, set);
    }
    set.add(sink);
    return () => {
      set?.delete(sink);
    };
  }

  private broadcastLease(note: ServerNote, skipUserId?: string): void {
    const observation = this.observe(note.id);
    for (const sink of Array.from(this.sinks.get(note.id) ?? [])) {
      if (skipUserId !== undefined && sink.userId === skipUserId) continue;
      sink.onLeaseState?.(observation);
    }
  }

  observe(noteId: string): {
    readonly noteId: string;
    readonly state: 'BUSY' | 'FREE';
    readonly lease: ServerLease | null;
    readonly savedRevision: number;
    readonly noteGeneration: number;
  } {
    const note = this.note(noteId);
    return {
      noteId,
      state: note.lease === null ? 'FREE' : 'BUSY',
      lease: note.lease,
      savedRevision: note.savedRevision,
      noteGeneration: note.noteGeneration,
    };
  }

  private grant(note: ServerNote, userId: string, editSessionId: string): ServerLease {
    note.fenceCounter += 1;
    const lease: ServerLease = {
      holderUserId: userId,
      editSessionId,
      fence: note.fenceCounter,
      expiresAt: SERVER_TIME,
      noteGeneration: note.noteGeneration,
      workspaceAuthorizationEpoch: 1,
      acquiredAt: SERVER_TIME,
    };
    note.lease = lease;
    this.broadcastLease(note, userId);
    return lease;
  }

  acquire(noteId: string, userId: string, editSessionId: string): EditLeaseGrantOutcome {
    this.stats.acquisitionRequests += 1;
    const note = this.note(noteId);
    if (note.accessRevoked) return { ok: false, code: 'ACCESS_REVOKED' };
    if (note.lifecycle === 'TOMBSTONED') return { ok: false, code: 'NOTE_DELETED' };
    if (note.lifecycle === 'CREATING') return { ok: false, code: 'NOTE_NOT_READY' };
    if (note.lease !== null) {
      return {
        ok: false,
        code: 'LEASE_BUSY',
        holder: {
          holderUserId: note.lease.holderUserId,
          editSessionId: note.lease.editSessionId,
          expiresAt: note.lease.expiresAt,
        },
      };
    }
    return { ok: true, lease: this.grant(note, userId, editSessionId) };
  }

  renew(
    noteId: string,
    userId: string,
    editSessionId: string,
    fence: number,
  ): EditLeaseGrantOutcome {
    const note = this.note(noteId);
    if (note.lease === null || note.lease.holderUserId !== userId) {
      return { ok: false, code: 'LEASE_NOT_HELD' };
    }
    if (note.lease.editSessionId !== editSessionId) {
      return { ok: false, code: 'LEASE_RELEASED' };
    }
    if (note.lease.fence !== fence) return { ok: false, code: 'LEASE_STALE_FENCE' };
    return { ok: true, lease: note.lease };
  }

  release(noteId: string, userId: string, editSessionId: string, fence: number): void {
    const note = this.note(noteId);
    if (
      note.lease !== null &&
      note.lease.holderUserId === userId &&
      note.lease.editSessionId === editSessionId &&
      note.lease.fence === fence
    ) {
      note.lease = null;
      this.broadcastLease(note);
    }
  }

  /** Истечение/передача права сервером: старый fence больше ничего не может. */
  expireLease(noteId: string): void {
    const note = this.note(noteId);
    note.lease = null;
    this.broadcastLease(note);
  }

  save(
    noteId: string,
    userId: string,
    request: {
      readonly editSessionId: string;
      readonly fence: number;
      readonly baseSavedRevision: number;
      readonly requestId: string;
      readonly update: string;
    },
  ):
    | { readonly ok: true; readonly savedRevision: number; readonly stateVector: string }
    | { readonly ok: false; readonly code: string } {
    this.stats.saveRequests += 1;
    const note = this.note(noteId);
    if (note.accessRevoked) return this.reject('ACCESS_REVOKED');
    if (note.lifecycle === 'TOMBSTONED') return this.reject('NOTE_DELETED');
    if (note.lease === null || note.lease.holderUserId !== userId) {
      return this.reject('LEASE_NOT_HELD');
    }
    if (note.lease.editSessionId !== request.editSessionId) {
      return this.reject('LEASE_RELEASED');
    }
    if (note.lease.fence !== request.fence) return this.reject('LEASE_STALE_FENCE');
    if (note.savedRevision !== request.baseSavedRevision) {
      return this.reject('SAVED_REVISION_CONFLICT');
    }

    let update: Uint8Array;
    try {
      update = decodeBase64(request.update);
    } catch {
      return this.reject('INVALID_CONTENT_BODY');
    }

    try {
      Y.applyUpdate(note.doc, update);
    } catch {
      return this.reject('DOCUMENT_SCHEMA_INVALID');
    }

    note.savedRevision += 1;
    const stateVector = encodeBase64(Y.encodeStateVector(note.doc));

    for (const sink of Array.from(this.sinks.get(noteId) ?? [])) {
      if (sink.userId === userId) continue;
      sink.onSavedUpdate?.({
        noteId,
        savedRevision: note.savedRevision,
        update: request.update,
      });
    }

    return { ok: true, savedRevision: note.savedRevision, stateVector };
  }

  private reject(code: string): { readonly ok: false; readonly code: string } {
    this.stats.rejectedSaves += 1;
    return { ok: false, code };
  }

  /** Серверная половина `CREATE_NOTE` (заметка ещё `CREATING`). */
  applyCreateNote(noteId: string, type: 'TEXT' | 'CHECKLIST' = 'TEXT'): ServerNote {
    return this.addNote({ id: noteId, type, lifecycle: 'CREATING' });
  }

  firstSavedVersion(input: {
    readonly noteId: string;
    readonly userId: string;
    readonly editSessionId: string;
    readonly update: string;
  }):
    | {
        readonly ok: true;
        readonly savedRevision: number;
        readonly lease: ServerLease;
        readonly stateVector: string;
      }
    | { readonly ok: false; readonly code: string } {
    this.stats.firstVersionRequests += 1;
    const note = this.notes.get(input.noteId);
    if (note === undefined) return { ok: false, code: 'NOTE_NOT_READY' };
    if (note.accessRevoked) return { ok: false, code: 'ACCESS_REVOKED' };
    if (note.lifecycle !== 'CREATING') return { ok: false, code: 'LEASE_BUSY' };

    try {
      Y.applyUpdate(note.doc, decodeBase64(input.update));
    } catch {
      return { ok: false, code: 'DOCUMENT_SCHEMA_INVALID' };
    }

    note.lifecycle = 'READY';
    note.savedRevision = 1;
    const lease = this.grant(note, input.userId, input.editSessionId);
    return {
      ok: true,
      savedRevision: note.savedRevision,
      lease,
      stateVector: encodeBase64(Y.encodeStateVector(note.doc)),
    };
  }

  deleteNote(
    noteId: string,
  ): { readonly ok: true } | { readonly ok: false; readonly code: string } {
    this.stats.deleteRequests += 1;
    const note = this.note(noteId);
    if (note.lifecycle === 'TOMBSTONED') return { ok: false, code: 'NOTE_DELETED' };
    if (note.lifecycle === 'CREATING') return { ok: false, code: 'NOTE_NOT_READY' };
    if (note.lease !== null) return { ok: false, code: 'NOTE_BUSY' };
    note.lifecycle = 'TOMBSTONED';
    for (const sink of Array.from(this.sinks.get(noteId) ?? [])) {
      sink.onNoteDeleted?.();
    }
    return { ok: true };
  }

  /** Доставляет наблюдателям текущую сохранённую версию как `SAVED_UPDATE`. */
  pushSavedUpdate(noteId: string): void {
    const note = this.note(noteId);
    const update = encodeBase64(Y.encodeStateAsUpdate(note.doc));
    for (const sink of Array.from(this.sinks.get(noteId) ?? [])) {
      sink.onSavedUpdate?.({
        noteId,
        savedRevision: note.savedRevision,
        update,
      });
    }
  }

  revokeAccess(noteId: string): void {
    const note = this.note(noteId);
    note.accessRevoked = true;
    note.lease = null;
    for (const sink of Array.from(this.sinks.get(noteId) ?? [])) {
      sink.onAccessRevoked?.();
    }
  }

  delivery(noteId: string): number {
    return this.sinks.get(noteId)?.size ?? 0;
  }
}

/* ------------------------------------------------------------------ */
/* Управляемые таймеры клиента                                        */
/* ------------------------------------------------------------------ */

export interface ManualTimers {
  readonly timers: {
    setTimeout(handler: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
  run(ms: number): boolean;
  readonly pendingDelays: () => readonly number[];
}

export function createManualTimers(): ManualTimers {
  let nextId = 1;
  let scheduled: Array<{ id: number; handler: () => void; ms: number }> = [];

  return {
    timers: {
      setTimeout(handler, ms) {
        const id = nextId;
        nextId += 1;
        scheduled.push({ id, handler, ms });
        return id;
      },
      clearTimeout(handle) {
        scheduled = scheduled.filter((entry) => entry.id !== handle);
      },
    },
    run(ms) {
      const index = scheduled.findIndex((entry) => entry.ms === ms);
      if (index < 0) return false;
      const [entry] = scheduled.splice(index, 1);
      entry?.handler();
      return true;
    },
    pendingDelays: () => scheduled.map((entry) => entry.ms),
  };
}

export function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/* ------------------------------------------------------------------ */
/* Клиент                                                             */
/* ------------------------------------------------------------------ */

export type ClientState = NoteSessionState;

export interface Epic11Client {
  readonly id: string;
  readonly userId: string;
  readonly db: Db;
  readonly controller: NoteSessionController;
  readonly timers: ManualTimers;
  currentDoc(): Y.Doc | null;
  view(): NoteSessionView;
  activate(input: {
    readonly noteId: string;
    readonly state?: ClientState;
    readonly epoch?: number;
  }): Promise<void>;
  requestEdit(): Promise<void>;
  finishEdit(): Promise<void>;
  editTitle(text: string): void;
  dispose(): Promise<void>;
}

export interface CreateClientInput {
  readonly id: string;
  readonly userId: string;
  readonly server: FakeV2Server;
  readonly noteId: string;
  readonly sessionState?: ClientState;
  readonly seedProjection?: boolean;
}

export async function createEpic11Client(input: CreateClientInput): Promise<Epic11Client> {
  const { id, userId, server, noteId } = input;
  const db = await openTestDatabase();
  const timers = createManualTimers();
  let currentDoc: Y.Doc | null = null;
  let status: RealtimeStatus = { ...INITIAL_REALTIME_STATUS, status: 'connected' };

  const serverNote = server.notes.get(noteId);

  if (
    input.seedProjection !== false &&
    serverNote !== undefined &&
    serverNote.lifecycle !== 'CREATING'
  ) {
    await insertMany(db.driver, [
      {
        id: noteId,
        workspaceId: serverNote.workspaceId,
        type: serverNote.type,
        lifecycle: 'READY',
        noteGeneration: serverNote.noteGeneration,
        version: serverNote.version,
        updatedAt: serverNote.updatedAt,
      },
    ]);
    await writeSnapshot(db.driver, {
      noteId,
      generation: serverNote.noteGeneration,
      state: Y.encodeStateAsUpdate(serverNote.doc),
      appliedSeq: 0,
      etag: null,
      lastUsedAt: 1,
    });
    await writeSavedRevision(db.driver, {
      noteId,
      generation: serverNote.noteGeneration,
      savedRevision: serverNote.savedRevision,
    });
  }

  const openDatabase = async () => db;
  let sessionState: ClientState = input.sessionState ?? 'AUTHENTICATED';
  let unregisterSink: (() => void) | null = null;

  const deps: NoteSessionDeps = {
    readNote: async (lookupId) => {
      const rows = await listByIds(db.driver, [lookupId]);
      const row = rows[0];

      if (row !== undefined && row.lifecycle !== 'CREATING') {
        return {
          noteId: row.id,
          noteType: row.type,
          generation: row.noteGeneration,
          workspaceId: row.workspaceId,
          updatedAt: row.updatedAt,
        };
      }

      return readDraftNote(db.driver, lookupId);
    },
    readAvailability: async (note) => {
      const state = await readNoteContentState(db.driver, note.noteId, note.generation);
      const reason = readContentUnavailableReason(note.noteId, note.generation);
      if (state === 'unavailable') return { state, reason: reason ?? 'SCHEMA_UNSUPPORTED' };
      return state === 'loaded' ? { state, reason: null } : { state: 'missing', reason: null };
    },
    openDocument: async (note) => {
      const result = await openNoteDocument(
        {
          noteId: note.noteId,
          generation: note.generation,
          noteType: note.noteType,
          includeUnpublished: note.draft === true,
        },
        { openDatabase },
      );
      currentDoc = result.doc;
      return result.doc;
    },
    downloadContent: async () => ({ kind: 'unavailable', reason: 'NOT_FOUND', code: null }),
    receiveUpdate: async (updateInput) =>
      receiveRemoteUpdate(
        {
          noteId: updateInput.noteId,
          generation: updateInput.generation,
          update: updateInput.update,
          doc: updateInput.doc,
        },
        { openDatabase },
      ),
    recordDurableStateVector: () => undefined,
    onLocalCommit: () => undefined,
    commitLocalUpdate: async (editInput) => commitLocalUpdate(editInput, { openDatabase }),
    commitChecklistMutation: async (checklistInput) =>
      commitChecklistMutation(checklistInput, { openDatabase }),
    readSaveState: async (scope) => readNoteSaveState(scope, { openDatabase }),
    buildSaveBatch: async (scope) => buildSaveBatch(scope, { openDatabase }),
    acceptSaveBatch: async (scope) => acceptSaveBatch(scope, { openDatabase }),
    receiveSavedUpdate: async (savedInput) =>
      receiveSavedUpdate(savedInput, { openDatabase }),
    persistSavedRevision: async ({ noteId: savedNoteId, generation, savedRevision }) => {
      await writeSavedRevision(db.driver, {
        noteId: savedNoteId,
        generation,
        savedRevision,
      });
    },
    readDraft: async (scope) => readNoteDraft(db.driver, scope),
    enterOfflineDraft: async (draftInput) =>
      enterOfflineDraft(draftInput, { openDatabase }),
    applyLocalUnpublished: async ({ noteId: appliedId, generation, doc }) => {
      const local = await readLocalUnpublishedUpdate(
        { noteId: appliedId, generation },
        { openDatabase },
      );
      if (local === null) return false;
      Y.applyUpdate(doc, local.update);
      return true;
    },
    hasLocalUnpublished: async (scope) => {
      const saved = await readNoteSaveState(scope, { openDatabase });
      if (saved.unpublishedCount > 0) return true;
      return (await countDraftUpdates(db.driver, scope)) > 0;
    },
    createDraftCopy: async ({ noteId: copyFrom, generation }) =>
      createDraftCopy(db.driver, { noteId: copyFrom, generation }),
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
      currentDoc = result.doc;
      return result.doc;
    },
    readFirstVersionSeqs: async (scope) =>
      readFirstVersionUnpublishedSeqs(scope, { openDatabase }),
    completeFirstNoteVersion: async (completeInput) => {
      const result = server.firstSavedVersion({
        noteId: completeInput.noteId,
        userId,
        editSessionId: completeInput.editSessionId,
        update: completeInput.update,
      });

      if (!result.ok) {
        return {
          ok: false,
          code: result.code as
            | 'NOTE_NOT_READY'
            | 'ACCESS_REVOKED'
            | 'DOCUMENT_SCHEMA_INVALID'
            | 'LEASE_BUSY',
          retryable:
            result.code === 'NOTE_NOT_READY' || result.code === 'SERVICE_UNAVAILABLE',
        };
      }

      const note = server.note(completeInput.noteId);
      await upsertMany(db.driver, [
        {
          id: note.id,
          workspaceId: note.workspaceId,
          type: note.type,
          lifecycle: 'READY',
          noteGeneration: note.noteGeneration,
          version: note.version,
          updatedAt: note.updatedAt,
        },
      ]);
      await acceptFirstNoteVersion(
        {
          noteId: completeInput.noteId,
          generation: note.noteGeneration,
          savedRevision: result.savedRevision,
          seqs: completeInput.seqs,
          stateVectorBase64: result.stateVector,
          draft: true,
        },
        { openDatabase },
      );
      return {
        ok: true,
        lease: result.lease,
        savedRevision: result.savedRevision,
        duplicate: false,
      };
    },
    acquireEditLease: async (leaseInput) =>
      server.acquire(leaseInput.noteId, userId, leaseInput.editSessionId),
    renewEditLease: async (leaseInput) =>
      server.renew(
        leaseInput.noteId,
        userId,
        leaseInput.editSessionId,
        leaseInput.fence,
      ),
    observeEditLease: async ({ noteId: observedId }) => ({
      ok: true,
      observation: server.observe(observedId),
    }),
    releaseEditLease: async (leaseInput) => {
      server.release(leaseInput.noteId, userId, leaseInput.editSessionId, leaseInput.fence);
    },
    timers: timers.timers,
    random: () => 1,
    realtime: {
      open: (openInput) => {
        const statusListeners = new Set<(next: RealtimeStatus) => void>();
        unregisterSink?.();
        unregisterSink = openInput.enabled
          ? server.register({
              clientId: id,
              userId: openInput.userId,
              noteId: openInput.noteId,
              onLeaseState: (observation) =>
                openInput.onLeaseState?.(observation as never),
              onSaveResult: (result) => openInput.onSaveResult?.(result),
              onSavedUpdate: (saved) => openInput.onSavedUpdate?.(saved),
              onAccessRevoked: () => openInput.onAccessRevoked?.(),
              onNoteDeleted: () => openInput.onNoteDeleted?.(),
            })
          : null;

        return {
          userId: openInput.userId,
          noteId: openInput.noteId,
          epoch: openInput.getEpoch(),
          generation: 0,
          getStatus: () => status,
          subscribeStatus: (listener) => {
            statusListeners.add(listener);
            return () => statusListeners.delete(listener);
          },
          statusListenerCount: statusListeners.size,
          sendSave: (batch) => {
            const result = server.save(openInput.noteId, userId, batch);
            queueMicrotask(() => {
              if (result.ok) {
                openInput.onSaveResult?.({
                  requestId: batch.requestId,
                  status: 'SAVED',
                  savedRevision: result.savedRevision,
                  stateVector: result.stateVector,
                });
              } else {
                openInput.onSaveResult?.({
                  requestId: batch.requestId,
                  status: 'REJECTED',
                  error: { code: result.code, fatal: false },
                });
              }
            });
            return true;
          },
        } as ReturnType<NonNullable<NoteSessionDeps['realtime']>['open']>;
      },
      close: () => {
        unregisterSink?.();
        unregisterSink = null;
      },
    },
    ticketProvider: {
      request: async () => ({
        socketUrl: 'wss://realtime.test/v2/realtime',
        noteGeneration: 1,
      }),
    },
    getEpoch: () => 1,
    setOpenNoteId: () => undefined,
    recoverPrincipal: async () => undefined,
  };

  const controller = createNoteSession(deps);

  return {
    id,
    userId,
    db,
    controller,
    timers,
    currentDoc: () => currentDoc,
    view: () => controller.getView(),
    async activate({ noteId: nextNoteId, state, epoch }) {
      if (state !== undefined) sessionState = state;
      await controller.activate({
        userId,
        noteId: nextNoteId,
        epoch: epoch ?? 1,
        sessionState,
      });
    },
    async requestEdit() {
      await controller.requestEdit();
    },
    async finishEdit() {
      await controller.finishEdit();
    },
    editTitle(text: string) {
      const doc = currentDoc;
      if (doc === null) throw new Error('client has no document');
      const before = Y.encodeStateVector(doc);
      const title = doc.getText('title');
      title.insert(title.length, text);
      const update = Y.encodeStateAsUpdate(doc, before);
      const result = controller.readEditorDocument()?.applyMirrorUpdate(update);
      if (result === undefined || !result.applied) {
        throw new Error('local edit was not applied');
      }
    },
    async dispose() {
      controller.dispose();
      await db.close();
    },
  };
}

export { USER_A, USER_B, WORKSPACE_ID };

export interface OutboxView {
  readonly commandId: string;
  readonly entityId: string;
  readonly type: string;
  readonly payloadJson: string;
  readonly state: string;
  readonly attempts: number;
  readonly conflictJson: string | null;
}

/** Подсчёт строк локального outbox (для шагов copy/legacy). */
export async function listOutbox(driver: Db['driver']): Promise<readonly OutboxView[]> {
  const rows = await driver.getAll<{
    command_id: string;
    entity_id: string;
    type: string;
    payload_json: string;
    state: string;
    attempts: number;
    conflict_json: string | null;
  }>('SELECT * FROM outbox ORDER BY rowid ASC');
  return rows.map((row) => ({
    commandId: row.command_id,
    entityId: row.entity_id,
    type: row.type,
    payloadJson: row.payload_json,
    state: row.state,
    attempts: row.attempts,
    conflictJson: row.conflict_json,
  }));
}

export function createTitleDocument(title: string, type: 'TEXT' | 'CHECKLIST' = 'TEXT'): Y.Doc {
  const doc = new Y.Doc();
  const meta = doc.getMap('meta');
  meta.set('schemaVersion', 1);
  meta.set('noteType', type);
  doc.getText('title').insert(0, title);
  return doc;
}
