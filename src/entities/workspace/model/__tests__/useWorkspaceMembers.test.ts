/**
 * Контроллер секции участников (E8-S3, AC1–AC5; AD-11, AD-36, AD-48, AD-51).
 *
 * Доказывается без React и без сети (`ScriptedTransport` + настоящий клиент):
 * - чтение идёт ровно `GET /workspaces/{id}/members` без query и без
 *   `Content-Type`, повторное открытие — новый запрос, а не память (AC1);
 * - `204` перечитывает список запросом, а не патчится локально (AC3);
 * - второе нажатие до ответа не отправляет второй `DELETE` (AC3);
 * - строка владельца и роль `MEMBER` не отправляют запрос вовсе (AC5, AC2);
 * - `403`/`404`/`409`/`503` типизированы, `404` перечитывает список,
 *   `409 WORKSPACE_DELETION_IN_PROGRESS` гасит действия (AC4);
 * - ответ старого поколения не применяется (AD-36).
 */

import { describe, expect, it } from 'vitest';

import { COPY } from '@/shared/config';

import {
  createWorkspaceMemberOperations,
  type WorkspaceSessionAuth,
} from '../workspaceApi';
import { createWorkspaceMembersController } from '../useWorkspaceMembers';
import {
  TransportError,
  type HttpRequest,
  type HttpResponse,
  type HttpTransport,
} from '@/shared/api';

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
const MEMBER_ID = '01KMEMBER0000000000000001';
const THIRD_ID = '01JTHIRD0000000000000001';
const WORKSPACE_ID = '01JWORKSPACE000000000000001';
const MEMBERS_URL = `https://api.test/v1/workspaces/${WORKSPACE_ID}/members`;

/** Участник контракта. */
function member(overrides: Readonly<Record<string, unknown>> = {}): string {
  return JSON.stringify({
    workspaceId: WORKSPACE_ID,
    userId: MEMBER_ID,
    email: 'member@example.test',
    role: 'MEMBER',
    joinedAt: '2026-11-16T09:00:00Z',
    ...overrides,
  });
}

/** Ответ `{ items }` контракта: элементы — те же объекты, а не их строки. */
function items(...members: readonly string[]): string {
  return JSON.stringify({
    items: members.map((one) => JSON.parse(one) as unknown),
  });
}

/** Документ `application/problem+json`. */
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
  options: {
    readonly epoch?: () => number;
    readonly role?: 'OWNER' | 'MEMBER';
    readonly currentUserId?: string | null;
  } = {},
) {
  const transport = new ScriptedTransport(steps);
  const auth: WorkspaceSessionAuth = {
    ...AUTH,
    ...(options.epoch === undefined ? {} : { getEpoch: options.epoch }),
  };
  const operations = createWorkspaceMemberOperations({
    auth,
    transport,
    apiOrigin: 'https://api.test/v1',
  });

  const controller = createWorkspaceMembersController(
    WORKSPACE_ID,
    {
      workspace: {
        kind: 'SHARED',
        role: options.role ?? 'OWNER',
        ownerId: OWNER_ID,
      },
      currentUserId:
        options.currentUserId === undefined ? OWNER_ID : options.currentUserId,
    },
    {
      load: (id) => operations.listMembers(id),
      remove: (input) => operations.removeMember(input),
    },
  );

  return { transport, controller };
}

