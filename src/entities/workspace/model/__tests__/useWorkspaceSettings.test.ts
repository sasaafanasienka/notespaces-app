/**
 * Контроллер настроек рабочей области (E8-S2, AC1–AC6, AC8; AD-10, AD-11,
 * AD-36, AD-48).
 *
 * Доказывается без React и без сети (`ScriptedTransport` + настоящий клиент):
 * - чтение идёт `GET /workspaces/{id}` и ничем другим; статус берётся из ответа;
 * - `PATCH` уходит с merge-patch и ровно `{name, version}`, `409 CONFLICT`
 *   показывается и перечитывается, но второго `PATCH` нет (AC1, AC2);
 * - `DELETE` уходит один раз с `?version=`, `202` переводит экран в `deleting`,
 *   повторное нажатие не шлёт запрос (AC3);
 * - при `DELETING` восстановление не отправляется, при `TOMBSTONED` — уходит
 *   ровно один `POST` с ключом намерения, повтор после сети — тот же ключ и тело,
 *   `410` закрывает окно (AC4, AC5);
 * - `PERSONAL` и незалогиненная сессия не отправляют ни одной мутации (AC8).
 */

import { describe, expect, it } from 'vitest';

import {
  createWorkspaceLifecycleOperations,
  type WorkspaceSessionAuth,
} from '../workspaceApi';
import { createWorkspaceSettingsController } from '../useWorkspaceSettings';
import { WORKSPACE_SETTINGS_REASONS } from '../workspaceSettingsState';
import { TransportError, type HttpRequest, type HttpResponse, type HttpTransport } from '@/shared/api';

/** Сценарный транспорт: записывает запросы и отдаёт объявленные ответы. */
class ScriptedTransport implements HttpTransport {
  readonly requests: Array<{
    readonly method: string;
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string | undefined;
  }> = [];

  private readonly steps: Array<
    | { readonly status: number; readonly body: string }
    | { readonly fail: 'network' }
  >;

  constructor(
    steps: Array<
      | { readonly status: number; readonly body: string }
      | { readonly fail: 'network' }
    >,
  ) {
    this.steps = [...steps];
  }

  get remaining(): number {
    return this.steps.length;
  }

  async request(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push({
      method: request.method,
      url: request.url,
      headers: { ...request.headers },
      body: request.body,
    });

    const step = this.steps.shift();

    if (step === undefined) {
      throw new Error('ScriptedTransport: no scripted response left');
    }

    if ('fail' in step) {
      throw new TransportError('network', 'scripted network failure');
    }

    return { status: step.status, headers: {}, text: step.body };
  }
}

const OWNER_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const WORKSPACE_ID = '01JWORKSPACE000000000000001';
const WORKSPACE_URL = `https://api.test/v1/workspaces/${WORKSPACE_ID}`;
const KEY = '01JIDEMPOTENCY0000000000001';

/** Детерминированные «ULID»: значение важнее формы, форма проверена в client. */
function sequence(...values: readonly string[]): () => string {
  let index = 0;

  return () => {
    const value = values[index] ?? `01JSEQ${index}`;
    index += 1;

    return value;
  };
}

function workspace(overrides: Readonly<Record<string, unknown>> = {}): string {
  return JSON.stringify({
    id: WORKSPACE_ID,
    kind: 'SHARED',
    lifecycle: 'READY',
    name: 'Дача',
    role: 'OWNER',
    ownerId: OWNER_ID,
    version: 3,
    createdAt: '2026-11-16T09:00:00Z',
    updatedAt: '2026-11-16T09:00:00Z',
    ...overrides,
  });
}

function problem(code: string, status: number): string {
  return JSON.stringify({ code, traceId: `t-${status}`, status });
}

const AUTH: WorkspaceSessionAuth = {
  getAccessToken: () => 'access-1',
  refreshAccess: async () => undefined,
  getEpoch: () => 1,
};

/** Собирает контроллер поверх настоящего клиента и сценарного транспорта. */
function harness(
  steps: ConstructorParameters<typeof ScriptedTransport>[0],
  options: { readonly epoch?: () => number; readonly ulid?: () => string } = {},
) {
  const transport = new ScriptedTransport(steps);
  const auth: WorkspaceSessionAuth = {
    ...AUTH,
    ...(options.epoch === undefined ? {} : { getEpoch: options.epoch }),
  };
  const operations = createWorkspaceLifecycleOperations({
    auth,
    transport,
    apiOrigin: 'https://api.test/v1',
  });

  const controller = createWorkspaceSettingsController(WORKSPACE_ID, {
    load: (id) => operations.getWorkspace(id),
    rename: (input) => operations.renameWorkspace(input),
    remove: (input) => operations.deleteWorkspace(input),
    restore: (input) => operations.restoreWorkspace(input),
    ...(options.ulid === undefined ? {} : { ulid: options.ulid }),
  });

  return { transport, controller };
}

