/**
 * РўСЂР°РЅСЃРїРѕСЂС‚ HTTP: РјРёРЅРёРјР°Р»СЊРЅС‹Р№ РєРѕРЅС‚СЂР°РєС‚ Рё РѕРґРЅР° СЂРµР°Р»РёР·Р°С†РёСЏ РїРѕРІРµСЂС… `fetch`.
 *
 * РўСЂР°РЅСЃРїРѕСЂС‚ РѕС‚РґР°С‘С‚ `{ status, headers, text }` Рё РЅРёС‡РµРіРѕ РЅРµ СЂР°Р·Р±РёСЂР°РµС‚ (AC3).
 * РРјРµРЅРЅРѕ РїРѕСЌС‚РѕРјСѓ `304` РѕС‚Р»РёС‡РёРј РѕС‚ `200` Р±РµР· РїРѕРїС‹С‚РєРё РїСЂРѕС‡РёС‚Р°С‚СЊ С‚РµР»Рѕ: Сѓ `304`
 * С‚РµР»Р° РЅРµС‚ РїРѕ РєРѕРЅС‚СЂР°РєС‚Сѓ (AD-54), Рё `Response.json()` РЅР° РЅС‘Рј Р±СЂРѕСЃРёР» Р±С‹ РѕС€РёР±РєСѓ,
 * РєРѕС‚РѕСЂСѓСЋ Р»РµРіРєРѕ РїРµСЂРµРїСѓС‚Р°С‚СЊ СЃ РѕС€РёР±РєРѕР№ СЂР°Р·Р±РѕСЂР° СѓСЃРїРµС€РЅРѕРіРѕ РѕС‚РІРµС‚Р°.
 *
 * Р—Р°РіРѕР»РѕРІРєРё РЅРѕСЂРјР°Р»РёР·СѓСЋС‚СЃСЏ РІ РЅРёР¶РЅРёР№ СЂРµРіРёСЃС‚СЂ: `Retry-After` Рё `ETag` РёС‰СѓС‚СЃСЏ
 * РѕРґРёРЅР°РєРѕРІРѕ РЅР° Р»СЋР±РѕРј СЂР°РЅС‚Р°Р№РјРµ (`expo/fetch`, `undici`, С‚РµСЃС‚РѕРІС‹Р№ С„РµР№Рє).
 *
 * РўР°Р№РјР°СѓС‚ вЂ” СЃРІРѕР№СЃС‚РІРѕ С‚СЂР°РЅСЃРїРѕСЂС‚Р°, Р° РЅРµ РєР»РёРµРЅС‚Р°: РѕС‚РјРµРЅР° РїРѕ РІСЂРµРјРµРЅРё Рё РѕС‚РјРµРЅР°
 * РІС‹Р·С‹РІР°СЋС‰РёРј (`AbortSignal`) РґРѕР»Р¶РЅС‹ РїСЂРёРІРѕРґРёС‚СЊ Рє РѕРґРЅРѕРјСѓ Рё С‚РѕРјСѓ Р¶Рµ вЂ” РїСЂРµСЂС‹РІР°РЅРёСЋ
 * Р·Р°РїСЂРѕСЃР°, Р° РЅРµ Рє В«РІРёСЃРёС‚ РІРµС‡РЅРѕВ».
 */

/** РњРµС‚РѕРґ Р·Р°РїСЂРѕСЃР°. `POST` РѕР±СЉСЏРІР»РµРЅ, С‡С‚РѕР±С‹ РїРѕР»РёС‚РёРєР° РїРѕРІС‚РѕСЂРѕРІ РїСЂРѕРІРµСЂСЏР»Р°СЃСЊ РЅР° РЅС‘Рј. */
export type HttpMethod = 'GET' | 'POST';

/** Р—Р°РіРѕР»РѕРІРєРё РІ РЅРёР¶РЅРµРј СЂРµРіРёСЃС‚СЂРµ. */
export type HttpHeaders = Readonly<Record<string, string>>;

export interface HttpRequest {
  readonly method: HttpMethod;
  /** РђР±СЃРѕР»СЋС‚РЅС‹Р№ URL: Р±Р°Р·Р° РїСЂРёРєР»РµРµРЅР° РєР»РёРµРЅС‚РѕРј. */
  readonly url: string;
  readonly headers?: HttpHeaders;
  readonly body?: string;
  readonly signal?: AbortSignal;
}

export interface HttpResponse {
  readonly status: number;
  /** Р—Р°РіРѕР»РѕРІРєРё РІ РЅРёР¶РЅРµРј СЂРµРіРёСЃС‚СЂРµ. */
  readonly headers: HttpHeaders;
  /** РўРµР»Рѕ РєР°Рє С‚РµРєСЃС‚. Р”Р»СЏ `304` РІСЃРµРіРґР° РїСѓСЃС‚Р°СЏ СЃС‚СЂРѕРєР°. */
  readonly text: string;
}