describe('чтение списка (AC1, AC2)', () => {
  it('ровно один GET …/members без query и без Content-Type (AC1)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(member()) },
    ]);

    await controller.open();

    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.method).toBe('GET');
    expect(transport.requests[0]?.url).toBe(MEMBERS_URL);
    expect(transport.requests[0]?.headers['Content-Type']).toBeUndefined();
    expect(transport.requests[0]?.body).toBeUndefined();
    expect(controller.getView().phase).toBe('ready');
    expect(controller.getView().rows[0]?.email).toBe('member@example.test');
  });

  it('повторное открытие — новый запрос: кеша нет (AD-51)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(member()) },
      { status: 200, body: items(member()) },
    ]);

    await controller.open();
    await controller.open();

    expect(transport.requests).toHaveLength(2);
  });

  it('items: [] — фаза empty, а не ошибка (AC1)', async () => {
    const { controller } = harness([{ status: 200, body: items() }]);

    await controller.open();

    expect(controller.getView().phase).toBe('empty');
    expect(controller.getView().rows).toEqual([]);
  });

  it('элемент без обязательного поля — invalid-response и фаза error (AC1)', async () => {
    const { controller } = harness([
      { status: 200, body: items(JSON.stringify({ userId: MEMBER_ID })) },
    ]);

    await controller.open();

    expect(controller.getView().phase).toBe('error');
    expect(controller.getView().failure?.kind).toBe('invalid-response');
  });

  it('403 на чтении — фаза forbidden, а не пустой список (AC2)', async () => {
    const { controller } = harness([
      { status: 403, body: problem('FORBIDDEN', 403) },
    ]);

    await controller.open();

    expect(controller.getView().phase).toBe('forbidden');
    expect(controller.getView().failure?.code).toBe('FORBIDDEN');
  });

  it('роль MEMBER чтение не отменяет: GET всё равно уходит (AC2)', async () => {
    const { transport, controller } = harness(
      [{ status: 200, body: items(member()) }],
      { role: 'MEMBER', currentUserId: MEMBER_ID },
    );

    await controller.open();

    expect(transport.requests.map((request) => request.method)).toEqual(['GET']);
    expect(controller.getView().phase).toBe('ready');
    expect(controller.getView().canRemoveAny).toBe(false);
    expect(controller.getView().rows[0]?.blockedReason).toBe('owner-only');
  });

  it('ответ старого поколения не применяется (AD-36)', async () => {
    let reads = 0;
    const { controller } = harness([{ status: 200, body: items(member()) }], {
      epoch: () => {
        reads += 1;

        return reads === 1 ? 1 : 2;
      },
    });

    await controller.open();

    expect(controller.getView().rows).toEqual([]);
    expect(controller.getView().phase).toBe('loading');
  });
});

