/**
 * `FakeTransport` — транспорт, объявленный сценарием (AC10).
 *
 * Зачем. Любой HTTP-тест обязан быть детерминированным: «сколько попыток»,
 * «какой заголовок ушёл», «что будет на `Retry-After`» проверяются ответами,
 * которые задал тест, а не сетью. Отсюда три свойства: сценарий ответов по
 * очереди, запись всех запросов и поддержка `AbortSignal`.
 *
 * Файл лежит в `__tests__` и не входит в публичный API среза: тестовый код не
 * должен попадать в бандл приложения.
 */

import {
  TransportError,
  type HttpRequest,
  type HttpResponse,
  type HttpTransport,
} from '../transport';

export interface FakeResponseSpec {
  readonly status: number;
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

/** Отказ транспорта: сеть, таймаут или отмена. */
export interface FakeFailureSpec {
  readonly fail: 'network' | 'timeout' | 'aborted';
}

/** Ответ, который «висит», пока запрос не отменят: проверка `AbortSignal`. */
export interface FakeHangSpec {
  readonly hang: true;
}

export type FakeStep = FakeResponseSpec | FakeFailureSpec | FakeHangSpec;

export interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | undefined;
  readonly signal: AbortSignal | undefined;
}

function isFailure(step: FakeStep): step is FakeFailureSpec {
  return 'fail' in step;
}

function isHang(step: FakeStep): step is FakeHangSpec {
  return 'hang' in step;
}

export class FakeTransport implements HttpTransport {
  readonly requests: RecordedRequest[] = [];
  private readonly steps: FakeStep[];

  constructor(steps: readonly FakeStep[] = []) {
    this.steps = [...steps];
  }

  /** Сколько шагов сценария осталось невостребованными. */
  get remaining(): number {
    return this.steps.length;
  }

  push(...steps: readonly FakeStep[]): void {
    this.steps.push(...steps);
  }

  async request(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push({
      method: request.method,
      url: request.url,
      headers: { ...request.headers },
      body: request.body,
      signal: request.signal,
    });

    if (request.signal?.aborted === true) {
      throw new TransportError('aborted', 'Request aborted before the fake replied');
    }

    const step = this.steps.shift();
    if (step === undefined) {
      throw new Error('FakeTransport: no scripted response left');
    }

    if (isFailure(step)) {
      throw new TransportError(step.fail, `Fake transport failure: ${step.fail}`);
    }

    if (isHang(step)) {
      return new Promise<HttpResponse>((_resolve, reject) => {
        request.signal?.addEventListener('abort', () => {
          reject(new TransportError('aborted', 'Hanging request aborted'));
        });
      });
    }

    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(step.headers ?? {})) {
      headers[name.toLowerCase()] = value;
    }

    return { status: step.status, headers, text: step.body ?? '' };
  }
}
