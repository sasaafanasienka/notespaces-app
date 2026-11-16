/**
 * Контроллер секции приглашений (E8-S4, AC1–AC7; AD-11, AD-13, AD-36, AD-39,
 * AD-48, AD-51).
 *
 * Доказывается без React и без сети (`ScriptedTransport` + настоящий клиент):
 * - чтение идёт ровно `GET …/invitations` без query, повторное открытие — новый
 *   запрос, а не память (AC5);
 * - создание — ровно один `POST` с телом `{email}` и ключом 16…128 (AC2);
 * - повтор после сетевого отказа уходит с тем же ключом и тем же телом, а новый
 *   ключ появляется только после успеха или смены email (AC3);
 * - `409 IDEMPOTENCY_KEY_REUSED` показан и не повторяется, `422` типизирован (AC2, AC3);
 * - `401` — один refresh и ровно одна переигровка с тем же ключом (AC3);
 * - `204` перечитывает список, второе нажатие до ответа второго запроса не шлёт (AC6);
 * - `403` на чтении — фаза `forbidden`, а не пустой список (AC5);
 * - `409 WORKSPACE_DELETION_IN_PROGRESS` гасит действия (AC4);
 * - ответ старого поколения не применяется (AD-36);
 * - email не уходит ни в отказ, ни в имя теста (AD-39).
 */

import { describe, expect, it } from 'vitest';

import { TransportError, type HttpRequest, type HttpResponse, type HttpTransport } from '@/shared/api';

import {
  createWorkspaceInvitationOperations,
  type WorkspaceSessionAuth,
} from '../workspaceApi';
import { createWorkspaceInvitationsController } from '../useWorkspaceInvitations';
import { WORKSPACE_INVITATIONS_REASONS } from '../invitationsState';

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

const WORKSPACE_ID = '01JWORKSPACE000000000000001';
const INVITATION_ID = '01JINVITATION00000000000001';
const OTHER_INVITATION_ID = '01JINVITATION00000000000002';
const INVITATIONS_URL = `https://api.test/v1/workspaces/${WORKSPACE_ID}/invitations`;
const INVITATION_URL = `${INVITATIONS_URL}/${INVITATION_ID}`;
const INVITED_EMAIL = 'friend@example.test';

/** Приглашение контракта. */
function invitation(overrides: Readonly<Record<string, unknown>> = {}): string {
  return JSON.stringify({
    id: INVITATION_ID,
    workspaceId: WORKSPACE_ID,
    email: INVITED_EMAIL,
    status: 'PENDING',
    expiresAt: '2026-11-23T09:00:00Z',
    createdAt: '2026-11-16T09:00:00Z',
    ...overrides,
  });
}

