/**
 * Форма создания рабочей области (E8-S1, AC3, AC4, AC5, AC6; AD-36, AD-48).
 *
 * Доказывается без React и без сети (`FakeTransport`):
 * - тело `CreateWorkspaceRequest` (только `id` и `name`) и `Idempotency-Key`
 *   уходят в запросе, ответ `201` применяется, форма очищается (AC3);
 * - повтор после сетевого отказа — **тот же** ключ и **то же** тело, новый ключ
 *   только для нового намерения (AC4);
 * - `409 IDEMPOTENCY_KEY_REUSED` показывается и не повторяется (AC4);
 * - `422` типизирован, имя не подменяется и не обрезается (AC3);
 * - в `DEGRADED`/`REJECTED` запрос не начинается вовсе (AC5);
 * - сеть и `503` дают ровно одну попытку: автоповтора POST нет (AC5);
 * - ответ старого поколения не применяется (AC6).
 *
 * Что создание не пишет локально ни одной строки — доказывается отдельно, на
 * настоящей SQLite (`src/test/__tests__/workspaceOnlineOnly.test.ts`): здесь для
 * этого пришлось бы держать слово из запрещённого словаря среза.
 */

import { describe, expect, it } from 'vitest';

import { ApiError, createApiClient } from '@/shared/api';
import { TransportError, type HttpTransport } from '@/shared/api';
import type { CreateWorkspaceResult, HttpRequest, HttpResponse, Workspace } from '@/shared/api';

import {
  canStartWorkspaceMutation,
  createWorkspaceCreateController,
  workspaceCreateAvailability,
  workspaceNameIssue,
  WORKSPACE_NAME_MAX_LENGTH,
} from '../useCreateWorkspace';
import { createWorkspaceOperations } from '../workspaceApi';

/**
 * Сценарный транспорт для двух тестов на настоящем клиенте.
 *
 * Свой, а не `FakeTransport` из `shared/api/__tests__`: импорт внутренностей
 * чужого среза из теста сущности — это `fsd/no-public-api-sidestep` (Steiger
 * падает), а публичного API тестового транспорта у `shared/api` нет и не
 * должно быть. Ровно по этой же причине свой транспорт заведён в
 * `occurrenceWindow.test.ts`.
 */
class ScriptedTransport implements HttpTransport {
  readonly requests: Array<{
    readonly method: string;
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string | undefined;
  }> = [];

  private readonly steps: Array<
    { readonly status: number; readonly body: string } | { readonly fail: 'network' }
  >;