describe('удаление участника (AC3, AC4)', () => {
  it('204: один DELETE без тела и без ключа, затем перечитывание (AC3)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(member(), member({ userId: THIRD_ID })) },
      { status: 204, body: '' },
      { status: 200, body: items(member({ userId: THIRD_ID })) },
    ]);

    await controller.open();
    await controller.remove(MEMBER_ID, true);

    expect(transport.requests.map((request) => request.method)).toEqual([
      'GET',
      'DELETE',
      'GET',
    ]);

    const deletion = transport.requests[1];
    expect(deletion?.url).toBe(`${MEMBERS_URL}/${MEMBER_ID}`);
    expect(deletion?.body).toBeUndefined();
    expect(deletion?.headers['Idempotency-Key']).toBeUndefined();
    expect(deletion?.headers['Content-Type']).toBeUndefined();

    // `204` перечитывает список: строка исчезла из подтверждённого ответа.
    expect(controller.getView().rows.map((row) => row.userId)).toEqual([THIRD_ID]);
    expect(controller.getView().pendingUserId).toBeNull();
  });

  it('второе нажатие до ответа не отправляет второй DELETE (AC3)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(member()) },
      { status: 204, body: '' },
      { status: 200, body: items() },
    ]);

    await controller.open();

    const first = controller.remove(MEMBER_ID, true);
    const second = controller.remove(MEMBER_ID, true);

    await Promise.all([first, second]);

    expect(
      transport.requests.filter((request) => request.method === 'DELETE'),
    ).toHaveLength(1);
  });

  it('строка владельца не отправляет запрос вовсе (AC5)', async () => {
    const owner = member({ userId: OWNER_ID, role: 'OWNER' });
    const { transport, controller } = harness([
      { status: 200, body: items(owner) },
    ]);

    await controller.open();
    await controller.remove(OWNER_ID, true);

    expect(transport.requests).toHaveLength(1);
    expect(controller.getView().failure?.kind).toBe('blocked');
    expect(controller.getView().failure?.text).toContain(COPY.workspaces.members.self);
  });

  it('чужой строки в подтверждённом списке нет — запроса нет (AC3)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(member()) },
    ]);

    await controller.open();
    await controller.remove(THIRD_ID, true);

    expect(transport.requests).toHaveLength(1);
  });

  it('без сессии мутация не начинается и это не отказ сервера (AD-48)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(member()) },
    ]);

    await controller.open();
    await controller.remove(MEMBER_ID, false);

    expect(transport.requests).toHaveLength(1);
    expect(controller.getView().failure?.kind).toBe('blocked');
    expect(controller.getView().failure?.code).toBe('NEEDS_NETWORK');
  });

  it('403 на удалении не стирает список и код показан (AC4)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(member()) },
      { status: 403, body: problem('FORBIDDEN', 403) },
    ]);

    await controller.open();
    await controller.remove(MEMBER_ID, true);

    expect(transport.requests).toHaveLength(2);
    expect(controller.getView().phase).toBe('ready');
    expect(controller.getView().rows).toHaveLength(1);
    expect(controller.getView().failure?.kind).toBe('forbidden');
    expect(controller.getView().failureScope).toBe('action');
  });

  it('404 перечитывает список (участника больше нет) (AC4)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(member(), member({ userId: THIRD_ID })) },
      { status: 404, body: problem('NOT_FOUND', 404) },
      { status: 200, body: items(member({ userId: THIRD_ID })) },
    ]);

    await controller.open();
    await controller.remove(MEMBER_ID, true);

    expect(transport.requests.map((request) => request.method)).toEqual([
      'GET',
      'DELETE',
      'GET',
    ]);
    // Успешное перечитывание снимает отказ: список — правда сервера.
    expect(controller.getView().failure).toBeNull();
    expect(controller.getView().rows.map((row) => row.userId)).toEqual([THIRD_ID]);
  });

  it('409 CONFLICT показан и не повторяется (AC4)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(member()) },
      { status: 409, body: problem('CONFLICT', 409) },
    ]);

    await controller.open();
    await controller.remove(MEMBER_ID, true);

    expect(transport.requests).toHaveLength(2);
    expect(controller.getView().failure?.kind).toBe('conflict');
    expect(controller.getView().rows).toHaveLength(1);
  });

  it('409 WORKSPACE_DELETION_IN_PROGRESS гасит действия и не повторяется (AC4)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(member(), member({ userId: THIRD_ID })) },
      { status: 409, body: problem('WORKSPACE_DELETION_IN_PROGRESS', 409) },
    ]);

    await controller.open();
    await controller.remove(MEMBER_ID, true);

    expect(controller.getView().failure?.kind).toBe('deletion-in-progress');
    expect(controller.getView().deletionInProgress).toBe(true);
    expect(controller.getView().canRemoveAny).toBe(false);

    // Действие больше не предлагается: второй запрос не уходит вовсе, а причина
    // названа сагой, а не «незнакомой ролью».
    await controller.remove(THIRD_ID, true);
    expect(
      transport.requests.filter((request) => request.method === 'DELETE'),
    ).toHaveLength(1);
    expect(controller.getView().failure?.text).toContain(
      COPY.workspaces.members.deletionInProgress,
    );
  });

  it('503: отказ с ручным повтором и без автоматического повтора (AC4)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(member()) },
      { status: 503, body: problem('SERVICE_UNAVAILABLE', 503) },
    ]);

    await controller.open();
    await controller.remove(MEMBER_ID, true);

    expect(
      transport.requests.filter((request) => request.method === 'DELETE'),
    ).toHaveLength(1);
    expect(controller.getView().failure?.repeatable).toBe(true);
    expect(controller.getView().phase).toBe('ready');
  });

  it('сетевой отказ: один DELETE, повторяемость названа (AC4)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(member()) },
      { fail: 'network' },
    ]);

    await controller.open();
    await controller.remove(MEMBER_ID, true);

    expect(
      transport.requests.filter((request) => request.method === 'DELETE'),
    ).toHaveLength(1);
    expect(controller.getView().failure?.kind).toBe('network');
    expect(controller.getView().failure?.repeatable).toBe(true);
  });

  it('ответ старого поколения на 204 не перечитывает список (AD-36)', async () => {
    let reads = 0;
    const { transport, controller } = harness(
      [
        { status: 200, body: items(member()) },
        { status: 204, body: '' },
      ],
      {
        epoch: () => {
          reads += 1;

          // Чтение: фиксация (1) и сверка (2) — одно поколение. Удаление:
          // фиксация (3) — уже другое поколение, поэтому ответ на `204` мёртв.
          if (reads <= 2) return 1;

          return reads;
        },
      },
    );

    await controller.open();
    await controller.remove(MEMBER_ID, true);

    expect(transport.requests.map((request) => request.method)).toEqual([
      'GET',
      'DELETE',
    ]);
  });
});
