import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Проверка ленивого единственного соединения (AC1), честного повтора после
 * временного отказа (E3H-S4, AC1, AC2) и публичного API среза.
 *
 * `expo-sqlite` подменяется адаптером поверх `node:sqlite` (см.
 * `src/test/fakeExpoSqlite.ts`): настоящий модуль в Node не загружается (у него
 * нативные привязки), а тест проверяет именно то, ради чего срез существует —
 * что `openAppDatabase` открывает базу один раз и дальше отдаёт тот же
 * экземпляр, прогнав реальные прагмы и миграции.
 *
 * Почему каждый тест загружает срез заново. Соединение — переменная модуля, а
 * не поле объекта: один и тот же импорт на весь файл означал бы один синглтон
 * на все тесты, и сценарий «отказ → забыть → успех» был бы невоспроизводим после
 * первого успешного открытия. `vi.resetModules()` даёт каждому тесту свой
 * модуль и свой подменённый открыватель, а вместе с ним — одинаковые условия
 * для отказа и для успеха.
 *
 * Связка «повтор списка → сброс отказа» проверяется в
 * `src/entities/note/model/__tests__/notesListRetry.test.ts`: срез `shared` не
 * имеет права импортировать `entities` (AD-50), а список живёт именно там.
 */

interface OpenPlan {
  /** Ошибки, которые подменённый открыватель бросит по очереди, прежде чем открыть базу. */
  errors: unknown[];
  /** Задержка открытия: пока промис не разрешён, открытие «в полёте». */
  gate: Promise<void> | null;
}

const openPlan = vi.hoisted<OpenPlan>(() => ({ errors: [], gate: null }));

vi.mock('expo-sqlite', async () => {
  const { createFakeExpoDatabase } = await import('../../../../../test/fakeExpoSqlite');

  const openDatabaseAsync = vi.fn(async () => {
    // Сценарий отказа задаётся тестом: первый вызов может отвергнуться, второй —
    // открыть базу. Настоящий `expo-sqlite` при этом не загружается.
    const plannedError = openPlan.errors.shift();
    if (plannedError !== undefined) {
      throw plannedError;
    }

    const gate = openPlan.gate;
    if (gate !== null) {
      await gate;
    }

    return createFakeExpoDatabase();
  });

  return { openDatabaseAsync };
});

type StorageSlice = typeof import('../../index');

interface FreshSlice {
  readonly slice: StorageSlice;
  readonly openDatabaseAsync: ReturnType<typeof vi.fn>;
}

/** Свежий модуль среза и подменённый открыватель, который он видит. */
async function loadFresh(): Promise<FreshSlice> {
  vi.resetModules();
  const expo = await import('expo-sqlite');
  const slice = await import('../../index');

  return {
    slice,
    openDatabaseAsync: vi.mocked(expo.openDatabaseAsync) as unknown as ReturnType<typeof vi.fn>,
  };
}

beforeEach(() => {
  openPlan.errors.length = 0;
  openPlan.gate = null;
});

describe('openAppDatabase', () => {
  it('opens the database once and reuses the same instance (AC1)', async () => {
    const { slice, openDatabaseAsync } = await loadFresh();

    const first = await slice.openAppDatabase();
    const second = await slice.openAppDatabase();

    expect(second).toBe(first);
    expect(first.schemaVersion).toBe(10);
    expect(openDatabaseAsync).toHaveBeenCalledTimes(1);
  });

  it('exposes the driver contract from the slice API (AC1)', async () => {
    const { slice } = await loadFresh();

    const db = await slice.openAppDatabase();
    const rows = await db.driver.getAll<{ user_version: number }>('PRAGMA user_version');

    expect(rows[0]?.user_version).toBe(10);
  });

  it('keeps the node test driver out of the public API (AC1, AC2)', async () => {
    const { slice } = await loadFresh();

    expect(typeof slice.openAppDatabase).toBe('function');
    expect(typeof slice.forgetRejectedAppDatabase).toBe('function');
    expect(new slice.SchemaNewerThanAppError(2, 1)).toBeInstanceOf(Error);
    expect(Object.keys(slice)).not.toContain('openNodeDatabase');
    expect(Object.keys(slice)).not.toContain('nodeDriver');
  });

  it('forgets a rejected open and opens the database again (AC1)', async () => {
    const { slice, openDatabaseAsync } = await loadFresh();

    // Временный отказ: файл занят другим процессом, миграция не успела.
    openPlan.errors.push(new Error('disk I/O error'));

    await expect(slice.openAppDatabase()).rejects.toThrow('disk I/O error');

    // Запомненный отказ — ровно то, что снимает повтор (E3H-S4, AC1).
    expect(slice.forgetRejectedAppDatabase()).toBe(true);

    const db = await slice.openAppDatabase();

    expect(db.schemaVersion).toBe(10);
    expect(openDatabaseAsync).toHaveBeenCalledTimes(2);

    // Второй сброс не трогает живое соединение: одна база на процесс (AD-25).
    expect(slice.forgetRejectedAppDatabase()).toBe(false);
    expect(await slice.openAppDatabase()).toBe(db);
    expect(openDatabaseAsync).toHaveBeenCalledTimes(2);
  });

  it('does not touch an open that is still in flight (AC1)', async () => {
    const { slice, openDatabaseAsync } = await loadFresh();

    let release = (): void => undefined;
    openPlan.gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const pending = slice.openAppDatabase();

    // Промис ещё не отвергнут: «забыть» нечего, и второй вызов — тот же промис.
    expect(slice.forgetRejectedAppDatabase()).toBe(false);
    expect(slice.openAppDatabase()).toBe(pending);

    release();
    const db = await pending;

    expect(db.schemaVersion).toBe(10);
    expect(openDatabaseAsync).toHaveBeenCalledTimes(1);
  });

  it('does not pretend to forget when nothing was opened (AC1)', async () => {
    const { slice, openDatabaseAsync } = await loadFresh();

    expect(slice.forgetRejectedAppDatabase()).toBe(false);
    expect(openDatabaseAsync).not.toHaveBeenCalled();
  });

  it('recognises the "schema is newer" failure by class and by name (AC2)', async () => {
    const { slice } = await loadFresh();

    const byName = Object.assign(new Error('schema is newer'), {
      name: 'SchemaNewerThanAppError',
    });

    expect(slice.isSchemaNewerThanAppError(new slice.SchemaNewerThanAppError(5, 4))).toBe(true);
    expect(slice.isSchemaNewerThanAppError(byName)).toBe(true);
    expect(slice.isSchemaNewerThanAppError(new Error('disk I/O error'))).toBe(false);
    expect(slice.isSchemaNewerThanAppError(undefined)).toBe(false);
  });
});