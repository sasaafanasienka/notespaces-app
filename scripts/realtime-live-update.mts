/**
 * Второй клиент для приёмки E3 (AC1/AC4): меняет `title` открытой заметки.
 *
 * Зачем отдельный процесс. Приёмка требует доказательства «второй клиент меняет
 * заголовок, и он появляется на устройстве без перезапуска». Второй клиент не
 * имеет права быть «пересказом» протокола: он обязан пройти тот же путь, что и
 * приложение, — login → `POST /v1/notes/{id}/realtime-ticket` → WebSocket с
 * сабпротоколом `notespaces-yjs-v1` → `sync-step-1` → `sync-step-2` +
 * `DURABLE_STATE_VECTOR` → правка `Y.Text('title')` → `SYNC` update → DV.
 *
 * Кодек берётся ровно один и тот же: `src/protocol/index.ts` (AD-42, AD-50).
 * Скрипт не содержит второго набора констант кадров и не собирает байты руками.
 *
 * Что скрипт **не** делает: не печатает тикет, токены, пароль и текст заголовка
 * (AD-39) — только длины, коды, байты и времена. Ничего не пишет в базу.
 *
 * Запуск (Node 22.23.4):
 *
 * ```
 * node --experimental-strip-types scripts/realtime-live-update.mts --note <noteId> --title "<text>"
 * ```
 *
 * Про `.mts` и разрешение импортов. Расширение `.mts` не попадает под
 * `tsconfig.include` (там только файлы `.ts` и `.tsx`), поэтому
 * `allowImportingTsExtensions` не нужен и скрипт не участвует в `tsc`/`vitest`/CI.
 * Но Node в ESM **не** разрешает импорты без расширения, а `src/protocol` пишет
 * `export * from './awareness'` — такое корректно для сборщика приложения и
 * падает в Node с `ERR_MODULE_NOT_FOUND` на `src/protocol/awareness`. Поэтому
 * ниже регистрируется in-thread resolve-hook (`module.registerHooks`, Node
 * 22.15+), который добавляет `.ts` к относительным спецификаторам без
 * расширения. Это не правка `src/protocol` и не новая зависимость: три строки
 * разрешения имён, нужные только этому скрипту.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

/** Минимальный структурный вид кодекового модуля (без импорта типов из RN-сборки). */
interface ProtocolModule {
  readonly REALTIME_SUBPROTOCOL: string;
  readonly SYNC_MESSAGE_TYPE: {
    readonly SYNC_STEP_1: number;
    readonly SYNC_STEP_2: number;
    readonly UPDATE: number;
  };
  encodeClientFrame(frame: { readonly frameType: 'SYNC'; readonly payload: Uint8Array }): Uint8Array;
  decodeServerFrame(bytes: Uint8Array):
    | { readonly frameType: 'SYNC'; readonly payload: Uint8Array }
    | { readonly frameType: 'DURABLE_STATE_VECTOR'; readonly payload: Uint8Array }
    | { readonly frameType: string; readonly payload?: Uint8Array };
  encodeSyncStep1FromStateVector(stateVector: Uint8Array): Uint8Array;
  encodeSyncUpdate(update: Uint8Array): Uint8Array;
  readSyncMessageType(bytes: Uint8Array): number;
  decodeSyncMessage(
    bytes: Uint8Array,
    doc: unknown,
    options?: unknown,
  ): { readonly messageType: number; readonly reply: Uint8Array | null };
}

/** Те же числа, что в `src/protocol/limits.ts`: лимит ожидания — только для скрипта. */
const DV_TIMEOUT_MS = 5000;
const TOTAL_TIMEOUT_MS = 25000;
const STEP2_TIMEOUT_MS = 8000;

/**
 * Разрешение относительных импортов без расширения внутри `src/protocol`.
 *
 * Хук срабатывает только для спецификаторов `./` и `../` без известного
 * расширения и только если `.ts`-вариант существует: остальное уходит в
 * стандартный резолвер без изменений.
 *
 * `registerHooks` появился в Node 22.15; на более старом Node скрипт обязан
 * сказать это прямо, а не падать на `undefined is not a function` где-то в
 * загрузчике модулей.
 */
