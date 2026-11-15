import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import {
  noteUpsertChange,
  openPullFixture,
  problemStep,
  pullPage,
  pullResponse,
  readNoteRow,
  readSyncStateRows,
  SCHEDULE_ID,
  scheduleUpsertChange,
  tombstoneChange,
  type PullFixture,
} from '@/shared/lib/sync/__tests__/pullSupport';
import { readScheduleByNote } from '@/shared/lib/storage';

/**
 * Conformance: фикстуры контракта для pull исполняются, а не пересказываются
 * (E6-S4, AC9; AD-44).
 *
 * Что доказывается:
 * 1. **Транскрипция** — строки секций `sync` и `noteLifecycle` из закреплённого
 *    `contracts/fixtures.yaml` читаются как текст (YAML-парсера нет и не
 *    появится) и обязаны найтись ровно в том виде, в каком записаны в контракте;
 *    количество трасс сверяется, чтобы потерянная трасса валила тест.
 * 2. **Исполнение** — то, что принадлежит pull: просроченный курсор даёт
 *    `INITIAL_SYNC_REQUIRED` со сбросом курсора, а «delete then restore» проходит
 *    через change feed: `TOMBSTONE` уводит заметку в корзину, следующий
 *    `NOTE_UPSERT` возвращает её в `READY`.
 * 3. **Честность** — то, что pull'ом не исполняется, названо: переход поколения
 *    на барьере `ACCESS_REVOKED` исполняет E6-S5
 *    (`workspaceLifecycleFixtures.test.ts`), а purge-трасса `noteLifecycle` —
 *    E6-S5/E6-S8. Здесь они транскрибированы, но не объявлены проверенными.
 */

const FIXTURES = readFileSync(
  fileURLToPath(new URL('../../../contracts/fixtures.yaml', import.meta.url)),
  'utf8',
);

/** Делит YAML на секции верхнего уровня: `key:` без отступа открывает секцию. */
function splitSections(text: string): Map<string, string[]> {
  const sections = new Map<string, string[]>();
  let current: string[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const topLevel = /^([A-Za-z][A-Za-z0-9]*):/.exec(rawLine);
    if (topLevel !== null) {
      current = [];
      sections.set(topLevel[1] as string, current);
      continue;
    }
    current.push(rawLine.trim());
  }

  return sections;
}

const SECTIONS = splitSections(FIXTURES);

function linesOf(section: string): string[] {
  const lines = SECTIONS.get(section);
  expect(lines, `section ${section} must exist in contracts/fixtures.yaml`).toBeDefined();
  return lines as string[];
}

/**
 * Что из фикстур исполняет эта стори, а что — следующая.
 *
 * Разделение записано данными, а не комментарием: `executedInThisStory: false`
 * виден в отчёте и не даёт объявить трассу проверенной по ошибке.
 */
const SYNC_TRACES = [
  {
    name: 'authorization generation transition',
    executedInThisStory: false,
    reason:
      'барьер ACCESS_REVOKED и переход поколения — E6-S5; исполняется в workspaceLifecycleFixtures.test.ts',
  },
  {
    name: 'expired cursor after missed revoke',
    executedInThisStory: true,
    reason: 'просроченный курсор: сброс и INITIAL_SYNC_REQUIRED — AC8',
  },
] as const;

/** Трассы `noteLifecycle`: одна исполняется pull'ом, вторая — purge (S5/S8). */
const NOTE_LIFECYCLE_TRACES = [
  {
    name: 'delete then restore',
    executedInThisStory: true,
    reason: 'TOMBSTONE уводит в корзину, NOTE_UPSERT возвращает в READY — AC4',
  },
  {
    name: 'purge retry after actor erase',
    executedInThisStory: false,
    reason: 'PURGING/PURGED — очистка контента, E6-S5/E6-S8',
  },
] as const;

let fixture: PullFixture | undefined;

afterEach(async () => {
  await fixture?.db.close();
  fixture = undefined;
});

const NOTE_ID = '01JNOTE-FIX-LIFECYCLE-1';

