/**
 * Контроллер списка workspace'ов (E8-S1, AC1, AC2, AC6; AD-36, AD-51).
 *
 * Доказывается без React, без сети и без базы:
 * - каждый экран начинает с `loading` и делает **новый** проход: кэша нет, и
 *   второй контроллер не читает память первого (AC2);
 * - одновременные `open`/`reload` — один проход (single-flight);
 * - `reload` — это тот же проход, что и `open`: перечитывание после создания —
 *   запрос, а не локальная вставка (AC2);
 * - отказ старого поколения не применяется: ни строк, ни ошибки (AC6);
 * - отказ прохода не превращается в «список пуст»: фаза `error` с повтором.
 */

import { describe, expect, it } from 'vitest';

import { ApiError, type Workspace, type WorkspaceListResult } from '@/shared/api';

import { createWorkspaceListController } from '../useWorkspaceList';

const OWNER_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';

function workspace(id: string, name = 'Дача'): Workspace {
  return {
    id,
    kind: 'SHARED',
    lifecycle: 'READY',
    name,
    role: 'OWNER',
    ownerId: OWNER_ID,
    version: 1,
    createdAt: '2026-11-16T09:00:00Z',
    updatedAt: '2026-11-16T09:00:00Z',
  };
}

function applied(items: readonly Workspace[]): WorkspaceListResult {
  return { applied: true, list: { items, pages: 1 } };
}

describe('новый проход на каждый экран (AC2)', () => {
  it('начинает с loading и спрашивает сервер', async () => {
    let calls = 0;
    const controller = createWorkspaceListController({
      load: async () => {
        calls += 1;

        return applied([workspace('01JWS1')]);
      },
    });

    expect(controller.getView().phase).toBe('loading');
    expect(calls).toBe(0);

    await controller.open();

    expect(calls).toBe(1);
    expect(controller.getView().phase).toBe('ready');
    expect(controller.getView().rows.map((row) => row.id)).toEqual(['01JWS1']);
  });

  it('второй контроллер не читает память первого', async () => {
    let calls = 0;
    const load = async (): Promise<WorkspaceListResult> => {
      calls += 1;

      return applied([workspace('01JWS1')]);
    };

    const first = createWorkspaceListController({ load });
    await first.open();
    first.dispose();

    const second = createWorkspaceListController({ load });

    // Свежий контроллер — свежее состояние: строк прошлого экрана в нём нет.
    expect(second.getView().phase).toBe('loading');
    expect(second.getView().rows).toEqual([]);

    await second.open();

    expect(calls).toBe(2);
  });

  it('reload — тот же проход, то есть новый запрос', async () => {
    let calls = 0;
    const controller = createWorkspaceListController({
      load: async () => {
        calls += 1;

        return applied([workspace(`01JWS${calls}`)]);
      },
    });

    await controller.open();
    await controller.reload();

    expect(calls).toBe(2);
    expect(controller.getView().rows.map((row) => row.id)).toEqual(['01JWS2']);
  });
});

describe('контрактные строки рядом с состоянием (v8)', () => {
  it('ready отдаёт items: из них пишется справочник папок', async () => {
    const controller = createWorkspaceListController({
      load: async () => applied([workspace('01JWS1', 'Дача')]),
    });

    await controller.open();

    // Справочник хранит `kind` контракта и `lifecycle`, поэтому пишется из этих
    // строк, а не из `rows` экрана (там `kind` уже `personal`/`shared`).
    expect(controller.getView().items.map((item) => item.id)).toEqual(['01JWS1']);
    expect(controller.getView().items[0]).toMatchObject({
      kind: 'SHARED',
      lifecycle: 'READY',
    });
  });

  it('items пусты до первого прохода: справочник не пишется догадкой', async () => {
    const controller = createWorkspaceListController({
      load: async () => applied([workspace('01JWS1')]),
    });

    expect(controller.getView().items).toEqual([]);
  });

  it('items и rows — одно представление одного ответа: те же id в том же порядке', async () => {
    const items = [
      workspace('01JWS1', 'Личное'),
      workspace('01JWS2', 'Команда'),
      workspace('01JWS3', 'Архив'),
    ];
    const controller = createWorkspaceListController({ load: async () => applied(items) });

    await controller.open();

    const view = controller.getView();

    // Экран читает `rows`, справочник папок пишет `items`. Разъехавшийся набор
    // или порядок подписал бы строку корзины не той папкой, поэтому инвариант
    // проверяется, а не подразумевается.
    expect(view.items.map((item) => item.id)).toEqual(view.rows.map((row) => row.id));
    // `rows` отбрасывает незнакомые значения, `items` — нет (AD-38): на известном
    // наборе они совпадают по длине, и это тоже часть инварианта.
    expect(view.items).toHaveLength(view.rows.length);
  });
});