export interface HttpTransport {
  request(request: HttpRequest): Promise<HttpResponse>;
}

/**
 * РћС‚РјРµРЅС‘РЅ Р»Рё СЃРёРіРЅР°Р». РћС‚РґРµР»СЊРЅР°СЏ С„СѓРЅРєС†РёСЏ, РїРѕС‚РѕРјСѓ С‡С‚Рѕ РјРµР¶РґСѓ `await`-Р°РјРё СЃРѕСЃС‚РѕСЏРЅРёРµ
 * СЃРёРіРЅР°Р»Р° РјРµРЅСЏРµС‚СЃСЏ, Р° Р°РЅР°Р»РёР· РїРѕС‚РѕРєР° СѓРїСЂР°РІР»РµРЅРёСЏ TypeScript РѕР± СЌС‚РѕРј РЅРµ Р·РЅР°РµС‚ Рё
 * СЃС‡С‘Р» Р±С‹ РїРѕРІС‚РѕСЂРЅСѓСЋ РїСЂРѕРІРµСЂРєСѓ РЅРµРґРѕСЃС‚РёР¶РёРјРѕР№.
 */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** РџСЂРёС‡РёРЅР° РѕС‚РєР°Р·Р° С‚СЂР°РЅСЃРїРѕСЂС‚Р°: СЃРµС‚СЊ, С‚Р°Р№РјР°СѓС‚ РёР»Рё РѕС‚РјРµРЅР° РІС‹Р·С‹РІР°СЋС‰РёРј. */
export type TransportErrorKind = 'network' | 'timeout' | 'aborted';

export class TransportError extends Error {
  readonly kind: TransportErrorKind;
  readonly origin: unknown;

  constructor(kind: TransportErrorKind, message: string, origin?: unknown) {
    super(message);
    this.name = 'TransportError';
    this.kind = kind;
    this.origin = origin;
  }
}

/** РўР°Р№РјР°СѓС‚ Р·Р°РїСЂРѕСЃР° РїРѕ СѓРјРѕР»С‡Р°РЅРёСЋ, РјСЃ. Р›РёРјРёС‚С‹ РєРѕРЅС‚РµРЅС‚Р° вЂ” РІ `shared/config`. */
export const DEFAULT_HTTP_TIMEOUT_MS = 15000;

export interface FetchTransportOptions {
  /** РРЅСЉРµРєС‚РёСЂСѓРµРјС‹Р№ `fetch` (AC10: РІ С‚РµСЃС‚Р°С… СЃРµС‚Рё РЅРµС‚, РµСЃС‚СЊ `FakeTransport`). */
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
}

/** Р—Р°РіРѕР»РѕРІРѕРє Р±РµР· СѓС‡С‘С‚Р° СЂРµРіРёСЃС‚СЂР°: С‚СЂР°РЅСЃРїРѕСЂС‚ СѓР¶Рµ РЅРѕСЂРјР°Р»РёР·РѕРІР°Р» РєР»СЋС‡Рё. */
export function getHeader(
  headers: HttpHeaders,
  name: string,
): string | undefined {
  const value = headers[name.toLowerCase()];
  return value === undefined || value.trim().length === 0 ? undefined : value;
}

/**
 * `Retry-After` РІ РјРёР»Р»РёСЃРµРєСѓРЅРґР°С… (AC5: СЃРµРєСѓРЅРґС‹ в†’ РјРёР»Р»РёСЃРµРєСѓРЅРґС‹).
 *
 * РџРѕРґРґРµСЂР¶РёРІР°РµС‚СЃСЏ С‚РѕР»СЊРєРѕ С„РѕСЂРјР°С‚ `delta-seconds` РёР· РєРѕРЅС‚СЂР°РєС‚Р° (`Retry-After:
 * number` РІ `responses.UniversalError`): HTTP-date Р·РґРµСЃСЊ РЅРµ РІСЃС‚СЂРµС‡Р°РµС‚СЃСЏ, Р°
 * РјРѕР»С‡Р°Р»РёРІР°СЏ РёРЅС‚РµСЂРїСЂРµС‚Р°С†РёСЏ РґР°С‚С‹ РєР°Рє С‡РёСЃР»Р° РґР°Р»Р° Р±С‹ Р·Р°РґРµСЂР¶РєСѓ РІ 1970 РіРѕРґ.
 * РќРµСЂР°Р·Р±РѕСЂС‡РёРІРѕРµ Р·РЅР°С‡РµРЅРёРµ вЂ” В«Р·Р°РіРѕР»РѕРІРєР° РЅРµС‚В», Р° РЅРµ РЅРѕР»СЊ.
 */