describe('sync — транскрипция (AC9)', () => {
  it('transcribes both traces line by line instead of paraphrasing them', () => {
    const lines = linesOf('sync');

    expect(lines).toContain('- name: authorization generation transition');
    expect(lines).toContain('cursorGeneration: 7');
    expect(lines).toContain('event: ACCESS_REVOKED');
    expect(lines).toContain('eventWorkspaceId: 01K8E9J6DGNQ4X2ZH4T7W3C5YM');
    expect(lines).toContain('resultCursorGeneration: 8');
    expect(lines).toContain('invariant: No revoked-workspace event follows the barrier.');

    expect(lines).toContain('- name: expired cursor after missed revoke');
    expect(lines).toContain('currentGeneration: 8');
    expect(lines).toContain('result: INITIAL_SYNC_REQUIRED');
    expect(lines).toContain('initialSyncRequirement: Purge manifest precedes visible snapshots.');

    expect(lines.filter((line) => line.startsWith('- name: '))).toHaveLength(SYNC_TRACES.length);
    for (const trace of SYNC_TRACES) {
      expect(lines).toContain(`- name: ${trace.name}`);
    }
  });
});

describe('noteLifecycle — транскрипция (AC9)', () => {
  it('transcribes the delete/restore and purge traces verbatim', () => {
    const lines = linesOf('noteLifecycle');

    expect(lines).toContain('- name: delete then restore');
    expect(lines).toContain('- { state: READY, noteGeneration: 4 }');
    expect(lines).toContain('- { state: TOMBSTONED, noteGeneration: 5, actorAck: true }');
    expect(lines).toContain('- { state: READY, noteGeneration: 6, actorAck: true }');
    expect(lines).toContain('oldGenerationUpdateResult: NOTE_GENERATION_STALE');

    expect(lines).toContain('- name: purge retry after actor erase');
    expect(lines).toContain(
      '- { state: PURGING, actorContentErased: true, d1PayloadRemoved: false }',
    );
    expect(lines).toContain('- { state: PURGED, actorContentErased: true, d1PayloadRemoved: true }');

    expect(lines.filter((line) => line.startsWith('- name: '))).toHaveLength(
      NOTE_LIFECYCLE_TRACES.length,
    );
    for (const trace of NOTE_LIFECYCLE_TRACES) {
      expect(lines).toContain(`- name: ${trace.name}`);
    }
  });
});

describe('sync — исполнение (AC8, AC9)', () => {
  it('expired cursor after missed revoke: INITIAL_SYNC_REQUIRED resets the cursor', async () => {
    // Курсор поколения 7, текущее поколение сервера 8: страница applied, затем
    // курсор просрочен — сервер отвечает 400, и проход начинается с начала.
    fixture = await openPullFixture({
      steps: [
        pullResponse(
          pullPage({
            changes: [noteUpsertChange({ changeId: 'change-1', noteId: NOTE_ID, version: 1 })],
            snapshot: true,
            nextCursor: 'cursor-gen-7',
            authorizationGeneration: 7,
          }),
        ),
        problemStep(400, 'INITIAL_SYNC_REQUIRED'),
        pullResponse(
          pullPage({
            changes: [
              noteUpsertChange({ changeId: 'change-2', noteId: NOTE_ID, version: 2 }),
            ],
            snapshot: true,
            nextCursor: 'cursor-gen-8',
            authorizationGeneration: 8,
          }),
        ),
      ],
    });

    await fixture.run();
    const rejected = await fixture.run();

    expect(rejected.outcome).toBe('initial-sync-required');
    expect(await readSyncStateRows(fixture.db)).toMatchObject([
      { cursor: null, watermark: null, authorization_generation: 7 },
    ]);

    // Следующий проход — initial snapshot без курсора, как требует фикстура.
    await fixture.run();
    expect(fixture.transport.requests[2]?.url).not.toContain('cursor=');
    expect((await readNoteRow(fixture.db, NOTE_ID))?.version).toBe(2);
  });
});