/** Ответ `{ items }` контракта: элементы — те же объекты, а не их строки. */
function items(...rows: readonly string[]): string {
  return JSON.stringify({ items: rows.map((one) => JSON.parse(one) as unknown) });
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

/** Детерминированные ULID: ключ намерения виден в тесте, но не генерируется им. */
function ulidSequence(...values: readonly string[]): () => string {
  let index = 0;

  return () => {
    const value = values[Math.min(index, values.length - 1)] ?? 'x';
    index += 1;

    return value;
  };
}

/** Собирает контроллер поверх настоящего клиента и сценарного транспорта. */
function harness(
  steps: ConstructorParameters<typeof ScriptedTransport>[0],
  options: {
    readonly epoch?: () => number;
    readonly keys?: readonly string[];
  } = {},
) {
  const transport = new ScriptedTransport(steps);
  const auth: WorkspaceSessionAuth = {
    ...AUTH,
    ...(options.epoch === undefined ? {} : { getEpoch: options.epoch }),
  };
  const operations = createWorkspaceInvitationOperations({
    auth,
    transport,
    apiOrigin: 'https://api.test/v1',
  });

  const controller = createWorkspaceInvitationsController(WORKSPACE_ID, {
    load: (id) => operations.listInvitations(id),
    create: (input) => operations.createInvitation(input),
    revoke: (input) => operations.revokeInvitation(input),
    ulid: ulidSequence(
      ...(options.keys ?? [
        '01JKEY0000000000000000001',
        '01JKEY0000000000000000002',
        '01JKEY0000000000000000003',
      ]),
    ),
  });

  return { transport, controller };
}

describe('чтение списка (AC5)', () => {
  it('ровно один GET …/invitations без query и без Content-Type', async () => {
    const { transport, controller } = harness([{ status: 200, body: items(invitation()) }]);

    await controller.open();

    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.method).toBe('GET');
    expect(transport.requests[0]?.url).toBe(INVITATIONS_URL);
    expect(transport.requests[0]?.headers['Content-Type']).toBeUndefined();
    expect(transport.requests[0]?.body).toBeUndefined();
    expect(controller.getView().phase).toBe('ready');
    expect(controller.getView().rows[0]?.status).toBe('PENDING');
  });

  it('повторное открытие — новый запрос: кеша нет (AD-51)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(invitation()) },
      { status: 200, body: items(invitation()) },
    ]);

    await controller.open();
    await controller.open();

    expect(transport.requests).toHaveLength(2);
  });

  it('items: [] — фаза empty, а не ошибка, и форма всё равно доступна', async () => {
    const { controller } = harness([{ status: 200, body: items() }]);

    await controller.open();

    const view = controller.getView();
    expect(view.phase).toBe('empty');
    expect(view.listRead).toBe(true);
    expect(view.rows).toEqual([]);
  });

  it('403 на чтении — фаза forbidden, а не пустой список (AD-11)', async () => {
    const { controller } = harness([{ status: 403, body: problem('FORBIDDEN', 403) }]);

    await controller.open();

    const view = controller.getView();
    expect(view.phase).toBe('forbidden');
    expect(view.failure?.code).toBe('FORBIDDEN');
    expect(view.listRead).toBe(false);
  });

  it('409 CONFLICT на чтении — error с кодом, а не пустой список', async () => {
    const { controller } = harness([{ status: 409, body: problem('CONFLICT', 409) }]);

    await controller.open();

    expect(controller.getView().phase).toBe('error');
    expect(controller.getView().failure?.kind).toBe('conflict');
  });
});