describe('чтение состояния (AC6)', () => {
  it('читает ровно GET /workspaces/{id} и берёт версию из ответа', async () => {
    const { transport, controller } = harness([{ status: 200, body: workspace() }]);

    await controller.open();

    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.method).toBe('GET');
    expect(transport.requests[0]?.url).toBe(WORKSPACE_URL);
    expect(transport.requests[0]?.headers['Content-Type']).toBeUndefined();
    expect(controller.getView()).toMatchObject({
      phase: 'ready',
      lifecycle: 'READY',
      version: 3,
    });
  });

  it('жест обновления — тот же GET, и никакого второго источника статуса', async () => {
    const { transport, controller } = harness([
      { status: 200, body: workspace() },
      { status: 200, body: workspace({ lifecycle: 'DELETING' }) },
    ]);

    await controller.open();
    await controller.refresh();

    expect(transport.requests.map((request) => request.method)).toEqual(['GET', 'GET']);
    expect(controller.getView().phase).toBe('deleting');
  });

  it('ответ старого поколения не применяется (AD-36)', async () => {
    // Первое чтение — до запроса (1), второе — при разборе ответа (2).
    let reads = 0;
    const { controller } = harness([{ status: 200, body: workspace() }], {
      epoch: () => {
        reads += 1;

        return reads === 1 ? 1 : 2;
      },
    });

    await controller.open();

    expect(controller.getView().workspace).toBeNull();
    expect(controller.getView().phase).toBe('loading');
  });

  it('403 на чтении даёт forbidden (AC2)', async () => {
    const { controller } = harness([{ status: 403, body: problem('FORBIDDEN', 403) }]);

    await controller.open();

    expect(controller.getView().phase).toBe('forbidden');
  });

  it('410 на чтении закрывает окно: gone (AC5)', async () => {
    const { transport, controller } = harness([{ status: 410, body: problem('GONE', 410) }]);

    await controller.open();

    expect(transport.requests).toHaveLength(1);
    expect(controller.getView().phase).toBe('gone');
    expect(controller.getView().actions.canRestore).toBe(false);
  });

  it('403 на переименовании — forbidden, а не скрытая кнопка (AC2, AD-11)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: workspace() },
      { status: 403, body: problem('FORBIDDEN', 403) },
    ]);

    await controller.open();
    await controller.rename('Дача 2', true);

    expect(transport.requests).toHaveLength(2);
    expect(controller.getView().phase).toBe('forbidden');
    expect(controller.getView().failure).toMatchObject({
      kind: 'forbidden',
      code: 'FORBIDDEN',
    });
  });
});

describe('переименование (AC1, AC2)', () => {
  it('шлёт один PATCH с merge-patch и ровно {name, version}', async () => {
    const { transport, controller } = harness([
      { status: 200, body: workspace() },
      { status: 200, body: workspace({ name: 'Дача 2', version: 4 }) },
    ]);

    await controller.open();
    await controller.rename('Дача 2', true);

    expect(transport.requests).toHaveLength(2);
    const patch = transport.requests[1];

    expect(patch?.method).toBe('PATCH');
    expect(patch?.url).toBe(WORKSPACE_URL);
    expect(patch?.headers['Content-Type']).toBe('application/merge-patch+json');
    expect(patch?.body).toBe('{"name":"Дача 2","version":3}');
    expect(controller.getView()).toMatchObject({ phase: 'ready', version: 4 });
    expect(controller.getView().conflict).toBe(false);
  });

  it('409 CONFLICT показывает конфликт, перечитывает GET и не повторяет PATCH (AC2)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: workspace() },
      { status: 409, body: problem('CONFLICT', 409) },
      { status: 200, body: workspace({ name: 'Дача 2', version: 5 }) },
    ]);

    await controller.open();
    await controller.rename('Дача 2', true);

    // Ровно три запроса: чтение, PATCH, перечитывание. Второго PATCH нет.
    expect(transport.requests.map((request) => request.method)).toEqual([
      'GET',
      'PATCH',
      'GET',
    ]);
    expect(transport.remaining).toBe(0);
    expect(controller.getView().conflict).toBe(true);
    expect(controller.getView().version).toBe(5);
  });

  it('422 отказ формы: запрос один, версия не подменяется (AC1)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: workspace() },
      { status: 422, body: problem('VALIDATION_FAILED', 422) },
    ]);

    await controller.open();
    await controller.rename('   ', true);

    expect(transport.requests).toHaveLength(2);
    expect(controller.getView().failure?.code).toBe('VALIDATION_FAILED');
    expect(controller.getView().version).toBe(3);
  });

  it('пустое имя до сервера не уходит (AC1)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: workspace() },
    ]);

    await controller.open();
    await controller.rename('', true);

    expect(transport.requests).toHaveLength(1);
    expect(controller.getView().failure).toMatchObject({
      kind: 'blocked',
      code: 'NAME_EMPTY',
    });
  });

  it('PERSONAL: ни одного запроса, и причина названа (AC8, AD-10)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: workspace({ kind: 'PERSONAL' }) },
    ]);

    await controller.open();
    await controller.rename('Другое имя', true);
    await controller.remove(true);
    await controller.restore(true);

    expect(transport.requests).toHaveLength(1);
    expect(controller.getView().failure?.kind).toBe('blocked');
    expect(controller.getView().failure?.text).toBe(WORKSPACE_SETTINGS_REASONS.personal);
  });
});

