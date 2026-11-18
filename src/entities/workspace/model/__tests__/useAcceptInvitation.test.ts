/**
 * Контроллер экрана приёма приглашения (E8-S5, AC2–AC6; AD-13, AD-36, AD-38,
 * AD-48).
 *
 * Рендерера в стеке нет, поэтому проводка «экран → запрос → состояние»
 * проверяется контроллером без React: он держит ровно те решения, которые иначе
 * остались бы в разметке.
 *
 * Что доказывается, а не обещается:
 * - ни открытие, ни вставка токена не отправляют запрос: только `submit` (AC2);
 * - тело запроса — ровно текущее значение поля, без пересборки и нормализации;
 * - повторное нажатие и нажатие после успеха не дают второго запроса;
 * - `403`/`409`/`410` — три разных состояния, ни одно не повторяется (AC4);
 * - токен стирается, как только запрос завершился, и не появляется ни в одном
 *   собранном сообщении (AC5, AD-39);
 * - отмена поколения не применяет ни успеха, ни отказа (AD-36);
 * - `dispose` стирает секрет даже посреди запроса.
 */

import { describe, expect, it } from 'vitest';

import { COPY } from '@/shared/config';

import { ApiError, type AcceptInvitationInput, type Workspace } from '@/shared/api';

import {
  createAcceptInvitationController,
  type AcceptInvitationControllerDeps,
} from '../useAcceptInvitation';

const WORKSPACE_ID = '01JWORKSPACE000000000000001';

/** Маркерное значение: в сообщениях и состоянии после завершения его быть не должно. */
const TOKEN = 'MarkerToken0123456789abcdefghijklmnop';

/** Область контракта: ровно обязательные поля `Workspace`. */
const ACCEPTED: Workspace = {
  id: WORKSPACE_ID,
  kind: 'SHARED',
  lifecycle: 'READY',
  name: 'Дача',
  role: 'MEMBER',
  ownerId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
  version: 2,
  createdAt: '2026-11-16T09:00:00Z',
  updatedAt: '2026-11-16T09:00:00Z',
} as Workspace;

/** Значение, которого эта сборка не знает: сервер вправе прислать новое. */
function foreign<T extends string>(value: string): T {
  return value as unknown as T;
}

/** Документ `application/problem+json` как типизированная ошибка. */
function problem(code: string, status: number): ApiError {
  return ApiError.problem({ code: foreign(code), status, traceId: 't-1' });
}

interface Harness {
  readonly controller: ReturnType<typeof createAcceptInvitationController>;
  readonly bodies: AcceptInvitationInput[];
}

/**
 * Контроллер с записью тел запросов.
 *
 * `respond` — что вернуть (или чем отказать) на вызов; он же считает вызовы,
 * потому что второй запрос обнаруживается именно числом тел.
 */
function harness(
  respond: (input: AcceptInvitationInput) => Promise<Workspace> = async () => ACCEPTED,
  initialToken = '',
): Harness {
  const bodies: AcceptInvitationInput[] = [];

  const deps: AcceptInvitationControllerDeps = {
    accept: async (input) => {
      bodies.push(input);

      return { applied: true, workspace: await respond(input) };
    },
  };

  return { controller: createAcceptInvitationController(deps, initialToken), bodies };
}

