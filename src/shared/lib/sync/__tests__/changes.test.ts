import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { SyncChange } from '@/shared/api';
import { resetFenceForTests } from '@/shared/lib/content';
import { insertMany, type Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  applyPageInTransaction,
  classifyChange,
  classifyPage,
} from '../changes';
import { PURGE_STEPS } from '../purge';
import { readSyncState } from '../state';
import {
  CHANGED_AT,
  DELETED_AT,
  PURGE_AFTER,
  TEST_USER_ID,
  TEST_WORKSPACE_ID,
  accessRevokedChange,
  membershipUpsertChange,
  noteUpsertChange,
  occurrenceUpsertChange,
  readNoteRow,
  readNoteRows,
  scheduleUpsertChange,
  tableCount,
  tombstoneChange,
  workspaceLifecycleChange,
  workspaceUpsertChange,
} from './pullSupport';

/**
 * Классификация и применение изменений страницы (E6-S4, AC4–AC6).
 *
 * Что доказывается:
 * 1. **Виды.** `NOTE_UPSERT` и `TOMBSTONE` применяются; workspace/membership/
 *    schedule/occurrence считаются и строк не создают; `ACCESS_REVOKED` —
 *    барьер, который исполняется целиком (E6-S5); неизвестный вид —
 *    типизированный `Unsupported`. `default`-ветки, которая молча пропускает
 *    изменение, нет — и это проверяется чтением исходников, а не обещанием.
 * 2. **Проекция.** `raw_json` пишется целиком (неизвестные поля сохранены),
 *    `title` не трогается, version-guard не даёт переписать строку старой версией.
 * 3. **Tombstone.** Жизненный цикл, `deletedAt`/`purgeAfter` внутри `raw_json`,
 *    `updated_at` из изменения; повторное применение не меняет строку; для
 *    неизвестной локально заметки строки не появляется.
 * 4. **Одна транзакция.** Курсор, watermark и поколение пишутся той же
 *    транзакцией, что и изменения, и после них.
 */

let db: Db;

beforeEach(async () => {
  db = await openTestDatabase();
});

afterEach(async () => {
  // Барьер оставляет fence и в памяти процесса: без сброса следующий тест
  // увидел бы отозванный workspace там, где его никто не отзывал.
  resetFenceForTests();
  await db.close();
});

const NOTE_ID = '01JNOTE00000000000000000001';

/** Применяет страницу с разумными по умолчанию полями состояния (AC3). */
async function applyPage(
  changes: readonly SyncChange[],
  overrides: {
    readonly nextCursor?: string;
    readonly watermark?: string;
    readonly authorizationGeneration?: number;
    readonly stoppedWorkspaces?: ReadonlySet<string>;
  } = {},
): Promise<Awaited<ReturnType<typeof applyPageInTransaction>>> {
  return applyPageInTransaction(db.driver, {
    userId: TEST_USER_ID,
    plan: classifyPage(changes),
    nextCursor: overrides.nextCursor ?? 'cursor-1',
    watermark: overrides.watermark ?? 'watermark-1',
    authorizationGeneration: overrides.authorizationGeneration ?? 1,
    stoppedWorkspaces: overrides.stoppedWorkspaces,
  });
}

/** Готовая строка проекции с заголовком, который pull не имеет права менять (AD-26). */
async function seedTitledNote(noteId: string, version = 1): Promise<void> {
  await insertMany(db.driver, [
    {
      id: noteId,
      workspaceId: TEST_WORKSPACE_ID,
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: 1,
      version,
      updatedAt: CHANGED_AT,
      title: 'Заголовок из контентного слоя',
      contentSchemaVersion: 1,
    },
  ]);
}

