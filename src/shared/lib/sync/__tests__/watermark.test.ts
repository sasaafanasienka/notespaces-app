import { afterEach, describe, expect, it } from 'vitest';

import { PullError } from '../pull';
import {
  TEST_PULL_ORIGIN,
  noteUpsertChange,
  openPullFixture,
  problemStep,
  pullPage,
  pullResponse,
  readNoteRows,
  readSyncStateRows,
  type PullFixture,
} from './pullSupport';

/**
 * Initial snapshot: один `watermark` на весь снапшот (E6-S4, AC2).
 *
 * Что доказывается:
 * 1. **Стабильность.** Пока `snapshot: true`, страницы несут тот же `watermark`, и
 *    он сохраняется; завершение — только `snapshot: true` и `hasMore: false`.
 * 2. **Смена.** Другой `watermark` — это не продолжение старого снапшота: курсор и
 *    `watermark` отбрасываются одной транзакцией, initial sync начинается заново с
 *    запроса без курсора, а повторная смена завершает прогон (без вечного цикла).
 * 3. **Первый запрос.** `snapshot: false` без курсора — `INVALID_SYNC_PAGE`: полный
 *    снапшот не может начинаться с продолжения.
 * 4. **Возобновление.** С существующим курсором initial snapshot не начинается:
 *    pull идёт с курсора даже при `snapshot: true`, а инкрементальные страницы
 *    вправе нести разные `watermark` — стабильность требуется только снапшоту.
 */

let fixture: PullFixture | undefined;

afterEach(async () => {
  await fixture?.db.close();
  fixture = undefined;
});

const NOTE_ID = '01JNOTE00000000000000000001';

/** Страница снапшота с одним изменением. */
function snapshotPage(overrides: {
  readonly changeId?: string;
  readonly nextCursor?: string;
  readonly hasMore?: boolean;
  readonly snapshot?: boolean;
  readonly watermark?: string;
} = {}): ReturnType<typeof pullPage> {
  return pullPage({
    changes: [
      noteUpsertChange({
        changeId: overrides.changeId ?? 'change-1',
        noteId: NOTE_ID,
        version: 1,
      }),
    ],
    nextCursor: overrides.nextCursor,
    hasMore: overrides.hasMore,
    snapshot: overrides.snapshot ?? true,
    watermark: overrides.watermark,
  });
}