if (typeof registerHooks !== 'function') {
  process.stdout.write('ERROR=node >= 22.15 is required (module.registerHooks)\n');
  process.exit(8);
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const isRelative = specifier.startsWith('./') || specifier.startsWith('../');
    const hasExtension = /\.[cm]?[jt]sx?$/.test(specifier);

    if (isRelative && !hasExtension) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        // Нет `.ts` — пусть решает стандартный резолвер (и честно падает).
      }
    }

    return nextResolve(specifier, context);
  },
});

const protocol = (await import('../src/protocol/index.ts')) as unknown as ProtocolModule;
const Y = (await import('yjs')) as unknown as {
  Doc: new () => {
    getText(name: string): { readonly length: number; toString(): string; delete(index: number, length: number): void; insert(index: number, text: string): void };
    transact(fn: () => void): void;
    destroy(): void;
  };
  encodeStateVector(doc: unknown): Uint8Array;
  encodeStateAsUpdate(doc: unknown, stateVector?: Uint8Array): Uint8Array;
};

interface ScriptArgs {
  readonly noteId: string;
  readonly title: string;
}

function parseArgs(argv: readonly string[]): ScriptArgs {
  let noteId = '';
  let title = '';

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--note') {
      noteId = argv[index + 1] ?? '';
      index += 1;
    } else if (arg === '--title') {
      title = argv[index + 1] ?? '';
      index += 1;
    }
  }

  if (noteId === '' || title === '') {
    fail(2, 'usage: --note <noteId> --title "<text>"');
  }

  return { noteId, title };
}

/** Сообщения об ошибках — только код и класс, без значений секретов (AD-39). */
function fail(code: number, message: string): never {
  process.stdout.write(`ERROR=${message.replace(/\s+/g, ' ')}\n`);
  process.exit(code);
}

/** Читает `.env.local` как `KEY=VALUE`; значения не печатаются и не логируются. */
function readEnvFile(path: string): Map<string, string> {
  const values = new Map<string, string>();
  let text: string;

  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return values;
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;

    const separator = line.indexOf('=');
    if (separator <= 0) continue;

    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    values.set(key, value);
  }

  return values;
}

/** Данные сокета в объёме, который использует скрипт (Node-овский undici WebSocket). */
interface SocketLike {
  binaryType: string;
  readonly readyState: number;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
}

function asBytes(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return null;
}

function openSocket(url: string, subprotocol: string): SocketLike {
  const socket = new WebSocket(url, [subprotocol]) as unknown as SocketLike;
  // До первого кадра: иначе Node отдаст Blob и нормализация станет обязательной.
  socket.binaryType = 'arraybuffer';
  return socket;
}

const args = parseArgs(process.argv.slice(2));
const scriptDir = dirname(fileURLToPath(import.meta.url));
const env = readEnvFile(join(scriptDir, '..', '.env.local'));

const origin = (process.env.STAGING_API_ORIGIN ?? env.get('STAGING_API_ORIGIN') ?? '').replace(/\/$/, '');
const email = process.env.STAGING_EMAIL ?? env.get('STAGING_EMAIL') ?? '';
const password = process.env.STAGING_PASSWORD ?? env.get('STAGING_PASSWORD') ?? '';

if (origin === '' || email === '' || password === '') {
  fail(3, 'staging credentials are not configured');
}

const timeout = setTimeout(() => {
  process.stdout.write('ERROR=timeout\n');
  process.exit(7);
}, TOTAL_TIMEOUT_MS);