describe('создание приглашения (AC2, AC3)', () => {
  it('шлёт тело ровно {email}, Content-Type и Idempotency-Key из намерения', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items() },
      { status: 201, body: invitation() },
      { status: 200, body: items(invitation()) },
    ]);

    await controller.open();
    controller.setEmail(INVITED_EMAIL);
    await controller.submit(true);

    expect(transport.requests).toHaveLength(3);

    const post = transport.requests[1];
    expect(post?.method).toBe('POST');
    expect(post?.url).toBe(INVITATIONS_URL);
    expect(post?.body).toBe(JSON.stringify({ email: INVITED_EMAIL }));
    expect(post?.headers['Content-Type']).toBe('application/json');
    expect(post?.headers['Idempotency-Key']?.length).toBeGreaterThanOrEqual(16);
    expect(post?.headers['Idempotency-Key']?.length).toBeLessThanOrEqual(128);

    // `201` перечитывает список, а не патчит его (AD-51).
    expect(transport.requests[2]?.method).toBe('GET');
    const view = controller.getView();
    expect(view.creating).toBe(false);
    expect(view.email).toBe('');
    expect(view.rows).toHaveLength(1);
  });

  it('повтор после сетевого отказа — тот же ключ и то же тело (AC3)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items() },
      { fail: 'network' },
      { status: 201, body: invitation() },
      { status: 200, body: items(invitation()) },
    ]);

    await controller.open();
    controller.setEmail(INVITED_EMAIL);

    await controller.submit(true);
    expect(controller.getView().failure?.kind).toBe('network');
    expect(controller.getView().failure?.repeatable).toBe(true);

    await controller.submit(true);

    const first = transport.requests[1];
    const second = transport.requests[2];
    expect(second?.method).toBe('POST');
    expect(second?.body).toBe(first?.body);
    expect(second?.headers['Idempotency-Key']).toBe(first?.headers['Idempotency-Key']);
    expect(transport.requests.filter((one) => one.method === 'POST')).toHaveLength(2);
  });

  it('смена email начинает новое намерение: новый ключ и новое тело (AC3)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items() },
      { fail: 'network' },
      { fail: 'network' },
    ]);

    await controller.open();
    controller.setEmail(INVITED_EMAIL);
    await controller.submit(true);

    controller.setEmail('other@example.test');
    await controller.submit(true);

    const first = transport.requests[1];
    const second = transport.requests[2];
    expect(second?.headers['Idempotency-Key']).not.toBe(first?.headers['Idempotency-Key']);
    expect(second?.body).toBe(JSON.stringify({ email: 'other@example.test' }));
  });

  it('после успеха новый email получает новый ключ (AC3)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items() },
      { status: 201, body: invitation() },
      { status: 200, body: items(invitation()) },
      { status: 201, body: invitation({ id: OTHER_INVITATION_ID }) },
      { status: 200, body: items(invitation(), invitation({ id: OTHER_INVITATION_ID })) },
    ]);

    await controller.open();
    controller.setEmail(INVITED_EMAIL);
    await controller.submit(true);
    controller.setEmail('other@example.test');
    await controller.submit(true);

    const posts = transport.requests.filter((one) => one.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(posts[1]?.headers['Idempotency-Key']).not.toBe(
      posts[0]?.headers['Idempotency-Key'],
    );
  });

  it('409 IDEMPOTENCY_KEY_REUSED показывается и не повторяется (AC3, AD-38)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items() },
      { status: 409, body: problem('IDEMPOTENCY_KEY_REUSED', 409) },
    ]);

    await controller.open();
    controller.setEmail(INVITED_EMAIL);
    await controller.submit(true);

    const view = controller.getView();
    expect(view.failure?.kind).toBe('idempotency-reused');
    expect(view.failure?.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(view.failure?.repeatable).toBe(false);
    // Ключ не меняется «на удачу», второго запроса нет.
    expect(transport.requests.filter((one) => one.method === 'POST')).toHaveLength(1);
    expect(controller.getView().email).toBe(INVITED_EMAIL);
  });

  it('422 VALIDATION_FAILED типизирован и email не подменяется (AC2)', async () => {
    const { controller } = harness([
      { status: 200, body: items() },
      { status: 422, body: problem('VALIDATION_FAILED', 422) },
    ]);

    await controller.open();
    controller.setEmail(INVITED_EMAIL);
    await controller.submit(true);

    const view = controller.getView();
    expect(view.failure?.kind).toBe('validation');
    expect(view.failure?.code).toBe('VALIDATION_FAILED');
    expect(view.email).toBe(INVITED_EMAIL);
    expect(view.failure?.text).not.toContain('@');
  });

  it('401 — один refresh и ровно одна переигровка с тем же ключом (AC3)', async () => {
    let refreshes = 0;
    const transport = new ScriptedTransport([
      { status: 200, body: items() },
      { status: 401, body: problem('UNAUTHORIZED', 401) },
      { status: 201, body: invitation() },
      { status: 200, body: items(invitation()) },
    ]);
    const auth: WorkspaceSessionAuth = {
      getAccessToken: () => 'access-1',
      refreshAccess: async () => {
        refreshes += 1;
      },
      getEpoch: () => 1,
    };
    const operations = createWorkspaceInvitationOperations({
      auth,
      transport,
      apiOrigin: 'https://api.test/v1',
    });
    const controller = createWorkspaceInvitationsController(WORKSPACE_ID, {
      load: (id) => operations.listInvitations(id),
      create: (input) => operations.createInvitation(input),
      revoke: (input) => operations.revokeInvitation(input),
      ulid: ulidSequence('01JKEY0000000000000000001'),
    });

    await controller.open();
    controller.setEmail(INVITED_EMAIL);
    await controller.submit(true);

    expect(refreshes).toBe(1);
    const posts = transport.requests.filter((one) => one.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(posts[1]?.headers['Idempotency-Key']).toBe(posts[0]?.headers['Idempotency-Key']);
    expect(posts[1]?.body).toBe(posts[0]?.body);
  });
});