describe('classifyPage (E6-S4, AC5, AC6)', () => {
  it('deduplicates changeId within the page and keeps the first occurrence order', () => {
    const first = noteUpsertChange({ changeId: 'change-1', noteId: NOTE_ID, version: 1 });
    const repeat = noteUpsertChange({ changeId: 'change-1', noteId: NOTE_ID, version: 9 });
    const second = noteUpsertChange({ changeId: 'change-2', noteId: '01JNOTE2', version: 2 });

    const plan = classifyPage([first, repeat, second]);

    expect(plan.duplicates).toBe(1);
    expect(plan.entries).toHaveLength(2);
    expect(plan.entries.map((entry) => entry.changeId)).toEqual(['change-1', 'change-2']);
    expect(plan.countsByKind).toEqual({ NOTE_UPSERT: 2 });
  });

  it('classifies every contract kind and never maps one onto another', () => {
    expect(
      classifyChange(noteUpsertChange({ changeId: 'c', noteId: NOTE_ID, version: 1 })),
    ).toMatchObject({ kind: 'note-upsert', workspaceId: TEST_WORKSPACE_ID });

    expect(classifyChange(tombstoneChange({ changeId: 'c', noteId: NOTE_ID }))).toMatchObject({
      kind: 'tombstone',
      noteId: NOTE_ID,
      deletedAt: DELETED_AT,
      purgeAfter: PURGE_AFTER,
    });

    // Расписание не имеет локальной таблицы: только счёт.
    expect(
      classifyChange(tombstoneChange({ changeId: 'c', noteId: '01JSCHED', entityType: 'SCHEDULE' })),
    ).toMatchObject({ kind: 'classified', changeKind: 'TOMBSTONE' });

    expect(classifyChange(workspaceUpsertChange({ changeId: 'c' }))).toMatchObject({
      kind: 'classified',
    });
    expect(classifyChange(membershipUpsertChange({ changeId: 'c' }))).toMatchObject({
      kind: 'classified',
    });
    expect(classifyChange(scheduleUpsertChange({ changeId: 'c' }))).toMatchObject({
      kind: 'classified',
    });
    expect(classifyChange(occurrenceUpsertChange({ changeId: 'c' }))).toMatchObject({
      kind: 'classified',
    });
    expect(
      classifyChange(workspaceLifecycleChange({ changeId: 'c', lifecycle: 'READY' })),
    ).toMatchObject({ kind: 'classified' });
    expect(
      classifyChange(workspaceLifecycleChange({ changeId: 'c', lifecycle: 'DELETING' })),
    ).toMatchObject({ kind: 'workspace-stopped', workspaceId: TEST_WORKSPACE_ID });
    expect(
      classifyChange(workspaceLifecycleChange({ changeId: 'c', lifecycle: 'TOMBSTONED' })),
    ).toMatchObject({ kind: 'workspace-stopped' });
    expect(classifyChange(accessRevokedChange({ changeId: 'c' }))).toMatchObject({
      kind: 'barrier',
      workspaceId: TEST_WORKSPACE_ID,
      authorizationGeneration: 2,
      invalidates: ['WORKSPACE'],
    });
  });

  it('returns Unsupported for an unknown kind instead of skipping it', () => {
    const unknown = {
      ...noteUpsertChange({ changeId: 'change-future', noteId: NOTE_ID, version: 1 }),
      kind: 'FUTURE_KIND',
    } as unknown as SyncChange;

    const plan = classifyPage([unknown]);

    expect(plan.unsupported).toMatchObject({
      kind: 'unsupported',
      changeId: 'change-future',
      changeKind: 'FUTURE_KIND',
    });
    expect(plan.entries).toHaveLength(1);
  });

  it('has no default branch that silently skips a change', () => {
    const directory = fileURLToPath(new URL('..', import.meta.url));

    const sources = readdirSync(directory)
      .filter((name) => name.endsWith('.ts'))
      .map((name) => ({ name, text: readFileSync(`${directory}/${name}`, 'utf8') }));

    expect(sources.length).toBeGreaterThan(0);
    for (const source of sources) {
      expect(source.text.includes('default:'), `${source.name} must not have a default:`).toBe(
        false,
      );
    }
  });
});

describe('applyPageInTransaction: одна транзакция (E6-S4, AC3)', () => {
  it('writes changes first and cursor/watermark/generation in the same transaction', async () => {
    const result = await applyPage([
      noteUpsertChange({ changeId: 'change-1', noteId: NOTE_ID, version: 1 }),
    ]);

    expect(result).toMatchObject({ applied: 1, ignored: 0, classified: 0, skipped: 0 });
    expect(await readSyncState(db.driver, TEST_USER_ID)).toEqual({
      cursor: 'cursor-1',
      watermark: 'watermark-1',
      authorizationGeneration: 1,
    });
    expect((await readNoteRow(db, NOTE_ID))?.version).toBe(1);
  });

  it('writes the new generation in the same transaction when it grows (AC7)', async () => {
    await applyPage([noteUpsertChange({ changeId: 'c1', noteId: NOTE_ID, version: 1 })]);

    await applyPage([noteUpsertChange({ changeId: 'c2', noteId: NOTE_ID, version: 2 })], {
      nextCursor: 'cursor-2',
      watermark: 'watermark-2',
      authorizationGeneration: 2,
    });

    expect(await readSyncState(db.driver, TEST_USER_ID)).toEqual({
      cursor: 'cursor-2',
      watermark: 'watermark-2',
      authorizationGeneration: 2,
    });
  });

  it('does not touch yjs tables: pull writes projection and sync_state only', async () => {
    await applyPage([
      noteUpsertChange({ changeId: 'c1', noteId: NOTE_ID, version: 1 }),
      tombstoneChange({ changeId: 'c2', noteId: NOTE_ID }),
      scheduleUpsertChange({ changeId: 'c3' }),
    ]);

    expect(await tableCount(db, 'yjs_snapshot')).toBe(0);
    expect(await tableCount(db, 'yjs_updates')).toBe(0);
    expect(await tableCount(db, 'outbox')).toBe(0);
  });
});