describe('запрос отправляется только жестом (AC2)', () => {
  it('создание контроллера и вставка токена не шлют запрос', async () => {
    const { controller, bodies } = harness();

    controller.setToken(TOKEN);

    expect(bodies).toHaveLength(0);
    expect(controller.getView().phase).toBe('idle');
    expect(controller.getView().token).toBe(TOKEN);
  });

  it('токен из ссылки попадает в то же поле и всё равно требует подтверждения', () => {
    const { controller, bodies } = harness(undefined, TOKEN);

    expect(controller.getView().token).toBe(TOKEN);
    expect(controller.getView().phase).toBe('idle');
    expect(bodies).toHaveLength(0);
  });

  it('submit отправляет ровно текущее значение поля', async () => {
    const { controller, bodies } = harness();

    controller.setToken(TOKEN);
    await controller.submit(true);

    expect(bodies).toEqual([{ token: TOKEN }]);
  });

  it('невалидная форма не доходит до сервера (AC2)', async () => {
    const { controller, bodies } = harness();

    controller.setToken('a'.repeat(31));
    await controller.submit(true);

    expect(bodies).toHaveLength(0);
    expect(controller.getView().phase).toBe('invalid-token');
    expect(controller.getView().failure?.code).toBe('INVITATION_TOKEN_TOO_SHORT');
    // Запрос не уходил — стирать нечего: пользователь должен увидеть значение,
    // которое правит.
    expect(controller.getView().token).toBe('a'.repeat(31));
  });

  it('пустое поле не шлёт запрос и не выдаёт себя за отказ сервера', async () => {
    const { controller, bodies } = harness();

    await controller.submit(true);

    expect(bodies).toHaveLength(0);
    expect(controller.getView().failure?.code).toBe('INVITATION_TOKEN_EMPTY');
  });

  it('без живой сессии запрос не начинается, токен остаётся в поле (AD-48)', async () => {
    const { controller, bodies } = harness();

    controller.setToken(TOKEN);
    await controller.submit(false);

    expect(bodies).toHaveLength(0);
    expect(controller.getView().failure?.kind).toBe('blocked');
    expect(controller.getView().failure?.code).toBe('NEEDS_NETWORK');
    expect(controller.getView().token).toBe(TOKEN);
  });
});

describe('успех и повтор (AC3, AC5)', () => {
  it('200 — принятая область показана, токен стёрт', async () => {
    const { controller } = harness();

    controller.setToken(TOKEN);
    await controller.submit(true);

    const view = controller.getView();

    expect(view.phase).toBe('accepted');
    expect(view.accepted).toEqual({
      workspaceId: WORKSPACE_ID,
      name: 'Дача',
      role: 'MEMBER',
      roleLabel: COPY.workspaces.member,
      roleSupported: true,
    });
    expect(view.token).toBe('');
    expect(view.tokenIssue).toBe('empty');
  });

  it('второе нажатие и нажатие после успеха не дают второго запроса', async () => {
    const { controller, bodies } = harness();

    controller.setToken(TOKEN);

    await Promise.all([controller.submit(true), controller.submit(true)]);
    await controller.submit(true);

    expect(bodies).toHaveLength(1);
  });

  it('смена поколения не применяет ни успеха, ни отказа, но стирает токен (AD-36)', async () => {
    const bodies: AcceptInvitationInput[] = [];
    const controller = createAcceptInvitationController(
      {
        accept: async (input) => {
          bodies.push(input);

          return { applied: false };
        },
      },
      TOKEN,
    );

    await controller.submit(true);

    const view = controller.getView();

    expect(bodies).toHaveLength(1);
    expect(view.phase).toBe('idle');
    expect(view.accepted).toBeNull();
    expect(view.failure).toBeNull();
    expect(view.token).toBe('');
  });
});