describe('проверка формы (AC1)', () => {
  it('не отправляет запрос для невалидного email и называет причину', async () => {
    const { transport, controller } = harness([{ status: 200, body: items() }]);

    await controller.open();
    controller.setEmail('друг@example.com');
    await controller.submit(true);

    expect(transport.requests.filter((one) => one.method === 'POST')).toHaveLength(0);
    expect(controller.getView().failure?.code).toBe('EMAIL_NOT_ASCII');
    expect(controller.getView().email).toBe('друг@example.com');
  });

  it('правка поля снимает прошлый отказ формы', async () => {
    const { controller } = harness([{ status: 200, body: items() }]);

    await controller.open();
    controller.setEmail('friend@@example.test');
    await controller.submit(true);
    expect(controller.getView().failure?.kind).toBe('blocked');

    controller.setEmail('friend@example.test');
    expect(controller.getView().failure).toBeNull();
    expect(controller.getView().canSubmit).toBe(true);
  });

  it('без живой сессии запрос не начинается (AD-48)', async () => {
    const { transport, controller } = harness([{ status: 200, body: items() }]);

    await controller.open();
    controller.setEmail(INVITED_EMAIL);
    await controller.submit(false);

    expect(transport.requests.filter((one) => one.method === 'POST')).toHaveLength(0);
    expect(controller.getView().failure?.code).toBe('NEEDS_NETWORK');
  });
});