describe('удаление (AC3)', () => {
  it('шлёт один DELETE с версией и берёт DELETING из ответа', async () => {
    const { transport, controller } = harness([
      { status: 200, body: workspace() },
      { status: 202, body: workspace({ lifecycle: 'DELETING', version: 4 }) },
    ]);

    await controller.open();
    await controller.remove(true);

    expect(transport.requests).toHaveLength(2);
    const deletion = transport.requests[1];

    expect(deletion?.method).toBe('DELETE');
    expect(deletion?.url).toBe(`${WORKSPACE_URL}?version=3`);
    expect(deletion?.body).toBeUndefined();
    expect(controller.getView()).toMatchObject({ phase: 'deleting', lifecycle: 'DELETING' });
  });

  it('повторное нажатие после 202 не отправляет второй DELETE (AC3)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: workspace() },
      { status: 202, body: workspace({ lifecycle: 'DELETING' }) },
    ]);

    await controller.open();
    await controller.remove(true);
    await controller.remove(true);

    expect(transport.requests).toHaveLength(2);
    expect(transport.remaining).toBe(0);
  });

  it('409 на удалении — конфликт версии: показать и перечитать, без повтора (AC3, AD-38)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: workspace() },
      { status: 409, body: problem('CONFLICT', 409) },
      { status: 200, body: workspace({ version: 4 }) },
    ]);

    await controller.open();
    await controller.remove(true);

    // Ровно три запроса: чтение, DELETE, перечитывание. Второго DELETE нет.
    expect(transport.requests.map((request) => request.method)).toEqual([
      'GET',
      'DELETE',
      'GET',
    ]);
    expect(controller.getView().conflict).toBe(true);
    expect(controller.getView().version).toBe(4);
  });

  it('вне AUTHENTICATED удаление не начинается (AD-48)', async () => {
    const { transport, controller } = harness([{ status: 200, body: workspace() }]);

    await controller.open();
    await controller.remove(false);

    expect(transport.requests).toHaveLength(1);
    expect(controller.getView().failure?.code).toBe('NEEDS_NETWORK');
  });
});