describe('отказы типизированы и не повторяются (AC4)', () => {
  it.each([
    ['forbidden', 'FORBIDDEN', 403],
    ['conflict', 'CONFLICT', 409],
    ['conflict', 'WORKSPACE_DELETION_IN_PROGRESS', 409],
    ['expired', 'GONE', 410],
  ] as const)('`%s` для `%s`', async (phase, code, status) => {
    const bodies: AcceptInvitationInput[] = [];
    const controller = createAcceptInvitationController({
      accept: async (input) => {
        bodies.push(input);

        throw problem(code, status);
      },
    });

    controller.setToken(TOKEN);
    await controller.submit(true);

    const view = controller.getView();

    expect(view.phase).toBe(phase);
    expect(view.failure?.code).toBe(code);
    expect(view.failure?.repeatable).toBe(false);
    // Один запрос: отказа не повторяются автоматически (AD-48).
    expect(bodies).toHaveLength(1);
    // Запрос ушёл — токен израсходован, повтор требует нового ввода (AC5).
    expect(view.token).toBe('');
  });

  it('сетевой отказ помечен повторяемым, но сам не повторяется', async () => {
    const bodies: AcceptInvitationInput[] = [];
    const controller = createAcceptInvitationController({
      accept: async (input) => {
        bodies.push(input);

        throw ApiError.network();
      },
    });

    controller.setToken(TOKEN);
    await controller.submit(true);

    expect(controller.getView().phase).toBe('error');
    expect(controller.getView().failure?.repeatable).toBe(true);
    expect(bodies).toHaveLength(1);
    expect(controller.getView().token).toBe('');
  });

  it('`401` после refresh доходит отказом, а не бесконечным повтором', async () => {
    const bodies: AcceptInvitationInput[] = [];
    const controller = createAcceptInvitationController({
      accept: async (input) => {
        bodies.push(input);

        throw problem('UNAUTHORIZED', 401);
      },
    });

    controller.setToken(TOKEN);
    await controller.submit(true);

    expect(controller.getView().phase).toBe('error');
    expect(controller.getView().failure?.code).toBe('UNAUTHORIZED');
    expect(bodies).toHaveLength(1);
  });

  it('правка поля снимает локальный отказ формы, но не отказ сервера', async () => {
    const { controller } = harness();

    controller.setToken('short');
    await controller.submit(true);
    expect(controller.getView().phase).toBe('invalid-token');

    controller.setToken(TOKEN);
    expect(controller.getView().phase).toBe('idle');
    expect(controller.getView().failure).toBeNull();

    const failing = createAcceptInvitationController({
      accept: async () => {
        throw problem('FORBIDDEN', 403);
      },
    });

    failing.setToken(TOKEN);
    await failing.submit(true);
    failing.setToken(TOKEN);

    // Отказ сервера остаётся на экране, пока пользователь не отправит снова.
    expect(failing.getView().phase).toBe('forbidden');
  });
});

describe('секрет не утекает (AC5; AD-39)', () => {
  it('ни одно собранное сообщение не содержит токена', async () => {
    const messages: string[] = [];

    // Отказы, которые собирает клиент: документ `Problem`, сеть и нарушение формы
    // ответа. Синтетическая ошибка с токеном в тексте сюда не входит намеренно —
    // это сообщение теста, а не сообщение приложения.
    for (const respond of [
      async () => {
        throw problem('FORBIDDEN', 403);
      },
      async () => {
        throw problem('CONFLICT', 409);
      },
      async () => {
        throw problem('GONE', 410);
      },
      async () => {
        throw ApiError.network();
      },
      async () => {
        throw ApiError.invalidResponse(200, 'acceptInvitation must answer 200');
      },
    ]) {
      const controller = createAcceptInvitationController({
        accept: async () => {
          try {
            await respond();
          } catch (error) {
            messages.push((error as Error).message);
            throw error;
          }

          return { applied: true, workspace: ACCEPTED };
        },
      });

      controller.setToken(TOKEN);
      await controller.submit(true);

      const view = controller.getView();

      messages.push(view.failure?.text ?? '');
      expect(view.token).toBe('');
      expect(view.accepted).toBeNull();
    }

    expect(messages.length).toBeGreaterThan(0);

    for (const message of messages) {
      expect(message).not.toContain(TOKEN);
    }
  });

  it('dispose стирает токен даже если запрос не завершился', async () => {
    const bodies: AcceptInvitationInput[] = [];
    const gate: { release: (() => void) | null } = { release: null };

    const controller = createAcceptInvitationController(
      {
        accept: async (input) => {
          bodies.push(input);
          await new Promise<void>((resolve) => {
            gate.release = resolve;
          });

          return { applied: true, workspace: ACCEPTED };
        },
      },
      TOKEN,
    );

    const pending = controller.submit(true);

    expect(controller.getView().phase).toBe('submitting');

    controller.dispose();

    expect(controller.getView().token).toBe('');
    expect(controller.getView().accepted).toBeNull();

    gate.release?.();
    await pending;

    // Ответ пришёл после закрытия экрана: состояние не применяется.
    expect(controller.getView().accepted).toBeNull();
    expect(bodies).toHaveLength(1);
  });

  it('после dispose нажатие не отправляет запрос', async () => {
    const { controller, bodies } = harness(undefined, TOKEN);

    controller.dispose();
    await controller.submit(true);

    expect(bodies).toHaveLength(0);
  });
});
