import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { COPY } from '@/shared/config';

import {
  INITIAL_EDIT_SESSION_STATE,
  applyCopyResolved,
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
} from '../editSessionState';

const LEASE = {
  editSessionId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y1',
  fence: 2,
  expiresAt: '2026-12-16T00:00:30.000Z',
  holderUserId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y3',
  noteGeneration: 1,
  workspaceAuthorizationEpoch: 1,
  acquiredAt: '2026-12-16T00:00:00.000Z',
};

const BUSY_OTHER = {
  state: 'BUSY',
  lease: {
    holderUserId: 'other-user',
    editSessionId: 'other-session',
    expiresAt: '2026-12-16T00:00:30.000Z',
    fence: 4,
    noteGeneration: 1,
    workspaceAuthorizationEpoch: 1,
  },
  savedRevision: 1,
  noteGeneration: 1,
};

describe('editSessionState: modes and authority (E11-S1, AC6)', () => {
  it('starts in view with no input and an enabled edit action', () => {
    const state = INITIAL_EDIT_SESSION_STATE;

    expect(state.mode).toBe('view');
    expect(canEdit(state)).toBe(true);
    expect(canInput(state)).toBe(false);
    expect(canPublish(state)).toBe(false);
    expect(editAction(state)).toMatchObject({
      kind: 'edit',
      copyKey: 'noteView.edit',
      testId: 'note-view-edit',
      enabled: true,
    });
  });

  it('requesting edit disables input until a server grant arrives', () => {
    const requesting = requestEdit(INITIAL_EDIT_SESSION_STATE);

    expect(requesting.mode).toBe('requesting');
    expect(canEdit(requesting)).toBe(false);
    expect(canInput(requesting)).toBe(false);
    expect(editAction(requesting)).toMatchObject({
      kind: 'pending',
      testId: 'note-view-edit',
      enabled: false,
      copyKey: 'noteView.requestingEdit',
    });
  });

  it('a confirmed grant is the only way into editing', () => {
    const editing = applyLeaseGrant(requestEdit(INITIAL_EDIT_SESSION_STATE), LEASE);

    expect(editing.mode).toBe('editing');
    expect(editing.grant).toMatchObject({
      editSessionId: LEASE.editSessionId,
      fence: LEASE.fence,
      holderUserId: LEASE.holderUserId,
    });
    expect(canInput(editing)).toBe(true);
    expect(canPublish(editing)).toBe(true);
    expect(editAction(editing)).toMatchObject({
      kind: 'done',
      testId: 'note-view-done',
      copyKey: 'noteView.done',
      enabled: true,
    });
  });

  it('a FREE observation never grants input on its own', () => {
    const state = applyLeaseObservation(INITIAL_EDIT_SESSION_STATE, {
      state: 'FREE',
      lease: null,
      savedRevision: 3,
      noteGeneration: 1,
    });

    expect(state.mode).toBe('view');
    expect(state.observation.state).toBe('free');
    expect(state.savedRevision).toBe(3);
    expect(canInput(state)).toBe(false);
    expect(canPublish(state)).toBe(false);
  });

  it('a BUSY observation disables Edit with an accessible reason', () => {
    const state = applyLeaseObservation(INITIAL_EDIT_SESSION_STATE, BUSY_OTHER);

    expect(state.observation.state).toBe('busy');
    expect(canEdit(state)).toBe(false);
    expect(state.reason).toBeNull();
    expect(busyReason(state)).toEqual({
      kind: 'other-user',
      copyKey: 'noteView.busyBy',
      who: 'other-user',
      testId: 'note-view-edit-busy',
    });
    expect(editAction(state)).toMatchObject({
      kind: 'edit',
      testId: 'note-view-edit',
      enabled: false,
      disabledReason: { copyKey: 'noteView.busyBy', who: 'other-user' },
    });
  });

  it('the same account on another device maps to busyAnotherDevice', () => {
    const own = setOwnUserId(INITIAL_EDIT_SESSION_STATE, 'other-user');
    const state = applyLeaseObservation(own, BUSY_OTHER);

    expect(busyReason(state)).toEqual({
      kind: 'another-device',
      copyKey: 'noteView.busyAnotherDevice',
      who: null,
      testId: 'note-view-edit-busy',
    });
    expect(editAction(state)?.disabledReason).toEqual({
      copyKey: 'noteView.busyAnotherDevice',
    });
  });

  it('a refused acquire is typed and marks race-lost without enabling input', () => {
    const state = refuseEdit(requestEdit(INITIAL_EDIT_SESSION_STATE), 'LEASE_BUSY');

    expect(state.mode).toBe('view');
    expect(state.reason).toBe('LEASE_BUSY');
    expect(state.raceLost).toBe(true);
    expect(canInput(state)).toBe(false);
  });

  it('an observation without our grant ends editing immediately', () => {
    const editing = applyLeaseGrant(INITIAL_EDIT_SESSION_STATE, LEASE);
    const lost = applyLeaseObservation(editing, BUSY_OTHER);

    expect(lost.mode).toBe('view');
    expect(lost.grant).toBeNull();
    expect(lost.reason).toBe('LEASE_BUSY');
    expect(canInput(lost)).toBe(false);
    expect(canPublish(lost)).toBe(false);
    expect(lost.saveStatus).toBe('unsaved');
  });

  it('a saved-revision conflict and lease loss require a copy', () => {
    expect(needsCopy(leaseLost(createEditSessionState(), 'LEASE_EXPIRED'))).toBe(true);
    expect(
      needsCopy(leaseLost(createEditSessionState(), 'SAVED_REVISION_CONFLICT')),
    ).toBe(true);

    const conflict = leaseLost(createEditSessionState(), 'SAVED_REVISION_CONFLICT');
    expect(conflict.reason).toBe('SAVED_REVISION_CONFLICT');
    expect(canEdit(conflict)).toBe(false);
    expect(needsCopy(conflict)).toBe(true);
  });

  it('a technical failure reason blocks Edit without claiming read-only mode change', () => {
    const state = refuseEdit(requestEdit(createEditSessionState()), 'UPGRADE_REQUIRED');

    expect(state.mode).toBe('view');
    expect(state.reason).toBe('UPGRADE_REQUIRED');
    expect(canEdit(state)).toBe(false);
    expect(state.technicalReadOnly).toBe(false);
  });

  it('a lease loss is visible, ends input, and allows a later explicit Edit', () => {
    const editing = applyLeaseGrant(createEditSessionState(), LEASE);
    const lost = leaseLost(editing, 'LEASE_EXPIRED');

    expect(lost.mode).toBe('view');
    expect(lost.grant).toBeNull();
    expect(canInput(lost)).toBe(false);
    expect(canPublish(lost)).toBe(false);
    expect(canEdit(lost)).toBe(true);

    const presentation = describeEditSessionPresentation(lost);
    expect(presentation.refusalText).toContain('LEASE_EXPIRED');
    expect(presentation.action).toMatchObject({ testId: 'note-view-edit', enabled: true });
  });
});