// 1) login (fetch): печатается только HTTP-статус, не токены.
const loginResponse = await fetch(`${origin}/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json' },
  body: JSON.stringify({ email, password }),
});

let loginBody: Record<string, unknown>;
try {
  loginBody = (await loginResponse.json()) as Record<string, unknown>;
} catch {
  loginBody = {};
}

const accessToken = loginBody['accessToken'];
if (!loginResponse.ok || typeof accessToken !== 'string') {
  fail(4, `login failed status=${loginResponse.status}`);
}

process.stdout.write(`LOGIN_HTTP=${loginResponse.status}\n`);

// 2) ticket: ровно один POST, тело пустое, query нет (AD-6).
const ticketResponse = await fetch(
  `${origin}/notes/${encodeURIComponent(args.noteId)}/realtime-ticket`,
  {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
  },
);

let ticketBody: Record<string, unknown>;
try {
  ticketBody = (await ticketResponse.json()) as Record<string, unknown>;
} catch {
  ticketBody = {};
}

const ticket = ticketBody['ticket'];
const websocketUrl = ticketBody['websocketUrl'];

if (
  ticketResponse.status !== 201 ||
  typeof ticket !== 'string' ||
  typeof websocketUrl !== 'string'
) {
  fail(5, `ticket failed status=${ticketResponse.status}`);
}

const expiresAt = Date.parse(String(ticketBody['expiresAt'] ?? ''));
const ttlMs = Number.isFinite(expiresAt) ? expiresAt - Date.now() : -1;

process.stdout.write(
  `TICKET_HTTP=${ticketResponse.status} TICKET_LEN=${ticket.length} ` +
    `GENERATION=${String(ticketBody['noteGeneration'])} TICKET_TTL_MS=${ttlMs}\n`,
);

// 3) WebSocket: тот же сабпротокол, что у приложения.
const socketUrl = `${websocketUrl}?ticket=${encodeURIComponent(ticket)}`;
const socket = openSocket(socketUrl, protocol.REALTIME_SUBPROTOCOL);
const openedAt = Date.now();

const doc = new Y.Doc();

let framesIn = 0;
let step2Bytes = 0;
let updateFrames = 0;
let dvCount = 0;
let dvBytes = 0;
let titleLenBefore = 0;
let resolveStep2: (() => void) | null = null;
let resolveDvFirst: (() => void) | null = null;
let resolveDvAfter: ((ms: number) => void) | null = null;
let sentAt = 0;
let updateSent = false;
let dvCountAtSend = 0;
const frameOrder: string[] = [];

const step2Ready = new Promise<void>((resolve) => {
  resolveStep2 = resolve;
});

const dvFirst = new Promise<void>((resolve) => {
  resolveDvFirst = resolve;
});

const dvAfterUpdate = new Promise<number>((resolve) => {
  resolveDvAfter = resolve;
});

socket.addEventListener('open', () => {
  process.stdout.write(`WS_OPEN_MS=${Date.now() - openedAt}\n`);

  // 4) sync-step-1 из state vector пустого документа — как у приложения.
  const step1 = protocol.encodeSyncStep1FromStateVector(Y.encodeStateVector(doc));
  socket.send(protocol.encodeClientFrame({ frameType: 'SYNC', payload: step1 }));
  process.stdout.write(`STEP1_SENT_BYTES=${step1.length}\n`);
});

socket.addEventListener('message', (event) => {
  const raw = (event as { readonly data?: unknown }).data;
  const bytes = asBytes(raw);
  if (bytes === null) return;

  framesIn += 1;

  let frame: ReturnType<ProtocolModule['decodeServerFrame']>;
  try {
    frame = protocol.decodeServerFrame(bytes);
  } catch {
    process.stdout.write('BAD_FRAME=1\n');
    return;
  }

  if (frame.frameType === 'SYNC' && frame.payload !== undefined) {
    const messageType = protocol.readSyncMessageType(frame.payload);
    // Сервер не присылает step-1 (контракт: на клиентский step-1 отвечают
    // step-2 + DV). Если такой кадр всё же придёт — фиксируем и не отвечаем.
    if (messageType === protocol.SYNC_MESSAGE_TYPE.SYNC_STEP_1) {
      process.stdout.write('UNEXPECTED_SYNC_STEP1=1\n');
      return;
    }

    protocol.decodeSyncMessage(frame.payload, doc);

    if (messageType === protocol.SYNC_MESSAGE_TYPE.SYNC_STEP_2) {
      step2Bytes = frame.payload.length;
      const incomingTitle = doc.getText('title');
      titleLenBefore = incomingTitle.length;
      if (frameOrder.length < 12) frameOrder.push('SYNC_STEP_2');
      resolveStep2?.();
    } else if (messageType === protocol.SYNC_MESSAGE_TYPE.UPDATE) {
      updateFrames += 1;
      if (frameOrder.length < 12) frameOrder.push('SYNC_UPDATE');
    }
    return;
  }

  if (frame.frameType === 'DURABLE_STATE_VECTOR' && frame.payload !== undefined) {
    dvCount += 1;
    dvBytes = frame.payload.length;
    if (frameOrder.length < 12) frameOrder.push('DV');
    resolveDvFirst?.();
    if (updateSent && dvCount > dvCountAtSend) {
      resolveDvAfter?.(Date.now() - sentAt);
    }
    return;
  }

  // `ERROR`-кадр сервера: печатается только код и `fatal` — текст ошибки может
  // содержать контрактный `detail`, а в логах ему не место (AD-39). Без этой
  // ветки отказ выглядел бы как «step-2 не пришёл» без причины.
  if (frame.frameType === 'ERROR') {
    const errorFrame = frame as unknown as {
      readonly error?: { readonly code?: string; readonly fatal?: boolean };
    };
    process.stdout.write(
      `SERVER_ERROR code=${errorFrame.error?.code ?? 'unknown'} ` +
        `fatal=${String(errorFrame.error?.fatal ?? 'unknown')}\n`,
    );
  }
});

socket.addEventListener('close', (event) => {
  const closeEvent = event as { readonly code?: number; readonly reason?: string };
  process.stdout.write(
    `WS_CLOSE code=${String(closeEvent.code ?? '')} reason_len=${(closeEvent.reason ?? '').length}\n`,
  );
});

socket.addEventListener('error', () => {
  process.stdout.write('WS_ERROR=1\n');
});

// Ждём `sync-step-2`: до него локальный документ пуст, и «удалить заголовок»
// удалило бы ноль символов — правка наложилась бы поверх серверного текста.
await Promise.race([
  step2Ready,
  new Promise<void>((resolve) => setTimeout(resolve, STEP2_TIMEOUT_MS)),
]);

if (step2Bytes === 0) {
  fail(6, `no sync-step-2 within ${STEP2_TIMEOUT_MS} ms`);
}

// Ждём и первый DV: без него нельзя отличить «DV в ответ на наш update» от
// «DV, который уже летел на sync-step-1». Ждать дольше 3 с нет смысла — если
// сервер DV не прислал, это фиксируется числом `DV_BEFORE=0`, а не выдумкой.
await Promise.race([
  dvFirst,
  new Promise<void>((resolve) => setTimeout(resolve, 3000)),
]);

// 5) Замена заголовка: delete + insert в одной транзакции (одно событие update).
const stateVectorBefore = Y.encodeStateVector(doc);
const title = doc.getText('title');

doc.transact(() => {
  if (title.length > 0) title.delete(0, title.length);
  title.insert(0, args.title);
});

const encodedUpdate = Y.encodeStateAsUpdate(doc, stateVectorBefore);
const syncMessage = protocol.encodeSyncUpdate(encodedUpdate);

dvCountAtSend = dvCount;
updateSent = true;
sentAt = Date.now();
socket.send(protocol.encodeClientFrame({ frameType: 'SYNC', payload: syncMessage }));

process.stdout.write(
  `SENT_AT=${sentAt} NOTE_ID=${args.noteId} TITLE_LEN=${args.title.length} ` +
    `TITLE_LEN_BEFORE=${titleLenBefore} UPDATE_BYTES=${encodedUpdate.length} DV_BEFORE=${dvCountAtSend}\n`,
);

// 6) DV после собственного апдейта — подтверждение, что сервер его принял и
//    зафиксировал durable state. Нет DV за 5 с — печатаем таймаут, а не врём.
const dvDelay = await Promise.race([
  dvAfterUpdate,
  new Promise<number>((resolve) => setTimeout(() => resolve(-1), DV_TIMEOUT_MS)),
]);

if (dvDelay < 0) {
  process.stdout.write('DV_AFTER_TIMEOUT=1\n');
}

process.stdout.write(
  `DV_AFTER_MS=${dvDelay} DV_COUNT=${dvCount} DV_BYTES=${dvBytes} FRAMES_IN=${framesIn} ` +
    `UPDATE_FRAMES=${updateFrames} STEP2_BYTES=${step2Bytes} FRAME_ORDER=${frameOrder.join(',')} ` +
    `ELAPSED_MS=${Date.now() - openedAt}\n`,
);

clearTimeout(timeout);

// Без явного выхода Node держат открытый сокет и внутренние таймеры undici.
socket.close(1000, 'done');
process.exit(0);
