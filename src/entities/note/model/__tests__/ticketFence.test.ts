/**
 * Fence на пути тикета: отозванная заметка не запрашивает тикет (E6-S5, AC3).
 *
 * Проверка стоит в `entities/note` — на композиционном корне, где собирается
 * провайдер: контентный слой не знает про тикеты (это стережёт отдельный страж
 * `shared/api`), а движок realtime не знает про отзыв доступа. Здесь
 * доказывается главное: отказ приходит **из набора fence'а**, а не из HTTP, и
 * после снятия fence тот же провайдер снова работает.
 */

import { afterEach, describe, expect, it } from 'vitest';

import {
  ACCESS_REVOKED_CODE,
  AccessRevokedError,
  fenceNotes,
  resetFenceForTests,
  unfenceNotes,
} from '@/shared/lib/content';

import { withFenceGuard } from '../ticketFence';

const NOTE_ID = '01JNOTE-TICKET-FENCE-1';

afterEach(() => {
  resetFenceForTests();
});

describe('withFenceGuard (AC3)', () => {
  it('refuses before the provider runs and works again after unfence', async () => {
    let calls = 0;
    const provider = {
      async request(noteId: string): Promise<{ socketUrl: string; noteGeneration: number }> {
        calls += 1;
        return {
          socketUrl: `wss://realtime.test/v1/realtime/notes/${noteId}?ticket=T1`,
          noteGeneration: 1,
        };
      },
    };
    const guarded = withFenceGuard(provider);

    fenceNotes([NOTE_ID]);

    let thrown: unknown;
    try {
      await guarded.request(NOTE_ID);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AccessRevokedError);
    expect((thrown as AccessRevokedError).code).toBe(ACCESS_REVOKED_CODE);
    expect((thrown as AccessRevokedError).entityId).toBe(NOTE_ID);
    // Сеть не тронута: отказ пришёл из набора, а не из провайдера (AC3).
    expect(calls).toBe(0);

    unfenceNotes([NOTE_ID]);
    await expect(guarded.request(NOTE_ID)).resolves.toMatchObject({ noteGeneration: 1 });
    expect(calls).toBe(1);
  });
});