describe('editSessionState: draft and saved version', () => {
  it('draft allows input but never publication', () => {
    const draft = enterOfflineDraft(createEditSessionState());

    expect(draft.mode).toBe('draft');
    expect(draft.grant).toBeNull();
    expect(draft.saveStatus).toBe('draft');
    expect(canInput(draft)).toBe(true);
    expect(canPublish(draft)).toBe(false);
    expect(canEdit(draft)).toBe(true);
  });

  it('status and savedRevision are set from server facts only', () => {
    const state = applySavedRevision(
      applySaveStatus(createEditSessionState(), 'saving'),
      7,
    );

    expect(state.saveStatus).toBe('saving');
    expect(state.savedRevision).toBe(7);
  });

  it('finish returns to view with a free observation', () => {
    const editing = applyLeaseGrant(INITIAL_EDIT_SESSION_STATE, LEASE);
    const done = finishEditing(editing);

    expect(done.mode).toBe('view');
    expect(done.grant).toBeNull();
    expect(done.saveStatus).toBe('saved');
    expect(done.observation).toEqual({ state: 'free' });
  });

  it('technical read-only has no Edit action at all and is not an editing mode', () => {
    const readOnly = markTechnicalReadOnly(createEditSessionState());

    expect(readOnly.mode).toBe('view');
    expect(readOnly.technicalReadOnly).toBe(true);
    expect(editAction(readOnly)).toBeNull();
    expect(canEdit(readOnly)).toBe(false);
    expect(canInput(readOnly)).toBe(false);
  });
});