describe('отзыв приглашения (AC6)', () => {
  it('ровно один DELETE без тела и без ключа, затем перечитывание списка', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(invitation()) },
      { status: 204, body: '' },
      { status: 200, body: items() },
    ]);

    await controller.open();
    await controller.revoke(INVITATION_ID, true);

    expect(transport.requests).toHaveLength(3);

    const remove = transport.requests[1];
    expect(remove?.method).toBe('DELETE');
    expect(remove?.url).toBe(INVITATION_URL);
    expect(remove?.body).toBeUndefined();
    expect(remove?.headers['Idempotency-Key']).toBeUndefined();
    expect(remove?.headers['Content-Type']).toBeUndefined();

    expect(transport.requests[2]?.method).toBe('GET');
    expect(controller.getView().phase).toBe('empty');
  });

  it('204 при «already inactive» — тоже успех и перечитывает список', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(invitation({ status: 'PENDING' })) },
      { status: 204, body: '' },
      { status: 200, body: items(invitation({ status: 'REVOKED' })) },
    ]);

    await controller.open();
    await controller.revoke(INVITATION_ID, true);

    expect(transport.requests).toHaveLength(3);
    expect(controller.getView().failure).toBeNull();
    expect(controller.getView().rows[0]?.status).toBe('REVOKED');
  });

  it('второе нажатие до ответа второго запроса не шлёт (AC6)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(invitation()) },
      { status: 204, body: '' },
      { status: 200, body: items() },
    ]);

    await controller.open();
    const first = controller.revoke(INVITATION_ID, true);
    const second = controller.revoke(INVITATION_ID, true);
    await Promise.all([first, second]);

    expect(transport.requests.filter((one) => one.method === 'DELETE')).toHaveLength(1);
  });

  it('404 перечитывает список и показывает отказ', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(invitation()) },
      { status: 404, body: problem('NOT_FOUND', 404) },
      { status: 200, body: items() },
    ]);

    await controller.open();
    await controller.revoke(INVITATION_ID, true);

    expect(transport.requests).toHaveLength(3);
    expect(controller.getView().failure?.kind).toBe('not-found');
    expect(controller.getView().phase).toBe('empty');
  });

  it.each([
    ['FORBIDDEN', 403],
    ['CONFLICT', 409],
    ['WORKSPACE_DELETION_IN_PROGRESS', 409],
  ] as const)('%s на отзыве типизирован и не повторяется', async (code, status) => {
    const { transport, controller } = harness([
      { status: 200, body: items(invitation()) },
      { status, body: problem(code, status) },
    ]);

    await controller.open();
    await controller.revoke(INVITATION_ID, true);

    expect(controller.getView().failure?.code).toBe(code);
    expect(transport.requests.filter((one) => one.method === 'DELETE')).toHaveLength(1);
  });

  it('409 WORKSPACE_DELETION_IN_PROGRESS гасит действия до смены статуса (AC4)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(invitation()) },
      { status: 409, body: problem('WORKSPACE_DELETION_IN_PROGRESS', 409) },
    ]);

    await controller.open();
    await controller.revoke(INVITATION_ID, true);

    const view = controller.getView();
    expect(view.deletionInProgress).toBe(true);
    expect(view.rows[0]?.revocable).toBe(false);
    expect(view.canSubmit).toBe(false);
    expect(view.failure?.kind).toBe('deletion-in-progress');

    // Контроллер тоже не отправляет: иначе кнопка была бы единственной защитой,
    // а прямой вызов вернул бы тот же `409` (AC4).
    controller.setEmail(INVITED_EMAIL);
    await controller.submit(true);
    expect(transport.requests.filter((one) => one.method === 'POST')).toHaveLength(0);
    expect(controller.getView().failure?.text).toBe(
      WORKSPACE_INVITATIONS_REASONS.deletionInProgress,
    );
  });

  it('не отзывает строку, которой нет в прочитанном списке (AC6)', async () => {
    const { transport, controller } = harness([{ status: 200, body: items(invitation()) }]);

    await controller.open();
    await controller.revoke(OTHER_INVITATION_ID, true);

    expect(transport.requests.filter((one) => one.method === 'DELETE')).toHaveLength(0);
  });

  it('не предлагает отзыв для неактивного приглашения (AC6, AD-38)', async () => {
    const { transport, controller } = harness([
      { status: 200, body: items(invitation({ status: 'ACCEPTED' })) },
    ]);

    await controller.open();
    await controller.revoke(INVITATION_ID, true);

    expect(transport.requests.filter((one) => one.method === 'DELETE')).toHaveLength(0);
    expect(controller.getView().failure?.kind).toBe('blocked');
    // Причина — «отзывать нечего», а не «нет доступа»: роль здесь ни при чём.
    expect(controller.getView().failure?.text).toBe(
      WORKSPACE_INVITATIONS_REASONS.notPending,
    );
  });
});

describe('поколение сессии (AD-36)', () => {
  it('ответ старого поколения не применяется ни списком, ни созданием', async () => {
    let reads = 0;
    const { controller, transport } = harness(
      [
        { status: 200, body: items(invitation()) },
        { status: 201, body: invitation() },
      ],
      {
        epoch: () => {
          reads += 1;

          return reads % 2 === 1 ? 7 : 8;
        },
      },
    );

    await controller.open();
    expect(controller.getView().phase).toBe('loading');
    expect(controller.getView().listRead).toBe(false);

    controller.setEmail(INVITED_EMAIL);
    await controller.submit(true);

    expect(controller.getView().email).toBe(INVITED_EMAIL);
    expect(transport.requests.filter((one) => one.method === 'POST')).toHaveLength(1);
  });
});