describe('watermark initial snapshot (E6-S4, AC2)', () => {
  it('keeps one watermark for every snapshot page and completes on snapshot && !hasMore', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(
          snapshotPage({ hasMore: true, nextCursor: 'cursor-1', changeId: 'change-1' }),
        ),
        pullResponse(
          snapshotPage({ hasMore: false, nextCursor: 'cursor-2', changeId: 'change-2' }),
        ),
      ],
    });

    const result = await fixture.run();

    expect(result.outcome).toBe('complete');
    if (result.outcome !== 'complete') return;

    expect(result.pages).toBe(2);
    expect(result.snapshot).toBe(true);
    expect(result.snapshotCompleted).toBe(true);
    expect(await fixture.state()).toEqual({
      cursor: 'cursor-2',
      watermark: 'watermark-1',
      authorizationGeneration: 1,
    });
  });

  it('drops cursor and watermark and restarts from a cursorless request when watermark changes', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(snapshotPage({ hasMore: true, nextCursor: 'cursor-1', watermark: 'w-1' })),
        pullResponse(
          snapshotPage({
            changeId: 'change-2',
            hasMore: true,
            nextCursor: 'cursor-2',
            watermark: 'w-2',
          }),
        ),
        pullResponse(
          snapshotPage({ changeId: 'change-3', nextCursor: 'cursor-3', watermark: 'w-2' }),
        ),
      ],
    });

    const result = await fixture.run();

    expect(result.outcome).toBe('complete');
    expect(fixture.transport.requests).toHaveLength(3);

    // Перезапуск — с запроса без курсора: старый не продолжение нового снапшота.
    expect(fixture.transport.requests[2]?.url).toBe(
      `${TEST_PULL_ORIGIN}/sync/pull?limit=200`,
    );

    // Снапшот стартовал заново: в проекции только изменения нового снапшота,
    // а сохранённый watermark — новый.
    expect(await fixture.state()).toEqual({
      cursor: 'cursor-3',
      watermark: 'w-2',
      authorizationGeneration: 1,
    });
    expect(await readNoteRows(fixture.db)).toHaveLength(1);
  });

  it('ends the run when the watermark keeps changing instead of looping forever', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(snapshotPage({ hasMore: true, nextCursor: 'cursor-1', watermark: 'w-1' })),
        pullResponse(
          snapshotPage({ changeId: 'change-2', hasMore: true, nextCursor: 'cursor-2', watermark: 'w-2' }),
        ),
        // Перезапуск принял новый снапшот с `w-2`, и он снова «переехал».
        pullResponse(
          snapshotPage({ changeId: 'change-3', hasMore: true, nextCursor: 'cursor-3', watermark: 'w-2' }),
        ),
        pullResponse(
          snapshotPage({ changeId: 'change-4', hasMore: true, nextCursor: 'cursor-4', watermark: 'w-3' }),
        ),
      ],
    });

    const result = await fixture.run();

    expect(result.outcome).toBe('watermark-changed');
    if (result.outcome !== 'watermark-changed') return;
    expect(result.pages).toBe(4);

    // Курсор уже сброшен: следующий проход начнётся с initial snapshot.
    expect(await fixture.state()).toEqual({
      cursor: null,
      watermark: null,
      authorizationGeneration: 1,
    });
  });

  it('rejects a first cursorless page that is not a snapshot', async () => {
    fixture = await openPullFixture({
      steps: [pullResponse(snapshotPage({ snapshot: false }))],
    });

    const rejection = await fixture.run().catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(PullError);
    expect(rejection).toMatchObject({ code: 'INVALID_SYNC_PAGE' });

    expect(await readNoteRows(fixture.db)).toHaveLength(0);
    expect(await readSyncStateRows(fixture.db)).toHaveLength(0);
  });

  it('resumes with a cursor instead of starting a snapshot even when snapshot:true arrives', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(snapshotPage({ hasMore: false, nextCursor: 'cursor-1', watermark: 'w-1' })),
        pullResponse(
          snapshotPage({
            changeId: 'change-2',
            hasMore: false,
            nextCursor: 'cursor-2',
            watermark: 'w-1',
          }),
        ),
      ],
    });

    await fixture.run();
    const resumed = await fixture.run();

    expect(resumed.outcome).toBe('complete');
    // Запрос шёл с курсором, а не «с начала»: это возобновление, а не новый снапшот.
    expect(fixture.transport.requests[1]?.url).toContain('cursor=cursor-1');
    expect(await fixture.state()).toEqual({
      cursor: 'cursor-2',
      watermark: 'w-1',
      authorizationGeneration: 1,
    });
  });

  it('allows different watermarks on incremental pages once a cursor exists', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(snapshotPage({ nextCursor: 'cursor-1', watermark: 'w-1' })),
        pullResponse(
          pullPage({
            changes: [noteUpsertChange({ changeId: 'change-2', noteId: NOTE_ID, version: 2 })],
            nextCursor: 'cursor-2',
            snapshot: false,
            watermark: 'w-9',
          }),
        ),
        pullResponse(
          pullPage({
            changes: [noteUpsertChange({ changeId: 'change-3', noteId: NOTE_ID, version: 3 })],
            nextCursor: 'cursor-3',
            snapshot: false,
            watermark: 'w-10',
          }),
        ),
      ],
    });

    await fixture.run();

    // Инкрементальные страницы с разными watermark — норма: сброса нет.
    const second = await fixture.run();
    expect(second.outcome).toBe('complete');

    await fixture.run();
    const state = await fixture.state();

    expect(state.cursor).not.toBeNull();
    expect((await readNoteRows(fixture.db)).length).toBe(1);

    // И курсор не обнулился ни на одном шаге: запросы шли с курсором.
    expect(fixture.transport.requests[1]?.url).toContain('cursor=cursor-1');
    expect(fixture.transport.requests[2]?.url).toContain('cursor=cursor-2');
  });

  it('restarts when a snapshot arrives with another watermark while a cursor exists', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(snapshotPage({ nextCursor: 'cursor-1', watermark: 'w-1' })),
        pullResponse(
          snapshotPage({ changeId: 'change-2', hasMore: true, nextCursor: 'cursor-2', watermark: 'w-2' }),
        ),
        pullResponse(snapshotPage({ changeId: 'change-3', nextCursor: 'cursor-3', watermark: 'w-2' })),
      ],
    });

    await fixture.run();
    const restarted = await fixture.run();

    expect(restarted.outcome).toBe('complete');
    expect(fixture.transport.requests[2]?.url).toBe(`${TEST_PULL_ORIGIN}/sync/pull?limit=200`);
    expect(await fixture.state()).toEqual({
      cursor: 'cursor-3',
      watermark: 'w-2',
      authorizationGeneration: 1,
    });
  });

  it('keeps a 400 on a cursorless request terminal', async () => {
    fixture = await openPullFixture({ steps: [problemStep(400, 'INITIAL_SYNC_REQUIRED')] });

    await expect(fixture.run()).rejects.toMatchObject({ kind: 'problem', status: 400 });
    expect(await readSyncStateRows(fixture.db)).toHaveLength(0);
  });
});
