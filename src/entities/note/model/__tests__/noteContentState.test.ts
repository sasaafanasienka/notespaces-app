/**
 * Ядро состояния контента `entities/note` (AC7, AD-41, AD-50).
 *
 * Тест без рендера и без сети: сеть в ядре отсутствует по построению, а
 * «загрузка» подменяется функцией, которая сообщает результат контентного слоя.
 * Проверяется главное обещание AC7 — состояние контента читается локально и
 * различает «ещё не скачано» и «недоступно», — и то, что отказ загрузки не
 * подменяет уже известное состояние выдуманным.
 */

import { describe, expect, it, vi } from 'vitest';

import type { NoteContentLoadResult, NoteContentState } from '@/shared/lib/content';

import { createNoteContentController } from '../noteContentState';

function controllerWith(options: {
  readonly state?: NoteContentState;
  readonly reason?: 'NOT_FOUND' | 'CONFLICT' | 'SCHEMA_UNSUPPORTED' | null;
  readonly load?: () => Promise<NoteContentLoadResult>;
}): ReturnType<typeof createNoteContentController> {
  return createNoteContentController({
    readState: async () => options.state ?? 'missing',
    readUnavailableReason: () => options.reason ?? null,
    load: options.load,
  });
}

describe('contentState: local reading (AC7)', () => {
  it('reads the state without touching the network', async () => {
    const load = vi.fn(async (): Promise<NoteContentLoadResult> => {
      throw new Error('network must not be used by refresh');
    });
    const controller = controllerWith({ state: 'loaded', load });

    await controller.refresh();

    expect(controller.getSnapshot().contentState).toBe('loaded');
    expect(load).not.toHaveBeenCalled();
  });

  it('keeps "missing" and "unavailable" distinguishable', async () => {
    const missing = controllerWith({ state: 'missing', reason: null });
    await missing.refresh();

    expect(missing.getSnapshot()).toEqual({
      contentState: 'missing',
      unavailableReason: null,
      isLoading: false,
      error: null,
    });

    const unavailable = controllerWith({ state: 'unavailable', reason: 'NOT_FOUND' });
    await unavailable.refresh();

    expect(unavailable.getSnapshot().contentState).toBe('unavailable');
    expect(unavailable.getSnapshot().unavailableReason).toBe('NOT_FOUND');
  });

  it('drops a stale availability reason once the content is loaded', async () => {
    let state: NoteContentState = 'unavailable';
    let reason: 'NOT_FOUND' | null = 'NOT_FOUND';
    const controller = createNoteContentController({
      readState: async () => state,
      readUnavailableReason: () => reason,
    });

    await controller.refresh();
    expect(controller.getSnapshot().unavailableReason).toBe('NOT_FOUND');

    state = 'loaded';
    reason = null;
    await controller.refresh();

    expect(controller.getSnapshot()).toEqual({
      contentState: 'loaded',
      unavailableReason: null,
      isLoading: false,
      error: null,
    });
  });
});

describe('contentState: loading (AC7)', () => {
  it('marks the content unavailable when the loader reports a terminal refusal', async () => {
    let state: NoteContentState = 'missing';
    const controller = createNoteContentController({
      readState: async () => state,
      readUnavailableReason: () => (state === 'unavailable' ? 'CONFLICT' : null),
      load: async () => {
        state = 'unavailable';

        return { kind: 'unavailable', reason: 'CONFLICT', code: 'CONFLICT' };
      },
    });

    await controller.load();

    expect(controller.getSnapshot()).toMatchObject({
      contentState: 'unavailable',
      unavailableReason: 'CONFLICT',
      isLoading: false,
      error: null,
    });
  });

  it('re-reads the state after a successful application', async () => {
    let state: NoteContentState = 'missing';
    const controller = createNoteContentController({
      readState: async () => state,
      load: async () => {
        state = 'loaded';

        return { kind: 'applied', etag: '"ncb1"', title: 'Заголовок', stateBytes: 52, savedRevision: 1, updateBytes: 48 };
      },
    });

    await controller.load();

    expect(controller.getSnapshot().contentState).toBe('loaded');
    expect(controller.getSnapshot().isLoading).toBe(false);
  });

  it('keeps the known state and reports the error when the load fails', async () => {
    const controller = controllerWith({
      state: 'missing',
      load: async () => {
        throw new Error('Network request failed');
      },
    });

    await controller.load();

    expect(controller.getSnapshot()).toEqual({
      contentState: 'missing',
      unavailableReason: null,
      isLoading: false,
      error: 'Network request failed',
    });
  });

  it('remains a read-only refresh when loading is not allowed', async () => {
    const controller = controllerWith({ state: 'missing' });

    await controller.load();

    expect(controller.getSnapshot().contentState).toBe('missing');
    expect(controller.getSnapshot().isLoading).toBe(false);
  });
});

describe('contentState: subscription (AD-41)', () => {
  it('notifies subscribers only when the view actually changes', async () => {
    const controller = controllerWith({ state: 'missing' });
    const listener = vi.fn();
    const unsubscribe = controller.subscribe(listener);

    await controller.refresh();
    expect(listener).not.toHaveBeenCalled();

    await controller.refresh();
    expect(listener).not.toHaveBeenCalled();

    unsubscribe();
    controller.dispose();
  });

  it('stops notifying after unsubscribe and after dispose', async () => {
    let state: NoteContentState = 'missing';
    const controller = createNoteContentController({ readState: async () => state });
    const listener = vi.fn();
    const unsubscribe = controller.subscribe(listener);

    state = 'loaded';
    await controller.refresh();
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    state = 'unavailable';
    await controller.refresh();
    expect(listener).toHaveBeenCalledTimes(1);

    controller.dispose();

    await controller.refresh();
    expect(controller.getSnapshot().contentState).toBe('unavailable');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
