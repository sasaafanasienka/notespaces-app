/**
 * Переключение активного workspace фильтрует список заметок (E8-S6, AC1, AC5;
 * AD-24, AD-37, AD-41).
 *
 * Тест идёт через ту же сборку, что и экран: `createWorkspaceNotesList` читает
 * строки из настоящей SQLite (`openTestDatabase`), а не из подделки. Переключение
 * здесь — смена идентификатора, который получает эта сборка: ровно то, что
 * делает `useNotesList`, когда пользователь выбирает другую область.
 *
 * Сети здесь нет и быть не может (`src/test/setup.ts` бросает `fetch`), поэтому
 * тест заодно доказывает AC5: переключение и чтение работают на локальных
 * данных, а не ждут синхронизации.
 *
 * Границы «ни одна таблица не изменилась» и связка «чистый резолв →
 * идентификатор → эта сборка» живут в
 * `src/test/__tests__/workspaceSwitchBoundary.test.ts`: там разрешены импорты из
 * `shared/lib` без обхода публичного API, а `entities/note` таких импортов иметь
 * не может (правило Steiger `fsd/no-public-api-sidestep`).
 */

import { describe, expect, it } from 'vitest';

import { upsertMany, type Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { joinHydrateTargetsKey } from '../contentLocalHydrate';
import { createWorkspaceNotesList } from '../notesListState';

const PERSONAL = '01JPERSONAL000000000000001';
const SHARED_A = '01JSHAREDA0000000000000001';
const SHARED_B = '01JSHAREDB0000000000000001';

function noteInput(id: string, workspaceId: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    workspaceId,
    type: 'TEXT',
    lifecycle: 'READY',
    noteGeneration: 1,
    version: 1,
    updatedAt: '2026-11-16T09:00:00.000Z',
    ...overrides,
  };
}

/** Строки трёх областей: личная и две общие, чтобы фильтр был виден. */
async function seed(db: Db): Promise<void> {
  await upsertMany(db.driver, [
    noteInput('01JNOTE000000000000PERS1', PERSONAL),
    noteInput('01JNOTE000000000000A0001', SHARED_A),
    noteInput('01JNOTE000000000000A0002', SHARED_A, {
      updatedAt: '2026-11-16T10:00:00.000Z',
    }),
    noteInput('01JNOTE000000000000B0001', SHARED_B),
  ]);
}

/** Читает список области той же сборкой, что и экран, и убирает контроллер. */
async function rowsOf(db: Db, workspaceId: string): Promise<readonly string[]> {
  const controller = createWorkspaceNotesList(workspaceId, 'list', async () => db);

  try {
    await controller.loadFirst();

    return controller.getState().rows.map((row) => row.id);
  } finally {
    controller.dispose();
  }
}

describe('фильтр списка заметок по активному workspace (AC1, AC5)', () => {
  it('выбранная общая область читается по своему workspace_id, возврат — к личной', async () => {
    const db = await openTestDatabase();

    try {
      await seed(db);

      // Порядок тот же, что у пользователя: выбрал общую, вернулся к личной.
      expect(await rowsOf(db, SHARED_A)).toEqual([
        '01JNOTE000000000000A0002',
        '01JNOTE000000000000A0001',
      ]);
      expect(await rowsOf(db, PERSONAL)).toEqual(['01JNOTE000000000000PERS1']);
    } finally {
      await db.close();
    }
  });

  it('переключение между двумя общими областями не смешивает их строки', async () => {
    const db = await openTestDatabase();

    try {
      await seed(db);

      expect(await rowsOf(db, SHARED_A)).toEqual([
        '01JNOTE000000000000A0002',
        '01JNOTE000000000000A0001',
      ]);
      expect(await rowsOf(db, SHARED_B)).toEqual(['01JNOTE000000000000B0001']);
    } finally {
      await db.close();
    }
  });

  it('в области без локальных строк список пуст — это состояние, а не ошибка', async () => {
    const db = await openTestDatabase();

    try {
      await seed(db);

      const controller = createWorkspaceNotesList(
        '01JEMPTY00000000000000001',
        'list',
        async () => db,
      );

      try {
        await controller.loadFirst();

        expect(controller.getState().rows).toEqual([]);
        expect(controller.getState().status).toBe('empty');
        expect(controller.getState().error).toBeNull();
      } finally {
        controller.dispose();
      }
    } finally {
      await db.close();
    }
  });

  it('hydrate-ключ первой страницы отличается между workspace (разные множества id)', async () => {
    const db = await openTestDatabase();

    try {
      await seed(db);

      const personal = await rowsOf(db, PERSONAL);
      const shared = await rowsOf(db, SHARED_A);

      const personalKey = joinHydrateTargetsKey(
        personal.map((id) => ({ noteId: id, noteGeneration: 1 })),
      );
      const sharedKey = joinHydrateTargetsKey(
        shared.map((id) => ({ noteId: id, noteGeneration: 1 })),
      );

      expect(personal).not.toEqual(shared);
      expect(personalKey).not.toBe(sharedKey);
      expect(personalKey.length).toBeGreaterThan(0);
      expect(sharedKey.length).toBeGreaterThan(0);
    } finally {
      await db.close();
    }
  });
});