describe('NOTE_UPSERT (E6-S4, AC4)', () => {
  it('stores the whole Note in raw_json, keeps unknown fields and never writes title', async () => {
    await seedTitledNote(NOTE_ID);

    await applyPage([
      noteUpsertChange({
        changeId: 'change-1',
        noteId: NOTE_ID,
        version: 2,
        updatedAt: '2026-11-14T12:00:00.000Z',
        extra: { futureField: { nested: true } },
      }),
    ]);

    const row = await readNoteRow(db, NOTE_ID);

    expect(row?.title).toBe('Заголовок из контентного слоя');
    expect(row?.version).toBe(2);
    expect(row?.updated_at).toBe('2026-11-14T12:00:00.000Z');

    const raw = JSON.parse(row?.raw_json ?? '{}') as Record<string, unknown>;
    expect(raw['futureField']).toEqual({ nested: true });
    expect(raw['contentSchemaVersion']).toBe(1);
    expect(raw['createdBy']).toBe(TEST_USER_ID);
  });

  it('ignores an upsert whose version is not newer than the local one', async () => {
    await seedTitledNote(NOTE_ID, 3);

    const result = await applyPage([
      noteUpsertChange({ changeId: 'older', noteId: NOTE_ID, version: 3 }),
      noteUpsertChange({ changeId: 'much-older', noteId: NOTE_ID, version: 1 }),
    ]);

    // Второе изменение с той же строкой тоже не пишется: версия не выше 3.
    expect(result).toMatchObject({ applied: 0, ignored: 2 });
    expect((await readNoteRow(db, NOTE_ID))?.version).toBe(3);
  });

  it('inserts a row that did not exist yet', async () => {
    const result = await applyPage([
      noteUpsertChange({ changeId: 'change-1', noteId: NOTE_ID, version: 1 }),
    ]);

    expect(result.applied).toBe(1);
    expect((await readNoteRow(db, NOTE_ID))?.lifecycle).toBe('READY');
  });
});

describe('TOMBSTONE (E6-S4, AC4, AC5)', () => {
  it('moves the note to the trash, merges deletedAt/purgeAfter and updates updated_at', async () => {
    await seedTitledNote(NOTE_ID);

    await applyPage([tombstoneChange({ changeId: 'change-1', noteId: NOTE_ID })]);

    const row = await readNoteRow(db, NOTE_ID);

    expect(row?.lifecycle).toBe('TOMBSTONED');
    expect(row?.title).toBe('Заголовок из контентного слоя');
    expect(row?.updated_at).toBe(DELETED_AT);

    const raw = JSON.parse(row?.raw_json ?? '{}') as Record<string, unknown>;
    expect(raw['deletedAt']).toBe(DELETED_AT);
    expect(raw['purgeAfter']).toBe(PURGE_AFTER);
    // Поля заметки не потеряны: `raw_json` — по-прежнему весь `Note`.
    expect(raw['contentSchemaVersion']).toBe(1);
  });

  it('is idempotent: a second application leaves the row byte-identical', async () => {
    await seedTitledNote(NOTE_ID);
    await applyPage([tombstoneChange({ changeId: 'change-1', noteId: NOTE_ID })]);
    const first = await readNoteRow(db, NOTE_ID);

    const result = await applyPage([tombstoneChange({ changeId: 'change-1', noteId: NOTE_ID })]);

    expect(result).toMatchObject({ applied: 0, ignored: 1 });
    expect(await readNoteRow(db, NOTE_ID)).toEqual(first);
  });

  it('does not create a row for a note unknown locally, but the page still applies', async () => {
    const result = await applyPage([
      tombstoneChange({ changeId: 'change-1', noteId: '01JUNKNOWNNOTE00000000000' }),
      noteUpsertChange({ changeId: 'change-2', noteId: NOTE_ID, version: 1 }),
    ]);

    expect(result).toMatchObject({ applied: 1, ignored: 1 });
    expect(await readNoteRows(db)).toHaveLength(1);
    expect(await readNoteRow(db, '01JUNKNOWNNOTE00000000000')).toBeUndefined();

    // Курсор сдвинулся: страница применена, даже если tombstone не нашёл строку.
    expect((await readSyncState(db.driver, TEST_USER_ID)).cursor).toBe('cursor-1');
  });

  it('counts schedule/occurrence tombstones without creating rows', async () => {
    const result = await applyPage([
      tombstoneChange({ changeId: 'c1', noteId: '01JSCHED', entityType: 'SCHEDULE' }),
      tombstoneChange({ changeId: 'c2', noteId: '01JOCC', entityType: 'OCCURRENCE' }),
    ]);

    expect(result).toMatchObject({ applied: 0, classified: 2 });
    expect(await readNoteRows(db)).toHaveLength(0);
  });

  it('keeps an unparsable raw_json as is instead of inventing content', async () => {
    await db.driver.run(
      `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
       VALUES (?, ?, NULL, 'TEXT', 'READY', 1, 4, 'not json', ?)`,
      [NOTE_ID, TEST_WORKSPACE_ID, CHANGED_AT],
    );

    await applyPage([tombstoneChange({ changeId: 'change-1', noteId: NOTE_ID })]);

    const row = await readNoteRow(db, NOTE_ID);
    expect(row?.lifecycle).toBe('TOMBSTONED');
    expect(row?.raw_json).toBe('not json');
  });
});