describe('editSessionState purity and boundaries (AC6)', () => {
  const source = readFileSync(
    fileURLToPath(new URL('../editSessionState.ts', import.meta.url)),
    'utf8',
  );

  it('does not use local clocks or timers to decide authority', () => {
    const code = source
      .split(/\r?\n/)
      .filter((line) => !line.trimStart().startsWith('*') && !line.trimStart().startsWith('//'))
      .join('\n');

    expect(code).not.toContain('Date.now');
    expect(code).not.toContain('setTimeout');
    expect(code).not.toContain('setInterval');
    expect(code).not.toContain('new Date');
  });

  it('does not import realtime, sync, storage or content and knows nothing of awareness', () => {
    expect(source).not.toMatch(/from ['"]@?\/?shared\/lib\/(realtime|sync|storage|content)/);
    expect(source).not.toMatch(/from ['"].*(realtime|sync|storage|content)/);
    expect(source.toLowerCase()).not.toContain('awareness');
    expect(source.toLowerCase()).not.toContain('peercount');
  });
});

describe('E11-S4: save status presentation', () => {
  it('maps every save state to COPY text and the UX testID', () => {
    const editing = createEditSessionState({ mode: 'editing', grant: LEASE });

    expect(describeSaveStatus(applySaveStatus(editing, 'saving'))).toEqual({
      text: 'Saving…',
      testId: 'note-view-save-saving',
      tone: 'muted',
    });
    expect(describeSaveStatus(applySaveStatus(editing, 'saved'))).toEqual({
      text: 'Saved',
      testId: 'note-view-save-saved',
      tone: 'muted',
    });
    expect(describeSaveStatus(applySaveStatus(editing, 'unsaved'))).toEqual({
      text: 'Not saved',
      testId: 'note-view-save-unsaved',
      tone: 'muted',
    });
    expect(describeSaveStatus(applySaveStatus(editing, 'draft'))).toEqual({
      text: 'Draft on this device',
      testId: 'note-view-save-draft',
      tone: 'muted',
    });
    expect(describeSaveStatus(applySaveStatus(editing, 'failed', 'SERVICE_UNAVAILABLE'))).toEqual({
      text: 'Not saved — your changes are still on this device',
      testId: 'note-view-save-failed',
      tone: 'danger',
    });
  });

  it('hides Saved in the ordinary view and exposes the save status in presentation', () => {
    const view = createEditSessionState({ mode: 'view', saveStatus: 'saved' });

    expect(describeSaveStatus(view)).toBeNull();
    expect(describeEditSessionPresentation(view).saveStatus).toBeNull();

    const failed = createEditSessionState({
      mode: 'view',
      saveStatus: 'failed',
      reason: 'SAVED_REVISION_CONFLICT',
    });
    expect(describeEditSessionPresentation(failed).saveStatus?.testId).toBe(
      'note-view-save-failed',
    );
  });

  it('refuses a save failure reason for entry but does not claim Saved', () => {
    const editing = applySaveStatus(
      createEditSessionState({ mode: 'editing', grant: LEASE }),
      'failed',
      'DOCUMENT_SCHEMA_INVALID',
    );

    expect(editing.reason).toBe('DOCUMENT_SCHEMA_INVALID');
    expect(editing.saveStatus).toBe('failed');
    expect(canInput(editing)).toBe(true);
  });

  it('presents the explicit offline draft warning and Draft on this device status (E11-S7)', () => {
    const draft = enterOfflineDraft(createEditSessionState());
    const presentation = describeEditSessionPresentation(draft);

    expect(draft.mode).toBe('draft');
    expect(draft.draftOrigin).toBe('offline');
    expect(presentation.offlineDraftText).toBe(COPY.noteView.offlineDraft);
    expect(presentation.saveStatus).toEqual({
      text: COPY.noteView.save.draft,
      testId: 'note-view-save-draft',
      tone: 'muted',
    });
    expect(presentation.interactive).toBe(true);
  });

  it('presents the copy notice with Open copy and allows a new explicit Edit afterwards', () => {
    const editing = applyLeaseGrant(createEditSessionState(), LEASE);
    const leaseCopy = applyCopyResolved(editing, 'LEASE_BUSY', 'COPY-1');
    const leasePresentation = describeEditSessionPresentation(leaseCopy);

    expect(leaseCopy.mode).toBe('view');
    expect(leaseCopy.grant).toBeNull();
    expect(leaseCopy.reason).toBe('LEASE_BUSY');
    expect(leaseCopy.copyNoteId).toBe('COPY-1');
    expect(leasePresentation.leaseLostText).toBe(COPY.noteView.leaseLost);
    expect(leasePresentation.versionConflictText).toBeNull();
    expect(leasePresentation.refusalText).toBeNull();
    expect(leasePresentation.openCopy).toEqual({
      label: COPY.noteView.openCopy,
      testId: 'note-view-open-copy',
    });
    // Пока сервер всё ещё занят, «Редактировать» остаётся disabled; после
    // серверного FREE действие снова доступно без перезахода.
    expect(canEdit(leaseCopy)).toBe(false);
    const freed = applyLeaseObservation(leaseCopy, {
      state: 'FREE',
      lease: null,
      savedRevision: 2,
      noteGeneration: 1,
    });
    expect(canEdit(freed)).toBe(true);

    const conflictCopy = applyCopyResolved(
      editing,
      'SAVED_REVISION_CONFLICT',
      'COPY-2',
    );
    const conflictPresentation = describeEditSessionPresentation(conflictCopy);

    expect(conflictCopy.copyNoteId).toBe('COPY-2');
    expect(conflictPresentation.versionConflictText).toBe(COPY.noteView.versionConflict);
    expect(conflictPresentation.leaseLostText).toBeNull();
    expect(conflictPresentation.openCopy?.testId).toBe('note-view-open-copy');
    expect(canEdit(conflictCopy)).toBe(true);

    // Уведомление о копии остаётся до «Open copy»/ухода с экрана (AC3):
    // новый явный Edit не стирает его, а снова ждёт сервер.
    const requesting = requestEdit(conflictCopy);
    expect(requesting.mode).toBe('requesting');
    expect(requesting.copyNoteId).toBe('COPY-2');
    expect(requesting.copyKind).toBe('version');
  });
});