/**
 * Ядро создания заметки (E6-S8, AC1, AC6; AD-24, AD-48).
 *
 * Проверяются решения, а не вёрстка: повторное нажатие не даёт второго
 * черновика, отказ становится текстом без контента, а успешное создание
 * перечитывает список через обработчик экрана.
 */

import { describe, expect, it, vi } from 'vitest';

import { COPY } from '@/shared/config';

import {
  createCreateNoteController,
  describeCreateNoteFailure,
  EMPTY_CREATE_NOTE_STATE,
  reduceCreateNote,
} from '../createNoteState';

describe('reduceCreateNote', () => {
  it('идёт idle → creating → created', () => {
    const creating = reduceCreateNote(EMPTY_CREATE_NOTE_STATE, { type: 'pressed' });

    expect(creating).toEqual({ status: 'creating', noteId: null, error: null });

    const created = reduceCreateNote(creating, { type: 'created', noteId: 'note-1' });

    expect(created).toEqual({ status: 'created', noteId: 'note-1', error: null });
  });

  it('второе нажатие во время создания не начинает второе действие (AC1)', () => {
    const creating = reduceCreateNote(EMPTY_CREATE_NOTE_STATE, { type: 'pressed' });

    expect(reduceCreateNote(creating, { type: 'pressed' })).toBe(creating);
  });

  it('отказ и сброс возвращают экран в рабочее состояние', () => {
    const failed = reduceCreateNote(
      { status: 'creating', noteId: null, error: null },
      { type: 'failed', message: 'нет базы' },
    );

    expect(failed).toEqual({ status: 'error', noteId: null, error: 'нет базы' });
    expect(reduceCreateNote(failed, { type: 'reset' })).toEqual(EMPTY_CREATE_NOTE_STATE);
  });
});

describe('createCreateNoteController', () => {
  it('создаёт один черновик на одно нажатие и уведомляет экран', async () => {
    const create = vi.fn(async () => ({ noteId: 'note-1', commandId: 'cmd-1', stateBytes: 12 }));
    const onCreated = vi.fn();
    const controller = createCreateNoteController({ create, onCreated });

    const [first, second] = await Promise.all([controller.run(), controller.run()]);

    expect(create).toHaveBeenCalledTimes(1);
    expect(second).toBeNull();
    expect(first).toBe('note-1');
    expect(onCreated).toHaveBeenCalledWith('note-1');
    expect(controller.getState()).toEqual({ status: 'created', noteId: 'note-1', error: null });

    controller.dispose();
  });

  it('отказ не бросает наружу и не оставляет состояние в полёте', async () => {
    const controller = createCreateNoteController({
      create: async () => {
        throw new Error('OUTBOX_UNSUPPORTED_COMMAND');
      },
    });

    await expect(controller.run()).resolves.toBeNull();
    expect(controller.getState().status).toBe('error');
    expect(controller.getState().error).toBe('OUTBOX_UNSUPPORTED_COMMAND');

    controller.dispose();
  });
});

describe('describeCreateNoteFailure', () => {
  it('не отдаёт пустой текст и не притворяется успехом', () => {
    expect(describeCreateNoteFailure(new Error('  '))).toBe(COPY.notes.createFailed);
    expect(describeCreateNoteFailure('что-то')).toBe(COPY.notes.createFailed);
    expect(describeCreateNoteFailure(new Error('база недоступна'))).toBe('база недоступна');
  });
});