describe('single-flight (AC2)', () => {
  it('два одновременных прохода дают один запрос', async () => {
    let calls = 0;
    let release: (value: WorkspaceListResult) => void = () => undefined;
    const pending = new Promise<WorkspaceListResult>((resolve) => {
      release = resolve;
    });

    const controller = createWorkspaceListController({
      load: () => {
        calls += 1;

        return pending;
      },
    });

    const first = controller.open();
    const second = controller.reload();

    expect(calls).toBe(1);

    release(applied([workspace('01JWS1')]));
    await Promise.all([first, second]);

    expect(calls).toBe(1);
    expect(controller.getView().phase).toBe('ready');
  });

  it('после завершения прохода следующий запрос снова идёт', async () => {
    let calls = 0;
    const controller = createWorkspaceListController({
      load: async () => {
        calls += 1;

        return applied([workspace('01JWS1')]);
      },
    });

    await controller.open();
    await controller.open();

    expect(calls).toBe(2);
  });
});

describe('поколение сессии (AC6)', () => {
  it('ответ старого поколения не применяется: ни строк, ни ошибки', async () => {
    const controller = createWorkspaceListController({
      load: async () => ({ applied: false }),
    });

    await controller.open();

    expect(controller.getView().rows).toEqual([]);
    expect(controller.getView().error).toBeNull();
    // Состояние не выдаёт себя за прочитанное: экран остаётся в загрузке до
    // размонтирования gate'ом.
    expect(controller.getView().phase).toBe('loading');
  });

  it('поздний ответ после dispose не трогает состояние', async () => {
    let release: (value: WorkspaceListResult) => void = () => undefined;
    const pending = new Promise<WorkspaceListResult>((resolve) => {
      release = resolve;
    });

    const controller = createWorkspaceListController({ load: () => pending });
    const running = controller.open();

    controller.dispose();
    release(applied([workspace('01JWS1')]));
    await running;

    expect(controller.getView().rows).toEqual([]);
  });
});

describe('отказ прохода (AC1)', () => {
  it('сеть: фаза error, повтор осмыслен', async () => {
    const controller = createWorkspaceListController({
      load: async () => {
        throw ApiError.network();
      },
    });

    await controller.open();

    expect(controller.getView().phase).toBe('error');
    expect(controller.getView().error?.kind).toBe('network');
    expect(controller.getView().error?.repeatable).toBe(true);
  });

  it('зацикленный курсор: повтор бесполезен, ошибка типизирована', async () => {
    const { WorkspacePageLimitError } = await import('@/shared/api');
    const controller = createWorkspaceListController({
      load: async () => {
        throw new WorkspacePageLimitError(1000, 1000);
      },
    });

    await controller.open();

    expect(controller.getView().phase).toBe('error');
    expect(controller.getView().error?.kind).toBe('page-limit');
    expect(controller.getView().error?.repeatable).toBe(false);
  });

  it('повтор после отказа снова спрашивает сервер и может преуспеть', async () => {
    let calls = 0;
    const controller = createWorkspaceListController({
      load: async () => {
        calls += 1;

        if (calls === 1) throw ApiError.network();

        return applied([workspace('01JWS1')]);
      },
    });

    await controller.open();
    expect(controller.getView().phase).toBe('error');

    await controller.reload();

    expect(controller.getView().phase).toBe('ready');
    expect(controller.getView().error).toBeNull();
  });
});