export function parseRetryAfterMs(headers: HttpHeaders): number | undefined {
  const raw = getHeader(headers, 'retry-after');
  if (raw === undefined) return undefined;

  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;

  return Math.round(seconds * 1000);
}

/**
 * РћР±С‘СЂС‚РєР° РЅР°Рґ `fetch` СЃ С‚Р°Р№РјР°СѓС‚РѕРј Рё `AbortSignal` (AC3).
 *
 * РћС‚РјРµРЅР° РІС‹Р·С‹РІР°СЋС‰РёРј Рё С‚Р°Р№РјР°СѓС‚ СЂР°Р·Р»РёС‡Р°СЋС‚СЃСЏ РІ РѕС€РёР±РєРµ (`aborted` РїСЂРѕС‚РёРІ
 * `timeout`): РїРµСЂРІСѓСЋ РЅРµР»СЊР·СЏ СЂРµС‚СЂР°РёС‚СЊ вЂ” РµС‘ РїСЂРёС‡РёРЅР° РІ С‚РѕРј, С‡С‚Рѕ РІС‹Р·С‹РІР°СЋС‰РёР№
 * РїРµСЂРµСЃС‚Р°Р» Р¶РґР°С‚СЊ, вЂ” Р° РІС‚РѕСЂСѓСЋ РјРѕР¶РЅРѕ, РїРѕС‚РѕРјСѓ С‡С‚Рѕ Р·Р°РїСЂРѕСЃ РЅРµ РґРѕС€С‘Р» РґРѕ РѕС‚РІРµС‚Р°.
 */
export function createFetchTransport(
  options: FetchTransportOptions = {},
): HttpTransport {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;

  return {
    async request(request: HttpRequest): Promise<HttpResponse> {
      if (isAborted(request.signal)) {
        throw new TransportError('aborted', 'Request aborted before it started');
      }

      const controller = new AbortController();
      const abortFromCaller = (): void => controller.abort();
      request.signal?.addEventListener('abort', abortFromCaller);

      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);

      try {
        const response = await fetchImpl(request.url, {
          method: request.method,
          headers: { ...request.headers },
          body: request.body,
          signal: controller.signal,
        });

        const headers: Record<string, string> = {};
        response.headers.forEach((value, key) => {
          headers[key.toLowerCase()] = value;
        });

        // `304` вЂ” РµРґРёРЅСЃС‚РІРµРЅРЅС‹Р№ СЃС‚Р°С‚СѓСЃ, Сѓ РєРѕС‚РѕСЂРѕРіРѕ С‚РµР»Р° РЅРµС‚ РїРѕ РєРѕРЅС‚СЂР°РєС‚Сѓ.
        const text = response.status === 304 ? '' : await response.text();

        return { status: response.status, headers, text };
      } catch (error) {
        if (timedOut) {
          throw new TransportError(
            'timeout',
            `Request timed out after ${timeoutMs} ms`,
            error,
          );
        }
        if (isAborted(request.signal)) {
          throw new TransportError('aborted', 'Request aborted by caller', error);
        }
        throw new TransportError('network', 'Network request failed', error);
      } finally {
        clearTimeout(timer);
        request.signal?.removeEventListener('abort', abortFromCaller);
      }
    },
  };
}

/**
 * РџР°СѓР·Р° РјРµР¶РґСѓ РїРѕРїС‹С‚РєР°РјРё, РїСЂРµСЂС‹РІР°РµРјР°СЏ `AbortSignal` (AC5).
 *
 * РљР»РёРµРЅС‚ РїСЂРёРЅРёРјР°РµС‚ РµС‘ РєР°Рє РїР°СЂР°РјРµС‚СЂ, РїРѕСЌС‚РѕРјСѓ С‚РµСЃС‚С‹ РїРѕРґСЃС‚Р°РІР»СЏСЋС‚ СЃРІРѕСЋ Рё РЅРµ РґРµСЂР¶Р°С‚
 * СЂРµР°Р»СЊРЅС‹С… С‚Р°Р№РјРµСЂРѕРІ: РїСЂРѕРІРµСЂСЏСЋС‚СЃСЏ Р·Р°РїСЂРѕС€РµРЅРЅС‹Рµ Р·Р°РґРµСЂР¶РєРё, Р° РЅРµ РІСЂРµРјСЏ РІС‹РїРѕР»РЅРµРЅРёСЏ.
 */
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (isAborted(signal)) {
      reject(new TransportError('aborted', 'Delay aborted before it started'));
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = (): void => {
      cleanup();
      reject(new TransportError('aborted', 'Delay aborted'));
    };

    timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort);
  });
}