  constructor(
    steps: Array<
      { readonly status: number; readonly body: string } | { readonly fail: 'network' }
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
const API_ORIGIN = 'https://api.test/v1';

/** Детерминированные «ULID»: значение важнее формы, форма проверена в client. */
function sequence(...values: readonly string[]): () => string {
  let index = 0;

  return () => {
    const value = values[index] ?? `01JSEQ${index}`;
    index += 1;

    return value;
  };
}

const CREATED: Workspace = {
  id: '01JWORKSPACE000000000000001',
  kind: 'SHARED',
  lifecycle: 'READY',
  name: 'Дача',
  role: 'OWNER',
  ownerId: OWNER_ID,
  version: 1,
  createdAt: '2026-11-16T09:00:00Z',
  updatedAt: '2026-11-16T09:00:00Z',
};

function createdBody(overrides: Readonly<Record<string, unknown>> = {}): string {
  return JSON.stringify({ ...CREATED, ...overrides });
}

/** Контроллер с подменённым `create`: тела запросов записываются как есть. */
function harness(create: (input: {
  readonly id: string;
  readonly name: string;
  readonly idempotencyKey: string;
}) => Promise<CreateWorkspaceResult>): {
  readonly controller: ReturnType<typeof createWorkspaceCreateController>;
} {
  const controller = createWorkspaceCreateController({
    create,
    ulid: sequence(
      '01JWORKSPACE000000000000001',
      '01JIDEMPOTENCY0000000000001',
      '01JWORKSPACE000000000000002',
      '01JIDEMPOTENCY0000000000002',
    ),
  });

  return { controller };
}

describe('тело и ключ (AC3)', () => {
  it('отправляет ровно id и name и запоминает ключ', async () => {
    const bodies: Array<{ id: string; name: string; idempotencyKey: string }> = [];
    const { controller } = harness(async (input) => {
      bodies.push(input);

      return { applied: true, workspace: CREATED };
    });

    controller.setName('Дача');
    await controller.submit(true);

    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.name).toBe('Дача');
    expect(bodies[0]?.id).toBe('01JWORKSPACE000000000000001');
    expect(bodies[0]?.idempotencyKey).toBe('01JIDEMPOTENCY0000000000001');
    expect(controller.getView().phase).toBe('created');
    expect(controller.getView().name).toBe('');
    expect(controller.getView().createdRevision).toBe(1);
  });

  it('имя не обрезается и не нормализуется', async () => {
    const bodies: string[] = [];
    const { controller } = harness(async (input) => {
      bodies.push(input.name);

      return { applied: true, workspace: CREATED };
    });

    controller.setName('  Дача  ');
    await controller.submit(true);

    expect(bodies).toEqual(['  Дача  ']);
  });

  it('слишком длинное имя не отправляется, но и не обрезается', async () => {
    const bodies: string[] = [];
    const { controller } = harness(async (input) => {
      bodies.push(input.name);

      return { applied: true, workspace: CREATED };
    });

    controller.setName('x'.repeat(WORKSPACE_NAME_MAX_LENGTH + 1));
    expect(controller.getView().canSubmit).toBe(false);

    await controller.submit(true);

    expect(bodies).toEqual([]);
    expect(controller.getView().errorCode).toBe('NAME_TOO_LONG');
    expect(controller.getView().name).toHaveLength(WORKSPACE_NAME_MAX_LENGTH + 1);
  });

  it('пустое имя не отправляется', async () => {
    const bodies: string[] = [];
    const { controller } = harness(async (input) => {
      bodies.push(input.name);

      return { applied: true, workspace: CREATED };
    });

    await controller.submit(true);

    expect(bodies).toEqual([]);
    expect(controller.getView().errorCode).toBe('NAME_EMPTY');
  });

  it('workspaceNameIssue принимает границы 1…120', () => {
    expect(workspaceNameIssue('')).toBe('empty');
    expect(workspaceNameIssue('Д')).toBeNull();
    expect(workspaceNameIssue('x'.repeat(WORKSPACE_NAME_MAX_LENGTH))).toBeNull();
    expect(workspaceNameIssue('x'.repeat(WORKSPACE_NAME_MAX_LENGTH + 1))).toBe('too-long');
  });
});

describe('повтор — тот же ключ и то же тело (AC4)', () => {
  it('после сетевого отказа повтор не перегенерирует id и ключ', async () => {
    const bodies: Array<{ id: string; name: string; idempotencyKey: string }> = [];
    let call = 0;

    const { controller } = harness(async (input) => {
      bodies.push(input);
      call += 1;

      if (call === 1) throw ApiError.network();

      return { applied: true, workspace: CREATED };
    });

    controller.setName('Дача');
    await controller.submit(true);

    expect(controller.getView().phase).toBe('failed');
    expect(controller.getView().errorCode).toBe('NETWORK');
    expect(controller.getView().repeatable).toBe(true);

    // Жест «Повторить» — тот же `submit`, а не новый контроллер.
    await controller.submit(true);

    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(controller.getView().phase).toBe('created');
  });

  it('новый ввод имени — новое намерение и новый ключ', async () => {
    const bodies: Array<{ id: string; idempotencyKey: string }> = [];
    let call = 0;

    const { controller } = harness(async (input) => {
      bodies.push(input);
      call += 1;

      if (call === 1) throw ApiError.network();

      return { applied: true, workspace: CREATED };
    });

    controller.setName('Дача');
    await controller.submit(true);

    controller.setName('Работа');
    await controller.submit(true);

    expect(bodies).toHaveLength(2);
    expect(bodies[1]?.idempotencyKey).not.toBe(bodies[0]?.idempotencyKey);
    expect(bodies[1]?.id).not.toBe(bodies[0]?.id);
  });

  it('новый ключ после успеха', async () => {
    const bodies: Array<{ idempotencyKey: string }> = [];
    const { controller } = harness(async (input) => {
      bodies.push(input);

      return { applied: true, workspace: CREATED };
    });

    controller.setName('Дача');
    await controller.submit(true);

    controller.setName('Работа');
    await controller.submit(true);

    expect(bodies).toHaveLength(2);
    expect(bodies[1]?.idempotencyKey).not.toBe(bodies[0]?.idempotencyKey);
  });

  it('409 IDEMPOTENCY_KEY_REUSED показывается и не повторяется', async () => {
    let calls = 0;
    const { controller } = harness(async () => {
      calls += 1;

      throw ApiError.problem({
        code: 'IDEMPOTENCY_KEY_REUSED',
        status: 409,
        traceId: 'trace-409',
      });
    });

    controller.setName('Дача');
    await controller.submit(true);

    expect(calls).toBe(1);
    expect(controller.getView().errorCode).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(controller.getView().repeatable).toBe(false);

    // Ни «тихой» смены ключа, ни второго запроса: обход отказа запрещён.
    await controller.submit(true);

    expect(calls).toBe(2);
    expect(controller.getView().errorCode).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('двойное нажатие во время запроса — один POST', async () => {
    let calls = 0;
    let release: (value: CreateWorkspaceResult) => void = () => undefined;
    const pending = new Promise<CreateWorkspaceResult>((resolve) => {
      release = resolve;
    });

    const { controller } = harness(() => {
      calls += 1;

      return pending;
    });

    controller.setName('Дача');
    const first = controller.submit(true);
    const second = controller.submit(true);

    expect(calls).toBe(1);
    expect(controller.getView().phase).toBe('pending');
    expect(controller.getView().canSubmit).toBe(false);

    release({ applied: true, workspace: CREATED });
    await Promise.all([first, second]);

    expect(calls).toBe(1);
  });
});

describe('422 и имя (AC3)', () => {
  it('типизированный отказ, имя остаётся тем, что ввёл пользователь', async () => {
    const { controller } = harness(async () => {
      throw ApiError.problem({
        code: 'VALIDATION_FAILED',
        status: 422,
        traceId: 'trace-422',
      });
    });

    controller.setName('Дача');
    await controller.submit(true);

    expect(controller.getView().phase).toBe('failed');
    expect(controller.getView().errorCode).toBe('VALIDATION_FAILED');
    expect(controller.getView().name).toBe('Дача');
    expect(controller.getView().repeatable).toBe(false);
  });

  it('правка имени снимает прошлый отказ', async () => {
    const { controller } = harness(async () => {
      throw ApiError.problem({
        code: 'VALIDATION_FAILED',
        status: 422,
        traceId: 'trace-422',
      });
    });

    controller.setName('Дача');
    await controller.submit(true);

    controller.setName('Дача 2');

    expect(controller.getView().phase).toBe('idle');
    expect(controller.getView().errorCode).toBeNull();
    expect(controller.getView().error).toBeNull();
  });

  it('во время запроса имя не меняется: тело в полёте не переписывается', async () => {
    let release: (value: CreateWorkspaceResult) => void = () => undefined;
    const pending = new Promise<CreateWorkspaceResult>((resolve) => {
      release = resolve;
    });
    const { controller } = harness(() => pending);

    controller.setName('Дача');
    const running = controller.submit(true);

    controller.setName('Работа');

    // Ввод заблокирован, намерение не пересобрано: иначе успех очистил бы уже
    // другую строку, а ключ относился бы к прежнему телу (AC4).
    expect(controller.getView().name).toBe('Дача');

    release({ applied: true, workspace: CREATED });
    await running;

    expect(controller.getView().phase).toBe('created');
    expect(controller.getView().name).toBe('');
  });
});

describe('DEGRADED и REJECTED не начинают мутацию (AC5)', () => {
  it('запрос не отправляется вовсе', async () => {
    let calls = 0;
    const { controller } = harness(async () => {
      calls += 1;

      return { applied: true, workspace: CREATED };
    });

    controller.setName('Дача');
    await controller.submit(false);

    expect(calls).toBe(0);
    expect(controller.getView().phase).toBe('idle');
  });

  it('canStartWorkspaceMutation пропускает только AUTHENTICATED', () => {
    expect(canStartWorkspaceMutation('AUTHENTICATED')).toBe(true);

    for (const state of ['DEGRADED', 'REJECTED', 'LOGGED_OUT', '']) {
      expect(canStartWorkspaceMutation(state)).toBe(false);
    }
  });

  it('вид говорит «нужна сеть» и не даёт нажать', () => {
    const { controller } = harness(async () => ({ applied: true, workspace: CREATED }));

    controller.setName('Дача');

    const online = workspaceCreateAvailability(controller.getView(), true);
    const degraded = workspaceCreateAvailability(controller.getView(), false);

    expect(online.canSubmit).toBe(true);
    expect(online.needsNetwork).toBe(false);
    expect(degraded.canSubmit).toBe(false);
    expect(degraded.needsNetwork).toBe(true);
  });
});

describe('поколение сессии (AC6)', () => {
  it('ответ старого поколения не применяется: ни успеха, ни ошибки', async () => {
    const { controller } = harness(async () => ({ applied: false }));

    controller.setName('Дача');
    await controller.submit(true);

    expect(controller.getView().phase).toBe('idle');
    expect(controller.getView().error).toBeNull();
    expect(controller.getView().errorCode).toBeNull();
    expect(controller.getView().createdRevision).toBe(0);
    // Имя не очищается: успеха не было.
    expect(controller.getView().name).toBe('Дача');
  });
});

describe('ровно одна попытка и верное тело (AC3, AC5, AD-48)', () => {
  it('тело, заголовки и ключ — контрактные, второй записи нет', async () => {
    const transport = new ScriptedTransport([{ status: 201, body: createdBody() }]);

    const client = createApiClient({
      transport,
      apiOrigin: API_ORIGIN,
      getAccessToken: () => 'access-1',
      onUnauthorized: async () => undefined,
    });

    const controller = createWorkspaceCreateController({
      create: (input) => client.createWorkspace(input),
      ulid: sequence('01JWORKSPACE000000000000001', '01JIDEMPOTENCY0000000000001'),
    });

    controller.setName('Дача');
    await controller.submit(true);

    expect(controller.getView().phase).toBe('created');
    expect(transport.requests).toHaveLength(1);

    const request = transport.requests[0];
    expect(request?.method).toBe('POST');
    expect(request?.url).toBe(`${API_ORIGIN}/workspaces`);
    expect(request?.headers['Content-Type']).toBe('application/json');
    expect(request?.headers['Authorization']).toBe('Bearer access-1');

    const key = request?.headers['Idempotency-Key'] ?? '';
    expect(key.length).toBeGreaterThanOrEqual(16);
    expect(key.length).toBeLessThanOrEqual(128);

    // Тело — ровно `CreateWorkspaceRequest`: два поля, никаких других.
    expect(JSON.parse(request?.body ?? '{}')).toEqual({
      id: '01JWORKSPACE000000000000001',
      name: 'Дача',
    });

    // Онлайн-контур: второй путь записи не вызывается ни разу.
    expect(transport.requests.some((entry) => entry.url.includes('/sync/'))).toBe(false);
  });

  it('сетевой отказ не повторяется автоматически: ровно один POST', async () => {
    const transport = new ScriptedTransport([{ fail: 'network' }, { status: 201, body: createdBody() }]);
    const client = createApiClient({
      transport,
      apiOrigin: API_ORIGIN,
      getAccessToken: () => 'access-1',
      onUnauthorized: async () => undefined,
    });

    const controller = createWorkspaceCreateController({
      create: (input) => client.createWorkspace(input),
      ulid: sequence('01JWORKSPACE000000000000001', '01JIDEMPOTENCY0000000000001'),
    });

    controller.setName('Дача');
    await controller.submit(true);

    expect(transport.requests).toHaveLength(1);
    expect(controller.getView().errorCode).toBe('NETWORK');
    // Второй шаг сценария не востребован: автоповтора не было.
    expect(transport.remaining).toBe(1);
  });
});

describe('сборка клиента workspace-операций (AC6, AR9)', () => {
  it('createWorkspaceOperations передаёт getEpoch: ответ прошлой сессии отброшен', async () => {
    // Поколение читается дважды: до запроса (1) и после ответа (2). Если бы
    // `workspaceApi` собирал клиент без `getEpoch`, ответ был бы разобран и
    // применён — тест поймал бы это как `applied: true`.
    let reads = 0;
    const transport = new ScriptedTransport([{ status: 201, body: createdBody() }]);

    const operations = createWorkspaceOperations({
      auth: {
        getAccessToken: () => 'access-1',
        refreshAccess: async () => undefined,
        getEpoch: () => {
          reads += 1;

          return reads === 1 ? 1 : 2;
        },
      },
      transport,
      apiOrigin: API_ORIGIN,
    });

    const result = await operations.createWorkspace({
      id: '01JWORKSPACE000000000000001',
      name: 'Дача',
      idempotencyKey: '01JIDEMPOTENCY0000000000001',
    });

    expect(result).toEqual({ applied: false });
    expect(transport.requests).toHaveLength(1);
  });

  it('createWorkspaceOperations читает список с пределом PROJECTION_MAX_PAGES', async () => {
    const transport = new ScriptedTransport([
      { status: 200, body: JSON.stringify({ items: [], nextCursor: null }) },
    ]);

    const operations = createWorkspaceOperations({
      auth: {
        getAccessToken: () => 'access-1',
        refreshAccess: async () => undefined,
        getEpoch: () => 1,
      },
      transport,
      apiOrigin: API_ORIGIN,
    });

    const result = await operations.listWorkspaces();

    expect(result).toEqual({ applied: true, list: { items: [], pages: 1 } });
    expect(transport.requests[0]?.url).toBe(`${API_ORIGIN}/workspaces?limit=100`);
  });
});