describe('noteLifecycle — исполнение (AC4, AC9)', () => {
  it('delete then restore: TOMBSTONE moves the note to the trash and NOTE_UPSERT returns it', async () => {
    // Трасса фикстуры: READY(noteGeneration 4) → TOMBSTONED(5) → READY(6).
    fixture = await openPullFixture({
      steps: [
        pullResponse(
          pullPage({
            changes: [
              noteUpsertChange({
                changeId: 'change-1',
                noteId: NOTE_ID,
                version: 1,
                noteGeneration: 4,
                lifecycle: 'READY',
              }),
            ],
            snapshot: true,
            nextCursor: 'cursor-1',
          }),
        ),
        pullResponse(
          pullPage({
            changes: [tombstoneChange({ changeId: 'change-2', noteId: NOTE_ID })],
            snapshot: false,
            nextCursor: 'cursor-2',
            watermark: 'watermark-1',
          }),
        ),
        pullResponse(
          pullPage({
            changes: [
              noteUpsertChange({
                changeId: 'change-3',
                noteId: NOTE_ID,
                version: 2,
                noteGeneration: 6,
                lifecycle: 'READY',
              }),
            ],
            snapshot: false,
            nextCursor: 'cursor-3',
            watermark: 'watermark-1',
          }),
        ),
      ],
    });

    await fixture.run();
    expect((await readNoteRow(fixture.db, NOTE_ID))?.lifecycle).toBe('READY');

    await fixture.run();
    expect((await readNoteRow(fixture.db, NOTE_ID))?.lifecycle).toBe('TOMBSTONED');

    await fixture.run();
    const restored = await readNoteRow(fixture.db, NOTE_ID);

    expect(restored?.lifecycle).toBe('READY');
    expect(restored?.note_generation).toBe(6);
    expect(restored?.version).toBe(2);
  });

  it('names the purge trace as not executable by pull', () => {
    const purge = NOTE_LIFECYCLE_TRACES.find(
      (trace) => trace.name === 'purge retry after actor erase',
    );
    const generation = SYNC_TRACES.find(
      (trace) => trace.name === 'authorization generation transition',
    );

    // Честность вместо «проверено глазами»: обе трассы транскрибированы, но их
    // исполнение принадлежит другим стори, и это записано данными.
    expect(purge?.executedInThisStory).toBe(false);
    expect(generation?.executedInThisStory).toBe(false);
  });

  it('delete then restore on a schedule: TOMBSTONE removes it and a newer SCHEDULE_UPSERT brings it back (E7-S2)', async () => {
    // Та же трасса «delete then restore», но на расписании: удаление приходит
    // `TOMBSTONE` с `entityType: SCHEDULE`, восстановление — новым
    // `SCHEDULE_UPSERT` с бо́льшим `generation` (сервер сохраняет `id` и
    // инкрементирует поколение, AD-21).
    fixture = await openPullFixture({
      steps: [
        pullResponse(
          pullPage({
            changes: [
              noteUpsertChange({ changeId: 'change-1', noteId: NOTE_ID, version: 1 }),
              scheduleUpsertChange({ changeId: 'change-2', noteId: NOTE_ID, generation: 1 }),
            ],
            snapshot: true,
            nextCursor: 'cursor-1',
          }),
        ),
        pullResponse(
          pullPage({
            changes: [
              tombstoneChange({
                changeId: 'change-3',
                noteId: SCHEDULE_ID,
                entityType: 'SCHEDULE',
              }),
            ],
            snapshot: false,
            nextCursor: 'cursor-2',
            watermark: 'watermark-1',
          }),
        ),
        pullResponse(
          pullPage({
            changes: [
              scheduleUpsertChange({
                changeId: 'change-4',
                noteId: NOTE_ID,
                generation: 2,
                startDate: '2026-12-01',
              }),
            ],
            snapshot: false,
            nextCursor: 'cursor-3',
            watermark: 'watermark-1',
          }),
        ),
      ],
    });

    await fixture.run();
    expect(await readScheduleByNote(fixture.db.driver, NOTE_ID)).toMatchObject({ generation: 1 });

    await fixture.run();
    expect(await readScheduleByNote(fixture.db.driver, NOTE_ID)).toBeNull();

    await fixture.run();
    expect(await readScheduleByNote(fixture.db.driver, NOTE_ID)).toMatchObject({
      id: SCHEDULE_ID,
      generation: 2,
      startDate: '2026-12-01',
    });
  });
});
