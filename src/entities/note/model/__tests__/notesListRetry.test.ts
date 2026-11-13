import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Повтор списка после отказа открытия базы (E3H-S4, AC1, AC2).
 *
 * Тест держит границу, которую иначе пришлось бы проверять рендером (его в
 * закреплённом стеке нет): контроллер собирается **той же** функцией, что и в
 * приложении (`createWorkspaceNotesList` из `useNotesList`), читает
 * **настоящую** базу через настоящий `openAppDatabase`, подменён только
 * открыватель `expo-sqlite` (`src/test/fakeExpoSqlite.ts`), сети нет.
 *
 * Поэтому сломанная проводка (например, контроллер без
 * `forgetRejectedDatabase`) роняет этот тест, а не проходит незамеченной: здесь
 * проверяется поведение, а не копия проводки в тесте.
 *
 * Почему сценарий живёт в `entities/note`, а не рядом с хранилищем. Сброс
 * запомненного отказа — операция `shared/lib/storage`, но дверь к ней для
 * страницы — этот срез (AD-50): `shared` не имеет права импортировать
 * `entities`, а список живёт здесь.
 */

interface OpenPlan {
  /** Ошибки, которые подменённый открыватель бросит по очереди, прежде чем открыть базу. */
  errors: unknown[];
}

const openPlan = vi.hoisted<OpenPlan>(() => ({ errors: [] }));

vi.mock('expo-sqlite', async () => {
  const { createFakeExpoDatabase } = await import('../../../../test/fakeExpoSqlite');

  const openDatabaseAsync = vi.fn(async () => {
    const plannedError = openPlan.errors.shift();
    if (plannedError !== undefined) {
      throw plannedError;
    }

    return createFakeExpoDatabase();
  });

  return { openDatabaseAsync };
});

/**
 * Свежий срез хранилища (у него модульный синглтон соединения) и список,
 * собранный так же, как его собирает `useNotesList`.
 */
async function createHarness() {
  vi.resetModules();

  const expo = await import('expo-sqlite');
  const slice = await import('@/shared/lib/storage');
  const { createWorkspaceNotesList } = await import('../notesListState');

  return {
    slice,
    controller: createWorkspaceNotesList('ws-1'),
    openDatabaseAsync: vi.mocked(expo.openDatabaseAsync) as unknown as ReturnType<typeof vi.fn>,
  };
}

beforeEach(() => {
  openPlan.errors.length = 0;
});

describe('list retry after a failed database open (E3H-S4, AC1)', () => {
  it('loads the list after the retry instead of showing the same failure text', async () => {
    const { controller, openDatabaseAsync } = await createHarness();
    openPlan.errors.push(new Error('disk I/O error'));

    await controller.loadFirst();

    const failed = controller.getState();
    expect(failed.status).toBe('error');
    expect(failed.failureKind).toBe('retry');
    expect(failed.error).toContain('disk I/O error');

    await controller.retry();

    const loaded = controller.getState();
    // Список загрузился: тот же текст отказа больше не показывается, строк в
    // пустой базе нет — это состояние «пусто», а не «ошибка».
    expect(loaded.status).not.toBe('error');
    expect(loaded.status).toBe('empty');
    expect(loaded.error).toBeNull();
    expect(loaded.failureKind).toBeNull();
    expect(loaded.rows).toEqual([]);

    // Первый вызов отвергнулся, второй открыл базу: третьего нет, потому что
    // соединение уже живое и единственное (AD-25). Второй вызов возможен только
    // потому, что повтор забыл запомненный отказ, — без этого он вернул бы тот
    // же rejected-промис и список остался бы в ошибке.
    expect(openDatabaseAsync).toHaveBeenCalledTimes(2);
  });

  it('does not reopen a database that is newer than the app (AC2)', async () => {
    const { slice, controller, openDatabaseAsync } = await createHarness();
    openPlan.errors.push(new slice.SchemaNewerThanAppError(4, 3));

    await controller.loadFirst();

    const failed = controller.getState();
    expect(failed.status).toBe('error');
    expect(failed.failureKind).toBe('restart-required');

    await controller.retry();

    // Повтор терминального отказа не зовёт ни сброс, ни открытие.
    expect(openDatabaseAsync).toHaveBeenCalledTimes(1);
    expect(controller.getState().status).toBe('error');
    expect(controller.getState().failureKind).toBe('restart-required');

    // Отказ так и остался запомненным: его снимает только явный сброс, а не
    // кнопка, которая делает вид, что пытается снова.
    expect(slice.forgetRejectedAppDatabase()).toBe(true);
  });
});
