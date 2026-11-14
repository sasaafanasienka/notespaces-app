/**
 * Тесты компакции в сессии (E6-S7; AC6).
 *
 * Компакция вызывается **только** по DV, полученному в этом прогоне, один раз на
 * заметку и только после тикетов и Yjs-обмена. Критерий AD-34 (поправка Q1) здесь
 * не переписывается: сессия зовёт существующую функцию контентного слоя, а не
 * свою. Поэтому тест проверяет три вещи, которые видно только в конвейере:
 *
 * 1. без DV компакции нет (шаг пропускается, а не подменяется «отправлено»);
 * 2. два DV одной заметки дают один вызов — с самым свежим;
 * 3. порядок «тикеты → обмен → компакция» — по трассе, а не по комментарию.
 */

import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { compactWithDurableStateVector } from '@/shared/lib/content';

import { deleteNoteInput } from '../outbox/__tests__/support';
import { appliedResult, pushResponse } from './pushSupport';
import { noteUpsertChange, pullPage, pullResponse } from './pullSupport';
import {
  durableStateVector,
  openSessionFixture,
  setCursor,
  TEST_CLOSED_NOTE_ID,
  TEST_OPEN_NOTE_ID,
  TEST_USER_ID,
} from './sessionSupport';

describe('компакция только по DV прогона (AC6)', () => {
  it('без DV шаг compaction не вызывает компакцию, но остаётся в трассе', async () => {
    const fixture = await openSessionFixture({
      openNoteIds: [TEST_OPEN_NOTE_ID],
      steps: [pullResponse(pullPage({ nextCursor: 'cursor-1', watermark: 'watermark-0' }))],
    });
    await setCursor(fixture.db.driver, TEST_USER_ID, 'warm-cursor');

    const result = await fixture.run('foreground');

    expect(fixture.ticketCalls).toHaveLength(1);
    expect(fixture.exchangeCalls).toHaveLength(1);
    expect(fixture.compactionCalls).toHaveLength(0);
    expect(result.exchangeNotes).toBe(0);
    expect(result.compactions).toBe(0);
    // Шаг всё равно был: трасса конвейера не зависит от того, пришёл ли DV.
    expect(result.phases).toEqual(['push', 'pull', 'tickets', 'yjs-exchange', 'compaction']);
  });

  it('два DV одной заметки дают один вызов — с самым свежим', async () => {
    const fixture = await openSessionFixture({
      openNoteIds: [TEST_OPEN_NOTE_ID],
      steps: [pullResponse(pullPage({ nextCursor: 'cursor-2', watermark: 'watermark-0' }))],
    });
    await setCursor(fixture.db.driver, TEST_USER_ID, 'warm-cursor');
    fixture.control.durableStateVectors.set(TEST_OPEN_NOTE_ID, {
      generation: 3,
      bytes: durableStateVector([9, 9, 9, 9]),
    });

    const result = await fixture.run('local-commit');

    expect(fixture.compactionCalls).toEqual([
      { noteId: TEST_OPEN_NOTE_ID, generation: 3, bytes: 4 },
    ]);
    expect(result.compactions).toBe(1);
  });

  it('тикеты → обмен → компакция идут строго в этом порядке', async () => {
    const fixture = await openSessionFixture({
      openNoteIds: [TEST_CLOSED_NOTE_ID],
      steps: [pullResponse(pullPage({ nextCursor: 'cursor-3', watermark: 'watermark-0' }))],
    });
    await setCursor(fixture.db.driver, TEST_USER_ID, 'warm-cursor');
    fixture.control.durableStateVectors.set(TEST_CLOSED_NOTE_ID, {
      generation: 1,
      bytes: durableStateVector(),
    });

    await fixture.run('foreground');

    const tickets = fixture.trace.indexOf('tickets');
    const exchange = fixture.trace.indexOf('yjs-exchange');
    const compaction = fixture.trace.indexOf('compaction');

    expect(tickets).toBeGreaterThan(-1);
    expect(exchange).toBeGreaterThan(tickets);
    expect(compaction).toBeGreaterThan(exchange);
  });

  it('отказ компакции не отменяет прогон и считается', async () => {
    const fixture = await openSessionFixture({
      openNoteIds: [TEST_OPEN_NOTE_ID],
      steps: [pullResponse(pullPage({ nextCursor: 'cursor-4', watermark: 'watermark-0' }))],
    });
    await setCursor(fixture.db.driver, TEST_USER_ID, 'warm-cursor');
    fixture.control.durableStateVectors.set(TEST_OPEN_NOTE_ID, {
      generation: 1,
      bytes: durableStateVector(),
    });
    fixture.control.compactionFailures.add(TEST_OPEN_NOTE_ID);

    const result = await fixture.run('foreground');

    // Хвост остаётся, следующий DV повторит: прогон не «провалился» из-за сжатия.
    expect(result.outcome).toBe('completed');
    expect(result.compactionFailures).toBe(1);
    expect(result.compactions).toBe(0);
  });

  it('«отправлено» не основание: push без DV не запускает компакцию (AD-34)', async () => {
    const fixture = await openSessionFixture({ openNoteIds: [TEST_OPEN_NOTE_ID] });
    await setCursor(fixture.db.driver, TEST_USER_ID, 'warm-cursor');

    const command = await fixture.enqueue(deleteNoteInput(TEST_OPEN_NOTE_ID, 1));
    fixture.transport.push(
      pushResponse([appliedResult(command.commandId, command.entityId)]),
      pullResponse(pullPage({ nextCursor: 'cursor-5', watermark: 'watermark-0' })),
    );

    const result = await fixture.run('local-commit');

    expect(result.pushedCommands).toBe(1);
    expect(result.changedNoteIds).toContain(TEST_OPEN_NOTE_ID);
    expect(fixture.compactionCalls).toHaveLength(0);
  });

  it('порт компакции — существующая функция контентного слоя, а не вторая реализация', () => {
    // Сессия не импортирует контентный слой и не знает `Y.Doc`: компакция
    // приходит портом (AD-50), а функция остаётся одна (AD-34).
    const source = readFileSync(new URL('../session.ts', import.meta.url), 'utf8');

    expect(source.includes('content/compaction')).toBe(false);
    expect(source.includes('Y.Doc')).toBe(false);
    expect(typeof compactWithDurableStateVector).toBe('function');
  });

  it('pull, принёсший NOTE_UPSERT, не пишет notes.title в этом же прогоне (AD-26)', async () => {
    const fixture = await openSessionFixture({
      steps: [
        pullResponse(
          pullPage({
            nextCursor: 'cursor-6',
            watermark: 'watermark-0',
            changes: [
              noteUpsertChange({
                changeId: 'change-title',
                noteId: TEST_OPEN_NOTE_ID,
                version: 1,
              }),
            ],
          }),
        ),
      ],
    });
    await setCursor(fixture.db.driver, TEST_USER_ID, 'warm-cursor');

    await fixture.run('foreground');

    const rows = await fixture.db.driver.getAll<{ title: string | null }>(
      'SELECT title FROM notes WHERE id = ?',
      [TEST_OPEN_NOTE_ID],
    );

    // Строка проекции есть, а `title` пишет только контентный слой (AD-26):
    // оркестратор заголовок не пересчитывает и второй писатель не появляется.
    expect(rows).toHaveLength(1);
    expect(rows[0]?.title ?? null).toBeNull();
  });
});
