/**
 * Сквозной двухклиентский сценарий Epic 11 (E11-S8, AC4).
 *
 * Два независимых клиента с собственными SQLite/Y.Doc/noteSession и общий fake
 * v2-сервер. Проверяются: view-first, явный lease, busy/гонка, автосохранение и
 * сохранённая версия у наблюдателя, Done/release, офлайн-черновик и копия при
 * конфликте, барьер новой заметки, удаление занятой, отзыв доступа и контекст
 * права. Миграция 1.1.0 проверяется отдельным тестом S7 (legacyMigration.test).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { openNoteDocument, readNoteDraft } from '@/shared/lib/content';
import { writeSnapshot } from '@/shared/lib/content/snapshot/snapshotRepository';
import { createNote, getActiveEditContext, resetActiveEditContexts } from '@/shared/lib/sync';
import { writeSavedRevision } from '@/shared/lib/storage';
import {
  USER_A,
  USER_B,
  WORKSPACE_ID,
  FakeV2Server,
  createEpic11Client,
  createTitleDocument,
  flush,
  listOutbox,
  type Epic11Client,
} from './support';

const NOTE_ID = '01JNOTE0000000000000000001';
const NEW_NOTE_ID = '01JNOTE0000000000000000002';

let clients: Epic11Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) {
    try {
      await client.dispose();
    } catch {
      // уже закрыт
    }
  }
});

beforeEach(() => {
  resetActiveEditContexts();
});

async function pump(...targets: readonly Epic11Client[]): Promise<void> {
  for (let round = 0; round < 6; round += 1) {
    await flush();
    for (const client of targets) await client.controller.settle();
  }
  await flush();
}

async function setupReady(noteId = NOTE_ID) {
  const server = new FakeV2Server();
  server.addNote({ id: noteId, doc: createTitleDocument('Server'), savedRevision: 1 });
  const a = await createEpic11Client({ id: `A-${noteId}`, userId: USER_A, server, noteId });
  const b = await createEpic11Client({ id: `B-${noteId}`, userId: USER_B, server, noteId });
  clients.push(a, b);
  await a.activate({ noteId });
  await b.activate({ noteId });
  await pump(a, b);
  return { server, a, b };
}

describe('E11-S8: два клиента на общем v2-сервере (AC4)', () => {
  it('view-first, explicit lease, saved-only observer, Done release, busy delete', async () => {
    const { server, a, b } = await setupReady();

    // 1. Оба открываются в просмотре последней сохранённой версии.
    expect(a.view().edit.mode).toBe('view');
    expect(b.view().edit.mode).toBe('view');
    expect(a.view().title).toBe('Server');
    expect(b.view().title).toBe('Server');

    // 2. A явно входит в редактирование; B получает busy и не может писать.
    await a.requestEdit();
    await pump(a, b);
    expect(a.view().edit.mode).toBe('editing');
    expect(a.view().edit.grant).not.toBeNull();

    await b.requestEdit();
    await pump(b);
    expect(b.view().edit.mode).toBe('view');
    expect(b.view().edit.observation.state).toBe('busy');
    expect(b.view().edit.grant).toBeNull();
    // busy — disabled с причиной; локальный повторный Edit ничего не резервирует.
    const observation = b.view().edit.observation;
    expect(observation.state).toBe('busy');
    if (observation.state === 'busy') {
      expect(observation.holder?.holderUserId).toBe(USER_A);
    }

    // A правит и автосохраняет; B видит только сохранённое без перезахода.
    a.editTitle(' A');
    await pump(a);
    expect(a.view().edit.saveStatus).toBe('unsaved');
    expect(a.timers.run(1000)).toBe(true);
    await pump(a, b);
    expect(a.view().edit.saveStatus).toBe('saved');
    expect(a.view().edit.savedRevision).toBe(2);
    expect(server.note(NOTE_ID).savedRevision).toBe(2);
    expect(b.view().title).toBe('Server A');

    // B не может сохранить без права: сервер отвечает типизированно.
    expect(
      server.save(NOTE_ID, USER_B, {
        editSessionId: 'not-held',
        fence: 1,
        baseSavedRevision: 2,
        requestId: 'forged',
        update: 'AQEC',
      }),
    ).toEqual({ ok: false, code: 'LEASE_NOT_HELD' });

    // 8. Удаление занятой заметки — NOTE_BUSY; строка остаётся.
    expect(server.deleteNote(NOTE_ID)).toEqual({ ok: false, code: 'NOTE_BUSY' });
    expect(server.note(NOTE_ID).lifecycle).toBe('READY');

    // 3. A завершает Done (flush+release); B получает FREE и входит без перезахода.
    expect(a.timers.run(10000)).toBe(true);
    await pump(a);
    await a.finishEdit();
    await pump(a, b);
    expect(server.note(NOTE_ID).lease).toBeNull();
    expect(b.view().edit.observation.state).toBe('free');

    await b.requestEdit();
    await pump(b);
    expect(b.view().edit.mode).toBe('editing');
    expect(b.view().edit.grant?.holderUserId).toBe(USER_B);
  });

  it('race acquires one winner; heartbeat renews without changing fence; stale fence cannot write', async () => {
    const { server, a, b } = await setupReady();

    await Promise.all([a.requestEdit(), b.requestEdit()]);
    await pump(a, b);

    const aEditing = a.view().edit.mode === 'editing';
    const bEditing = b.view().edit.mode === 'editing';
    expect(aEditing !== bEditing).toBe(true);

    const winner = aEditing ? a : b;
    const loser = aEditing ? b : a;
    expect(winner.view().edit.mode).toBe('editing');
    expect(loser.view().edit.mode).toBe('view');
    expect(loser.view().edit.grant).toBeNull();
    // Проигравший видит занятость (серверный holder), ввод не включён.
    expect(loser.view().edit.observation.state).toBe('busy');
    expect(server.stats.acquisitionRequests).toBeLessThanOrEqual(2);

    const lease = server.note(NOTE_ID).lease;
    if (lease === null) throw new Error('lease was not granted');
    const fenceBefore = lease.fence;

    // Heartbeat: renew сохраняет тот же fence и право.
    expect(winner.timers.run(10000)).toBe(true);
    await pump(winner);
    expect(server.note(NOTE_ID).lease?.fence).toBe(fenceBefore);
    expect(server.note(NOTE_ID).lease?.holderUserId).toBe(winner.userId);

    // Передача/истечение: старый fence не пишет.
    const grant = winner.view().edit.grant;
    if (grant === null) throw new Error('grant is missing');
    server.expireLease(NOTE_ID);
    await pump(winner, loser);
    const renewed = server.acquire(NOTE_ID, winner.userId, grant.editSessionId);
    expect(renewed.ok).toBe(true);
    if (!renewed.ok) return;
    expect(renewed.lease.fence).toBeGreaterThan(grant.fence);

    const oldFenceSave = server.save(NOTE_ID, winner.userId, {
      editSessionId: grant.editSessionId,
      fence: grant.fence,
      baseSavedRevision: 1,
      requestId: 'old-fence',
      update: 'AQEC',
    });
    expect(oldFenceSave).toEqual({ ok: false, code: 'LEASE_STALE_FENCE' });
    expect(server.note(NOTE_ID).savedRevision).toBe(1);

    // Истёкшее право не оживает от heartbeat-тика старого клиента.
    winner.timers.run(10000);
    await pump(winner);
    expect(server.note(NOTE_ID).lease?.fence).toBe(renewed.lease.fence);
  });

  it('offline edit is an explicit draft and applies on reconnect only to the matching base', async () => {
    const server = new FakeV2Server();
    server.addNote({ id: NOTE_ID, doc: createTitleDocument('Server'), savedRevision: 1 });
    const b = await createEpic11Client({
      id: 'B-offline',
      userId: USER_B,
      server,
      noteId: NOTE_ID,
      sessionState: 'DEGRADED',
    });
    clients.push(b);
    await b.activate({ noteId: NOTE_ID });
    await pump(b);

    await b.requestEdit();
    await pump(b);
    expect(b.view().edit.mode).toBe('draft');
    expect(b.view().edit.draftOrigin).toBe('offline');
    expect(b.view().edit.saveStatus).toBe('draft');

    b.editTitle(' B');
    await pump(b);
    expect(b.view().edit.saveStatus).toBe('draft');
    expect(server.stats.saveRequests).toBe(0);

    // Связь вернулась: acquire + совпавшая база → один save-пакет.
    await b.activate({ noteId: NOTE_ID, state: 'AUTHENTICATED' });
    await pump(b);
    expect(b.view().edit.mode).toBe('editing');
    expect(b.view().edit.saveStatus).toBe('saved');
    expect(b.view().edit.savedRevision).toBe(2);
    expect(server.note(NOTE_ID).savedRevision).toBe(2);
    expect(server.note(NOTE_ID).doc.getText('title').toString()).toBe('Server B');
    expect(await readNoteDraft(b.db.driver, { noteId: NOTE_ID, generation: 1 })).toBeNull();
  });

  it('base mismatch creates an ordinary copy, notifies, and the original shows the server version', async () => {
    const server = new FakeV2Server();
    server.addNote({ id: NOTE_ID, doc: createTitleDocument('Server'), savedRevision: 1 });
    const b = await createEpic11Client({
      id: 'B-conflict',
      userId: USER_B,
      server,
      noteId: NOTE_ID,
    });
    const a = await createEpic11Client({
      id: 'A-conflict',
      userId: USER_A,
      server,
      noteId: NOTE_ID,
    });
    clients.push(a, b);
    await a.activate({ noteId: NOTE_ID });
    await b.activate({ noteId: NOTE_ID });
    await pump(a, b);

    // B уходит в офлайн-черновик от базы 1.
    await b.activate({ noteId: NOTE_ID, state: 'DEGRADED' });
    await b.requestEdit();
    await pump(b);
    b.editTitle(' B');
    await pump(b);
    expect(b.view().edit.mode).toBe('draft');

    // A в это время сохраняет версию 2 на сервере.
    await a.requestEdit();
    await pump(a);
    a.editTitle(' A');
    await pump(a);
    expect(a.timers.run(1000)).toBe(true);
    await pump(a);
    expect(server.note(NOTE_ID).savedRevision).toBe(2);

    // A завершает редакцию и освобождает право — конфликт B будет именно по базе.
    await a.finishEdit();
    await pump(a);
    expect(server.note(NOTE_ID).lease).toBeNull();

    // B возвращается: база 1 ≠ сохранённая 2 → копия, оригинал не перезаписан.
    await b.activate({ noteId: NOTE_ID, state: 'AUTHENTICATED' });
    await pump(b);

    const view = b.view();
    expect(view.edit.mode).toBe('view');
    expect(view.edit.reason).toBe('SAVED_REVISION_CONFLICT');
    expect(view.edit.copyNoteId).not.toBeNull();
    expect(server.note(NOTE_ID).savedRevision).toBe(2);
    // Оригинал на сервере не содержит локальный B.
    expect(server.note(NOTE_ID).doc.getText('title').toString()).toBe('Server A');

    const copyNoteId = view.edit.copyNoteId;
    if (copyNoteId === null) throw new Error('copy id is missing');
    const outbox = await listOutbox(b.db.driver);
    expect(outbox.some((row) => row.type === 'CREATE_NOTE' && row.entityId === copyNoteId)).toBe(
      true,
    );

    const copy = await openNoteDocument(
      { noteId: copyNoteId, generation: 1, noteType: 'TEXT', includeUnpublished: true },
      { openDatabase: async () => b.db },
    );
    expect(copy.doc.getText('title').toString()).toBe('Server B');
    copy.doc.destroy();

    // Сохранённая версия сервера приходит наблюдателю (pull/bootstrap):
    // оригинал показывает её, а не локальный черновик B. Живая замена документа
    // по reloadDocument проверена в noteSession.test.ts (S7); здесь — durable
    // сохранённая версия и копия.
    await writeSnapshot(b.db.driver, {
      noteId: NOTE_ID,
      generation: 1,
      state: Y.encodeStateAsUpdate(server.note(NOTE_ID).doc),
      appliedSeq: 0,
      etag: null,
      lastUsedAt: 2,
    });
    await writeSavedRevision(b.db.driver, {
      noteId: NOTE_ID,
      generation: 1,
      savedRevision: server.note(NOTE_ID).savedRevision,
    });

    const savedOriginal = await openNoteDocument(
      { noteId: NOTE_ID, generation: 1, noteType: 'TEXT', includeUnpublished: false },
      { openDatabase: async () => b.db },
    );
    expect(savedOriginal.doc.getText('title').toString()).toBe('Server A');
    savedOriginal.doc.destroy();
    expect(b.view().edit.copyNoteId).toBe(copyNoteId);
  });

  it('new note is CREATING and invisible until first-saved-version; then creator lease and release', async () => {
    const server = new FakeV2Server();
    server.applyCreateNote(NEW_NOTE_ID, 'TEXT');
    const a = await createEpic11Client({
      id: 'A-new',
      userId: USER_A,
      server,
      noteId: NEW_NOTE_ID,
      seedProjection: false,
    });
    clients.push(a);

    // Локальный черновик новой заметки: первичный снапшот + CREATE_NOTE.
    await createNote(a.db.driver, { workspaceId: WORKSPACE_ID, noteId: NEW_NOTE_ID });
    await a.activate({ noteId: NEW_NOTE_ID });
    await pump(a);
    expect(a.view().edit.mode).toBe('draft');
    expect(a.view().edit.draftOrigin).toBe('creator');

    // До первой версии другие не видят/не занимают/не удаляют.
    expect(server.note(NEW_NOTE_ID).lifecycle).toBe('CREATING');
    expect(server.acquire(NEW_NOTE_ID, USER_B, 'other')).toEqual({
      ok: false,
      code: 'NOTE_NOT_READY',
    });
    expect(server.deleteNote(NEW_NOTE_ID)).toEqual({ ok: false, code: 'NOTE_NOT_READY' });

    a.editTitle('New');
    await pump(a);
    expect(a.timers.run(1000)).toBe(true);
    await pump(a);
    await pump(a);

    expect(server.note(NEW_NOTE_ID).lifecycle).toBe('READY');
    expect(server.note(NEW_NOTE_ID).savedRevision).toBe(1);
    expect(a.view().edit.mode).toBe('editing');
    expect(a.view().edit.grant?.holderUserId).toBe(USER_A);

    // Пока создатель держит право, другой получает busy.
    expect(server.acquire(NEW_NOTE_ID, USER_B, 'other')).toMatchObject({
      ok: false,
      code: 'LEASE_BUSY',
    });

    // Создатель завершает — другой может редактировать без перезахода.
    await a.finishEdit();
    await pump(a);
    expect(server.note(NEW_NOTE_ID).lease).toBeNull();

    const b = await createEpic11Client({
      id: 'B-new',
      userId: USER_B,
      server,
      noteId: NEW_NOTE_ID,
    });
    clients.push(b);
    await b.activate({ noteId: NEW_NOTE_ID });
    await pump(b);
    expect(b.view().phase).toBe('ready');
    await b.requestEdit();
    await pump(b);
    expect(b.view().edit.mode).toBe('editing');
  });

  it('access revocation invalidates the lease and follows the AD-32 barrier', async () => {
    const { server, a } = await setupReady();

    await a.requestEdit();
    await pump(a);
    const grant = a.view().edit.grant;
    if (grant === null) throw new Error('grant is missing');

    server.revokeAccess(NOTE_ID);
    await pump(a);

    const view = a.view();
    expect(view.accessRevoked).toBe(true);
    expect(view.edit.mode).toBe('view');
    expect(view.edit.grant).toBeNull();
    expect(view.edit.technicalReadOnly).toBe(true);
    expect(view.connection).toBe('read-only');

    expect(server.acquire(NOTE_ID, USER_A, 'again')).toEqual({
      ok: false,
      code: 'ACCESS_REVOKED',
    });
    expect(
      server.save(NOTE_ID, USER_A, {
        editSessionId: grant.editSessionId,
        fence: grant.fence,
        baseSavedRevision: 1,
        requestId: 'revoked',
        update: 'AQEC',
      }),
    ).toEqual({ ok: false, code: 'ACCESS_REVOKED' });
  });

  it('checklist/schedule edit context is registered only for the lease holder', async () => {
    const server = new FakeV2Server();
    server.addNote({
      id: NOTE_ID,
      type: 'CHECKLIST',
      doc: createTitleDocument('List', 'CHECKLIST'),
      savedRevision: 1,
    });
    const a = await createEpic11Client({
      id: 'A-context',
      userId: USER_A,
      server,
      noteId: NOTE_ID,
    });
    clients.push(a);
    await a.activate({ noteId: NOTE_ID });
    await pump(a);

    expect(getActiveEditContext(NOTE_ID)).toBeUndefined();
    await a.requestEdit();
    await pump(a);
    const grant = a.view().edit.grant;
    if (grant === null) throw new Error('grant is missing');
    expect(getActiveEditContext(NOTE_ID)).toEqual({
      noteId: NOTE_ID,
      editSessionId: grant.editSessionId,
      fence: grant.fence,
    });

    await a.finishEdit();
    await pump(a);
    expect(getActiveEditContext(NOTE_ID)).toBeUndefined();
  });

  it('legacy migration of 1.1.0 local data is covered by the S7 seed test', async () => {
    // Маркер/ссылка: миграция seed-базы 1.1.0 не делает сети и сохраняет данные;
    // подробное доказательство — legacyMigration.test.ts (E11-S7 AC4).
    const outbox = await listOutbox((await setupReady()).a.db.driver);
    expect(outbox).toEqual([]);
  });
});