describe('восстановление (AC4, AC5)', () => {
  it('при DELETING POST не отправляется, а состояние объясняет запрет (AC4)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: workspace({ lifecycle: 'DELETING' }) },
    ]);

    await controller.open();
    await controller.restore(true);

    expect(transport.requests).toHaveLength(1);
    expect(controller.getView().phase).toBe('deleting');
    expect(controller.getView().actions.restoreBlockedReason).toBe(
      WORKSPACE_SETTINGS_REASONS.deletingRestore,
    );
    expect(controller.getView().failure?.kind).toBe('blocked');
  });

  it('серверный 409 WORKSPACE_DELETION_IN_PROGRESS показан дословно и не повторён (AC4)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: workspace({ lifecycle: 'TOMBSTONED' }) },
      { status: 409, body: problem('WORKSPACE_DELETION_IN_PROGRESS', 409) },
    ]);

    await controller.open();
    await controller.restore(true);

    expect(transport.requests).toHaveLength(2);
    expect(controller.getView().failure).toMatchObject({
      kind: 'deletion-in-progress',
      code: 'WORKSPACE_DELETION_IN_PROGRESS',
      repeatable: false,
    });
    expect(controller.getView().failure?.text).toContain('WORKSPACE_DELETION_IN_PROGRESS');
  });

  it('TOMBSTONED: один POST с {version} и ключом намерения (AC5)', async () => {
    const { transport, controller } = harness(
      [
        { status: 200, body: workspace({ lifecycle: 'TOMBSTONED', version: 7 }) },
        { status: 200, body: workspace({ lifecycle: 'READY', version: 8 }) },
      ],
      { ulid: sequence(KEY) },
    );

    await controller.open();
    await controller.restore(true);

    const restore = transport.requests[1];

    expect(restore?.method).toBe('POST');
    expect(restore?.url).toBe(`${WORKSPACE_URL}/restore`);
    expect(restore?.headers['Idempotency-Key']).toBe(KEY);
    expect(restore?.headers['Content-Type']).toBe('application/json');
    expect(restore?.body).toBe('{"version":7}');
    expect(controller.getView()).toMatchObject({ phase: 'ready', version: 8 });
  });

  it('повтор после сетевого отказа — тот же ключ и то же тело (AC5)', async () => {
    const { transport, controller } = harness(
      [
        { status: 200, body: workspace({ lifecycle: 'TOMBSTONED', version: 7 }) },
        { fail: 'network' },
        { status: 200, body: workspace({ lifecycle: 'READY', version: 8 }) },
      ],
      { ulid: sequence(KEY, '01JSECOND0000000000000001') },
    );

    await controller.open();
    await controller.restore(true);

    expect(controller.getView().failure?.kind).toBe('network');

    await controller.restore(true);

    const [first, second] = [transport.requests[1], transport.requests[2]];

    expect(transport.requests).toHaveLength(3);
    expect(first?.headers['Idempotency-Key']).toBe(KEY);
    expect(second?.headers['Idempotency-Key']).toBe(KEY);
    expect(second?.body).toBe(first?.body);
  });

  it('409 CONFLICT на восстановлении тоже показывает конфликт и перечитывает (AC2, AC5)', async () => {
    const { transport, controller } = harness(
      [
        { status: 200, body: workspace({ lifecycle: 'TOMBSTONED', version: 7 }) },
        { status: 409, body: problem('CONFLICT', 409) },
        { status: 200, body: workspace({ lifecycle: 'TOMBSTONED', version: 8 }) },
      ],
      { ulid: sequence(KEY) },
    );

    await controller.open();
    await controller.restore(true);

    expect(transport.requests.map((request) => request.method)).toEqual([
      'GET',
      'POST',
      'GET',
    ]);
    expect(controller.getView().conflict).toBe(true);
    expect(controller.getView().version).toBe(8);
  });

  it('409 IDEMPOTENCY_KEY_REUSED показывается и не повторяется (AC5)', async () => {    const { transport, controller } = harness(
      [
        { status: 200, body: workspace({ lifecycle: 'TOMBSTONED', version: 7 }) },
        { status: 409, body: problem('IDEMPOTENCY_KEY_REUSED', 409) },
      ],
      { ulid: sequence(KEY) },
    );

    await controller.open();
    await controller.restore(true);

    expect(transport.requests).toHaveLength(2);
    expect(controller.getView().failure).toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
      repeatable: false,
    });
  });

  it('404 на restore даёт error с ручным обновлением, а не окно восстановления (AC5)', async () => {
    const { transport, controller } = harness(
      [
        { status: 200, body: workspace({ lifecycle: 'TOMBSTONED', version: 7 }) },
        { status: 404, body: problem('NOT_FOUND', 404) },
      ],
      { ulid: sequence(KEY) },
    );

    await controller.open();
    await controller.restore(true);

    expect(transport.requests).toHaveLength(2);
    expect(controller.getView().phase).toBe('error');
    expect(controller.getView().actions.canRestore).toBe(false);
    expect(controller.getView().failure).toMatchObject({ kind: 'not-found' });
  });

  it('410 закрывает окно: gone и больше не предлагает восстановление (AC5)', async () => {    const { transport, controller } = harness(
      [
        { status: 200, body: workspace({ lifecycle: 'TOMBSTONED', version: 7 }) },
        { status: 410, body: problem('GONE', 410) },
      ],
      { ulid: sequence(KEY) },
    );

    await controller.open();
    await controller.restore(true);

    expect(controller.getView().phase).toBe('gone');
    expect(controller.getView().actions.canRestore).toBe(false);
    expect(transport.requests).toHaveLength(2);

    // После `410` действие не отправляется вовсе: окно закрыто сервером.
    await controller.restore(true);

    expect(transport.requests).toHaveLength(2);
    expect(transport.remaining).toBe(0);
  });
});
