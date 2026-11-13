/**
 * Жизненный цикл зеркала в виджете (E4-S2, AC4, AC5; AD-27, NFR2, NFR7).
 *
 * Проверяется чистая модель, без WebView и таймеров: сообщение `ready` — это
 * единственный повод отдать документ, отказы не меняют состояние, отказ WebView
 * переводит виджет в нативный read-only, а пересоздание зеркала заново просит
 * состояние у нативного документа.
 */

import { describe, expect, it, vi } from 'vitest';

import { EDITOR_MIRROR_CLIENT_ID_GLOBAL } from '@/shared/config';

import {
  createEditorHost,
  type EditorHostBridge,
  type EditorHostOutcome,
} from '../editorHost';

interface FakeBridge {
  readonly bridge: EditorHostBridge;
  /** Отправляет «живое» обновление нативного документа в наблюдателя. */
  emit(messages: readonly string[]): void;
  isAttached(): boolean;
  readonly attachments: number[];
}

function createFakeBridge(options: {
  readonly document?: readonly string[];
  readonly outcome?: (raw: unknown) => EditorHostOutcome;
} = {}): FakeBridge {
  let observer: ((messages: readonly string[]) => void) | null = null;
  const attachments: number[] = [];

  const bridge: EditorHostBridge = {
    mirrorClientId: 777,
    encodeDocument: () => options.document ?? ['document-1', 'end'],
    receive: options.outcome ?? (() => ({ kind: 'ready' })),
    observe: (listener) => {
      attachments.push(attachments.length + 1);
      observer = listener;

      return () => {
        observer = null;
      };
    },
  };

  return {
    bridge,
    attachments,
    emit: (messages) => observer?.(messages),
    isAttached: () => observer !== null,
  };
}

function createHost(bridge: EditorHostBridge): {
  readonly host: ReturnType<typeof createEditorHost>;
  readonly sent: string[];
} {
  const sent: string[] = [];

  return {
    host: createEditorHost({ bridge, send: (message) => sent.push(message) }),
    sent,
  };
}

describe('модель виджета editor-host', () => {
  it('стартует в loading и внедряет clientID зеркала до загрузки', () => {
    const { host } = createHost(createFakeBridge().bridge);

    expect(host.getState().status).toBe('loading');
    expect(host.getState().reloadCount).toBe(0);
    expect(host.injectedJavaScript()).toContain(EDITOR_MIRROR_CLIENT_ID_GLOBAL);
    expect(host.injectedJavaScript()).toContain('777');
  });

  it('отдаёт документ только после ready зеркала', () => {
    const fake = createFakeBridge();
    const { host, sent } = createHost(fake.bridge);

    expect(sent).toEqual([]);

    host.handleMessage('ready');

    expect(host.getState().status).toBe('ready');
    expect(sent).toEqual(['document-1', 'end']);
  });

  it('передаёт живые обновления только после ready', () => {
    const fake = createFakeBridge();
    const { host, sent } = createHost(fake.bridge);

    host.attach();
    fake.emit(['early-update']);

    expect(sent).toEqual([]);

    host.handleMessage('ready');
    sent.length = 0;
    fake.emit(['live-1', 'live-end']);

    expect(sent).toEqual(['live-1', 'live-end']);
  });

  it('считает применённые апдейты и не отправляет ничего сам', () => {
    const fake = createFakeBridge({
      outcome: (raw) => (raw === 'ready' ? { kind: 'ready' } : { kind: 'applied' }),
    });
    const { host, sent } = createHost(fake.bridge);

    host.handleMessage('ready');
    sent.length = 0;
    host.handleMessage('update');
    host.handleMessage('update');

    expect(host.getState().applied).toBe(2);
    expect(host.getState().refused).toBe(0);
    expect(sent).toEqual([]);
  });

  it('запоминает код отказа, не меняя статус и ничего не отправляя', () => {
    const fake = createFakeBridge({
      outcome: (raw) =>
        raw === 'ready' ? { kind: 'ready' } : { kind: 'refused', code: 'UNSUPPORTED' },
    });
    const { host, sent } = createHost(fake.bridge);

    host.handleMessage('ready');
    sent.length = 0;
    host.handleMessage('bad');

    expect(host.getState().refused).toBe(1);
    expect(host.getState().lastRefusalCode).toBe('UNSUPPORTED');
    expect(host.getState().status).toBe('ready');
    expect(sent).toEqual([]);
  });

  it('считает отказом исключение порта, а не роняет обработчик', () => {
    const fake = createFakeBridge({
      outcome: () => {
        throw new Error('port failed');
      },
    });
    const { host } = createHost(fake.bridge);

    expect(() => host.handleMessage('boom')).not.toThrow();
    expect(host.getState().lastRefusalCode).toBe('MALFORMED');
  });

  it('при отказе WebView уходит в нативный read-only и снимает подписку', () => {
    const fake = createFakeBridge();
    const { host, sent } = createHost(fake.bridge);

    host.attach();
    host.handleMessage('ready');
    sent.length = 0;
    host.handleFailure();

    expect(host.getState().status).toBe('unavailable');
    expect(fake.isAttached()).toBe(false);

    fake.emit(['after-failure']);

    expect(sent).toEqual([]);
  });

  it('пересоздаёт зеркало и снова просит состояние из нативного документа', () => {
    const fake = createFakeBridge();
    const { host, sent } = createHost(fake.bridge);

    host.attach();
    host.handleMessage('ready');
    host.reload();

    expect(host.getState().status).toBe('loading');
    expect(host.getState().reloadCount).toBe(1);
    expect(fake.isAttached()).toBe(true);

    sent.length = 0;
    host.handleMessage('ready');

    expect(host.getState().status).toBe('ready');
    expect(sent).toEqual(['document-1', 'end']);
  });

  it('уведомляет подписчиков только при реальном изменении', () => {
    const fake = createFakeBridge({ outcome: () => ({ kind: 'applied' }) });
    const { host } = createHost(fake.bridge);
    const listener = vi.fn();
    const unsubscribe = host.subscribe(listener);

    host.handleMessage('ready');
    host.handleMessage('update');

    expect(listener).toHaveBeenCalledTimes(2);

    host.handleMessage('update');
    host.handleMessage('update');

    expect(listener).toHaveBeenCalledTimes(4);

    unsubscribe();
    host.handleMessage('update');

    expect(listener).toHaveBeenCalledTimes(4);
  });

  it('не зависит от таймеров: в модели нет ни одного планировщика', async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const fake = createFakeBridge();
    const { host } = createHost(fake.bridge);

    host.attach();
    host.handleMessage('ready');
    host.reload();
    host.handleMessage('ready');
    host.handleFailure();

    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(setIntervalSpy).not.toHaveBeenCalled();

    setTimeoutSpy.mockRestore();
    setIntervalSpy.mockRestore();
  });
});