describe('остановка страницы (E6-S4, AC6)', () => {
  it('executes ACCESS_REVOKED as a full barrier instead of stopping the page (E6-S5)', async () => {
    const page = [
      noteUpsertChange({ changeId: 'change-1', noteId: NOTE_ID, version: 1 }),
      accessRevokedChange({ changeId: 'change-2' }),
    ];

    const result = await applyPage(page, { authorizationGeneration: 2 });

    // Ни одного изменения отозванного workspace: fence стоит до применения (AC1).
    expect(result).toMatchObject({ applied: 0, fenced: 1 });
    expect(result.purges).toHaveLength(1);
    expect(result.purges[0]).toMatchObject({
      workspaceId: TEST_WORKSPACE_ID,
      authorizationGeneration: 2,
      trace: [...PURGE_STEPS],
    });

    expect(await readNoteRows(db)).toHaveLength(0);
    expect(await readSyncState(db.driver, TEST_USER_ID)).toMatchObject({
      cursor: 'cursor-1',
      authorizationGeneration: 2,
    });
    expect(await tableCount(db, 'access_revocations')).toBe(1);
  });

  it('stops the whole page on an unknown kind without applying earlier changes', async () => {
    const unknown = {
      ...noteUpsertChange({ changeId: 'change-2', noteId: NOTE_ID, version: 1 }),
      kind: 'FUTURE_KIND',
    } as unknown as SyncChange;

    await expect(
      applyPage([noteUpsertChange({ changeId: 'change-1', noteId: NOTE_ID, version: 1 }), unknown]),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_CHANGE_KIND' });

    expect(await readNoteRows(db)).toHaveLength(0);
    expect(await readSyncState(db.driver, TEST_USER_ID)).toMatchObject({ cursor: null });
  });

  it('skips changes of a stopped workspace without purging its data', async () => {
    await seedTitledNote(NOTE_ID);

    const result = await applyPage([
      workspaceLifecycleChange({ changeId: 'c1', lifecycle: 'DELETING' }),
      noteUpsertChange({ changeId: 'c2', noteId: NOTE_ID, version: 5, updatedAt: DELETED_AT }),
    ]);

    expect(result).toMatchObject({ classified: 1, skipped: 1, applied: 0 });
    expect(result.stoppedWorkspaces).toEqual([TEST_WORKSPACE_ID]);

    // Данные не чистятся: это `WORKSPACE_LIFECYCLE`, а не `ACCESS_REVOKED`.
    expect((await readNoteRow(db, NOTE_ID))?.version).toBe(1);
    expect((await readNoteRow(db, NOTE_ID))?.updated_at).toBe(CHANGED_AT);
  });

  it('applies nothing from a workspace stopped by an earlier page', async () => {
    const stopped = new Set([TEST_WORKSPACE_ID]);

    const result = await applyPage(
      [noteUpsertChange({ changeId: 'c1', noteId: NOTE_ID, version: 1 })],
      { stoppedWorkspaces: stopped },
    );

    expect(result).toMatchObject({ applied: 0, skipped: 1 });
    expect(await readNoteRows(db)).toHaveLength(0);
  });

  it('skips a tombstone of a stopped workspace too', async () => {
    await seedTitledNote(NOTE_ID);

    const result = await applyPage(
      [tombstoneChange({ changeId: 'c1', noteId: NOTE_ID })],
      { stoppedWorkspaces: new Set([TEST_WORKSPACE_ID]) },
    );

    expect(result).toMatchObject({ applied: 0, skipped: 1 });
    expect((await readNoteRow(db, NOTE_ID))?.lifecycle).toBe('READY');
  });
});
