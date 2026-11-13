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
 * Режимы приёмки E3H-S5 (AC2, AC3): `--body` дописывает в тот же документ тело
 * схемы v1 — абзац, заголовок раздела `level 2` и четыре marks
 * (`bold`/`italic`/`underline`/`strike`) — и отправляет всё одним `SYNC`-апдейтом
 * вместе с заголовком; `--idle` только открывает сокет, шлёт `sync-step-1` и
 * молчит до закрытия сервером (`--idle-max-ms`, по умолчанию 180 000 мс), чтобы
 * измерить простой без `PING`. Оба режима идут тем же кодеком и тем же путём
 * ticket → upgrade: второго набора констант кадров нет. В выводе — длины, коды и
 * времена; текст заметки, тикет, токены и пароль не печатаются (AD-39).
 *
 * Режимы приёмки E4-S6 (AC4, AC5):
 * - `--body-bytes <n>` дописывает детерминированное тело схемы v1 ровно на `n`
 *   байт UTF-8 (абзацы и заголовки разделов, без marks) и **до отправки**
 *   измеряет, каким станет документ: на клоне применяется тот же апдейт, и
 *   длина `Y.encodeStateAsUpdate` сравнивается с
 *   `PROTOCOL_LIMITS.maxEncodedDocumentBytes`. Апдейт, который вывел бы
 *   документ за предел контракта, не отправляется вовсе (`REFUSED_OVER_LIMIT=1`),
 *   чтобы сценарий приёмки не портил заметку.
 * - `--schema-version <n>` пишет `meta.schemaVersion = n` той же транзакцией:
 *   так строится документ с неизвестной схемой на живом приложении.
 *
 * Числа лимитов берутся из `src/protocol/limits.ts` через публичный API, а не
 * переписываются здесь: второго литерала `524288` в скрипте нет.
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
  readonly PROTOCOL_LIMITS: {
    readonly maxEncodedDocumentBytes: number;
    readonly maxEncodedUpdateBytes: number;
    readonly maxInboundFrameBytes: number;
  };
}

/** Те же числа, что в `src/protocol/limits.ts`: лимит ожидания — только для скрипта. */
const DV_TIMEOUT_MS = 5000;
const TOTAL_TIMEOUT_MS = 25000;
/** Большое тело (E4-S6, AC5) — это сотни КиБ: отправка и DV дольше обычного. */
const BULK_TIMEOUT_MS = 120000;
const STEP2_TIMEOUT_MS = 8000;

/** Сколько молчим в режиме `--idle`, если лимит не задан явно (AC3). */
const DEFAULT_IDLE_MAX_MS = 180_000;

/** Запас поверх лимита простоя, чтобы скрипт не убил себя раньше сокета. */
const IDLE_TIMEOUT_MARGIN_MS = 15_000;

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

/**
 * Имена корней схемы v1 — из того же модуля, что у контентного слоя.
 *
 * `document/schema.ts` импортирует только `yjs`, поэтому Node читает его без
 * сборщика и без RN-зависимостей. Второй литерал `'body'` здесь разошёлся бы со
 * схемой молча; публичный `index.ts` контента для скрипта не годится — он тянет
 * хранилище и `expo-sqlite`.
 */
const schema = (await import('../src/shared/lib/content/document/schema.ts')) as unknown as {
  readonly TEXT_ROOT: string;
  readonly TITLE_ROOT: string;
  readonly META_ROOT: string;
};

/** Текстовый прогон документа: ровно то, что читает `noteBody.ts`. */
interface YText {
  readonly length: number;
  toString(): string;
  delete(index: number, length: number): void;
  insert(index: number, text: string, attributes?: Record<string, unknown>): void;
}

interface YXmlFragment {
  readonly length: number;
  insert(index: number, items: readonly unknown[]): void;
}

interface YXmlElement extends YXmlFragment {
  setAttribute(name: string, value: unknown): void;
}

interface YMap {
  get(name: string): unknown;
  set(name: string, value: unknown): void;
}

interface YDoc {
  getText(name: string): YText;
  getXmlFragment(name: string): YXmlFragment;
  getMap(name: string): YMap;
  transact(fn: () => void): void;
  destroy(): void;
}

const Y = (await import('yjs')) as unknown as {
  Doc: new () => YDoc;
  XmlElement: new (nodeName: string) => YXmlElement;
  XmlText: new () => YText;
  encodeStateVector(doc: unknown): Uint8Array;
  encodeStateAsUpdate(doc: unknown, stateVector?: Uint8Array): Uint8Array;
  applyUpdate(doc: unknown, update: Uint8Array): void;
};

/**
 * Тело приёмки (AC2): абзац, заголовок раздела и четыре marks.
 *
 * Текст — фикстура приёмки, а не данные пользователя: он и попадает на экран, и
 * печатается только длиной. Каждый mark — отдельный прогон `Y.XmlText`, потому
 * что marks в схеме v1 живут атрибутами прогона, а не разметкой внутри строки.
 */
const BODY_PARAGRAPH_TEXT = 'Абзац приёмки: обычный текст.';
const BODY_HEADING_TEXT = 'Раздел приёмки';
const BODY_MARK_RUNS: readonly {
  readonly text: string;
  readonly attributes?: Record<string, unknown>;
}[] = [
  { text: 'жирный', attributes: { bold: true } },
  { text: ' · ' },
  { text: 'курсив', attributes: { italic: true } },
  { text: ' · ' },
  { text: 'подчёркнутый', attributes: { underline: true } },
  { text: ' · ' },
  { text: 'зачёркнутый', attributes: { strike: true } },
];

interface ScriptArgs {
  readonly noteId: string;
  readonly title: string;
  readonly body: boolean;
  readonly idle: boolean;
  readonly idleMaxMs: number;
  /** Сколько байт детерминированного тела дописать (E4-S6, AC5); 0 — не дописывать. */
  readonly bodyBytes: number;
  /** Какое значение записать в `meta.schemaVersion` (E4-S6, AC4); `null` — не трогать. */
  readonly schemaVersion: number | null;
}

function parseArgs(argv: readonly string[]): ScriptArgs {
  let noteId = '';
  let title = '';
  let body = false;
  let idle = false;
  let idleMaxMs = DEFAULT_IDLE_MAX_MS;
  let bodyBytes = 0;
  let schemaVersion: number | null = null;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--note') {
      noteId = argv[index + 1] ?? '';
      index += 1;
    } else if (arg === '--title') {
      title = argv[index + 1] ?? '';
      index += 1;
    } else if (arg === '--body') {
      body = true;
    } else if (arg === '--idle') {
      idle = true;
    } else if (arg === '--idle-max-ms') {
      const parsed = Number(argv[index + 1] ?? '');
      idleMaxMs = Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_IDLE_MAX_MS;
      index += 1;
    } else if (arg === '--body-bytes') {
      const parsed = Number(argv[index + 1] ?? '');
      if (!Number.isInteger(parsed) || parsed <= 0) {
        fail(2, '--body-bytes expects a positive integer');
      }
      bodyBytes = parsed;
      index += 1;
    } else if (arg === '--schema-version') {
      const parsed = Number(argv[index + 1] ?? '');
      if (!Number.isInteger(parsed) || parsed < 0) {
        fail(2, '--schema-version expects a non-negative integer');
      }
      schemaVersion = parsed;
      index += 1;
    }
  }

  if (noteId === '') {
    fail(
      2,
      'usage: --note <noteId> [--title "<text>"] [--body] [--body-bytes <n>] ' +
        '[--schema-version <n>] [--idle [--idle-max-ms <ms>]]',
    );
  }

  // Режим простоя заголовок не пишет вовсе: он только измеряет сокет.
  if (!idle && title === '' && !body && bodyBytes === 0 && schemaVersion === null) {
    fail(2, 'usage: --note <noteId> --title "<text>" [--body] [--body-bytes <n>]');
  }

  return { noteId, title, body, idle, idleMaxMs, bodyBytes, schemaVersion };
}

/** Сообщения об ошибках — только код и класс, без значений секретов (AD-39). */
function fail(code: number, message: string): never {
  process.stdout.write(`ERROR=${message.replace(/\s+/g, ' ')}\n`);
  process.exit(code);
}

/**
 * Дописывает тело схемы v1 в `Y.XmlFragment('body')` (AC2).
 *
 * Ровно три блока, как в фикстуре приёмки: абзац, заголовок раздела `level 2` и
 * абзац с четырьмя marks. Никакой разметки строками: marks — атрибуты
 * `Y.XmlText`, поэтому каждый кусок вставляется со своим набором атрибутов.
 * Смещение считается вручную: читать `length` у ещё не вставленного прогона
 * нельзя.
 */
function writeBody(doc: YDoc): void {
  const body = doc.getXmlFragment(schema.TEXT_ROOT);

  const paragraph = new Y.XmlElement('paragraph');
  const paragraphRun = new Y.XmlText();
  paragraphRun.insert(0, BODY_PARAGRAPH_TEXT);
  paragraph.insert(0, [paragraphRun]);

  const heading = new Y.XmlElement('heading');
  heading.setAttribute('level', 2);
  const headingRun = new Y.XmlText();
  headingRun.insert(0, BODY_HEADING_TEXT);
  heading.insert(0, [headingRun]);

  const marked = new Y.XmlElement('paragraph');
  const markedRun = new Y.XmlText();
  let offset = 0;

  for (const { text, attributes } of BODY_MARK_RUNS) {
    markedRun.insert(offset, text, attributes);
    offset += text.length;
  }

  marked.insert(0, [markedRun]);

  body.insert(body.length, [paragraph, heading, marked]);
}

/**
 * Детерминированный текст ровно на `bytes` байт UTF-8 (E4-S6, AC5).
 *
 * Источник — одна и та же фраза, поэтому прогон воспроизводим: ни `Math.random`,
 * ни даты. Кириллица в UTF-8 — два байта, пробел — один; хвост добирается
 * латиницей до точного числа байт. Возвращается только длина, сам текст живёт
 * в памяти документа и никуда не печатается (AD-39).
 */
function makeExactText(bytes: number): string {
  const phrase = 'Приёмочный текст для проверки предела документа. ';
  let text = '';

  while (Buffer.byteLength(text, 'utf8') + Buffer.byteLength(phrase, 'utf8') <= bytes) {
    text += phrase;
  }

  while (Buffer.byteLength(text, 'utf8') < bytes) {
    const rest = bytes - Buffer.byteLength(text, 'utf8');
    // Один символ кириллицы — два байта, латиница — один: так добирается любой остаток.
    text += rest >= 2 ? 'я' : 'a';
  }

  return text;
}

/**
 * Дописывает тело схемы v1 на заданное число байт текста (E4-S6, AC5).
 *
 * Блоки — абзацы, каждый десятый — `heading level 2`: набор узлов остаётся ровно
 * v1, а marks не добавляются, чтобы размер рос предсказуемо. Возвращаются
 * фактические байты и число блоков — по ним печатается строка замера.
 */
function appendBulkBody(doc: YDoc, targetBytes: number): { bytes: number; blocks: number } {
  const body = doc.getXmlFragment(schema.TEXT_ROOT);
  const text = makeExactText(targetBytes);
  const chunkChars = 220;
  let offset = 0;
  let blocks = 0;

  while (offset < text.length) {
    const end = Math.min(text.length, offset + chunkChars);
    const isHeading = blocks % 10 === 9;
    const element = new Y.XmlElement(isHeading ? 'heading' : 'paragraph');

    if (isHeading) element.setAttribute('level', 2);

    const run = new Y.XmlText();
    run.insert(0, text.slice(offset, end));
    element.insert(0, [run]);
    body.insert(body.length, [element]);

    offset = end;
    blocks += 1;
  }

  return { bytes: Buffer.byteLength(text, 'utf8'), blocks };
}

/** Текущее значение `meta.schemaVersion`; `undefined` — карты/поля нет (E4-S6, AC4). */
function readSchemaVersion(doc: YDoc): number | null {
  const value = doc.getMap(schema.META_ROOT).get('schemaVersion');

  return typeof value === 'number' ? value : null;
}

/** Пишет `meta.schemaVersion` (E4-S6, AC4): так строится документ чужой схемы. */
function writeSchemaVersion(doc: YDoc, version: number): void {
  doc.getMap(schema.META_ROOT).set('schemaVersion', version);
}

/** Читает `.env.local` как `KEY=VALUE`; значения не печатаются и не логируются. */function readEnvFile(path: string): Map<string, string> {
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
}, args.idle ? args.idleMaxMs + IDLE_TIMEOUT_MARGIN_MS : args.bodyBytes > 0 ? BULK_TIMEOUT_MS : TOTAL_TIMEOUT_MS);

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

// Наблюдение за закрытием (режим `--idle`, AC3): код и длина reason, без самого
// reason — сервер кладёт туда контрактный код, а не текст для отчёта.
let closeCode = -1;
let closeReasonLen = 0;
let closeAtMs = -1;
let resolveClosed: (() => void) | null = null;

const closed = new Promise<void>((resolve) => {
  resolveClosed = resolve;
});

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
      const incomingTitle = doc.getText(schema.TITLE_ROOT);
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
  closeCode = closeEvent.code ?? -1;
  closeReasonLen = (closeEvent.reason ?? '').length;
  closeAtMs = Date.now();
  process.stdout.write(
    `WS_CLOSE code=${String(closeEvent.code ?? '')} reason_len=${(closeEvent.reason ?? '').length}\n`,
  );
  resolveClosed?.();
});

socket.addEventListener('error', () => {
  process.stdout.write('WS_ERROR=1\n');
});

// Режим простоя (AC3): один сокет, `sync-step-1` как у приложения, и дальше —
// молчание. `PING` не отправляется вовсе; закрытие сервером фиксируется кодом и
// временем от `open`. Если сервер не закрыл за лимит, печатается `CLOSE=none`, а
// не выдуманный код.
if (args.idle) {
  const outcome = await Promise.race([
    closed.then(() => 'server' as const),
    new Promise<'none'>((resolve) => setTimeout(() => resolve('none'), args.idleMaxMs)),
  ]);
  const idleMs = (closeAtMs > 0 ? closeAtMs : Date.now()) - openedAt;

  process.stdout.write(
    `IDLE_MODE=1 IDLE_MAX_MS=${args.idleMaxMs} IDLE_MS=${idleMs} ` +
      `IDLE_SECONDS=${(idleMs / 1000).toFixed(1)} CLOSE=${outcome} ` +
      `CLOSE_CODE=${outcome === 'server' ? String(closeCode) : 'none'} ` +
      `CLOSE_REASON_LEN=${outcome === 'server' ? String(closeReasonLen) : '0'} ` +
      `PING_SENT=0 FRAMES_IN=${framesIn} FRAME_ORDER=${frameOrder.join(',')}\n`,
  );

  clearTimeout(timeout);
  socket.close(1000, 'idle-done');
  process.exit(0);
}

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

// 5) Заголовок (и, в режимах `--body`/`--body-bytes`/`--schema-version`, тело и
//    схема): одна транзакция — один update.
const stateVectorBefore = Y.encodeStateVector(doc);
const title = doc.getText(schema.TITLE_ROOT);
const bodyBlocksBefore = doc.getXmlFragment(schema.TEXT_ROOT).length;
const schemaVersionBefore = readSchemaVersion(doc);
let bulkBytes = 0;
let bulkBlocks = 0;

doc.transact(() => {
  if (args.body) writeBody(doc);
  if (args.bodyBytes > 0) {
    const written = appendBulkBody(doc, args.bodyBytes);
    bulkBytes = written.bytes;
    bulkBlocks = written.blocks;
  }
  if (args.schemaVersion !== null) writeSchemaVersion(doc, args.schemaVersion);
  if (args.title !== '') {
    if (title.length > 0) title.delete(0, title.length);
    title.insert(0, args.title);
  }
});

const bodyBlocksAfter = doc.getXmlFragment(schema.TEXT_ROOT).length;
const schemaVersionAfter = readSchemaVersion(doc);
const encodedUpdate = Y.encodeStateAsUpdate(doc, stateVectorBefore);

// Размер документа после правки — на клоне: тот же апдейт применяется к копии
// полного состояния, и длина `encodeStateAsUpdate` сравнивается с пределом
// контракта. Так апдейт, который сломал бы заметку, не уходит вовсе.
const probe = new Y.Doc();
Y.applyUpdate(probe, Y.encodeStateAsUpdate(doc));
const documentBytesBefore = Y.encodeStateAsUpdate(probe).length;
Y.applyUpdate(probe, encodedUpdate);
const documentBytesAfter = Y.encodeStateAsUpdate(probe).length;
probe.destroy();

if (documentBytesAfter > protocol.PROTOCOL_LIMITS.maxEncodedDocumentBytes) {
  process.stdout.write(
    `REFUSED_OVER_LIMIT=1 DOC_BYTES_AFTER=${documentBytesAfter} ` +
      `DOCUMENT_LIMIT=${protocol.PROTOCOL_LIMITS.maxEncodedDocumentBytes} ` +
      `BULK_BYTES=${bulkBytes} BULK_BLOCKS=${bulkBlocks}\n`,
  );
  clearTimeout(timeout);
  socket.close(1000, 'refused-over-limit');
  process.exit(9);
}

if (encodedUpdate.length > protocol.PROTOCOL_LIMITS.maxEncodedUpdateBytes) {
  process.stdout.write(
    `REFUSED_UPDATE_TOO_LARGE=1 UPDATE_BYTES=${encodedUpdate.length} ` +
      `UPDATE_LIMIT=${protocol.PROTOCOL_LIMITS.maxEncodedUpdateBytes}\n`,
  );
  clearTimeout(timeout);
  socket.close(1000, 'refused-update-too-large');
  process.exit(9);
}

const syncMessage = protocol.encodeSyncUpdate(encodedUpdate);

dvCountAtSend = dvCount;
updateSent = true;
sentAt = Date.now();
socket.send(protocol.encodeClientFrame({ frameType: 'SYNC', payload: syncMessage }));

process.stdout.write(
  `SENT_AT=${sentAt} NOTE_ID=${args.noteId} TITLE_LEN=${args.title.length} ` +
    `TITLE_LEN_BEFORE=${titleLenBefore} UPDATE_BYTES=${encodedUpdate.length} DV_BEFORE=${dvCountAtSend} ` +
    `DOC_BYTES_BEFORE=${documentBytesBefore} DOC_BYTES_AFTER=${documentBytesAfter} ` +
    `DOCUMENT_LIMIT=${protocol.PROTOCOL_LIMITS.maxEncodedDocumentBytes} ` +
    `BULK_BYTES=${bulkBytes} BULK_BLOCKS=${bulkBlocks} ` +
    `SCHEMA_VERSION_BEFORE=${schemaVersionBefore === null ? 'none' : String(schemaVersionBefore)} ` +
    `SCHEMA_VERSION_AFTER=${schemaVersionAfter === null ? 'none' : String(schemaVersionAfter)} ` +
    `BODY_SEEDED=${args.body ? 1 : 0} BODY_BLOCKS_BEFORE=${bodyBlocksBefore} ` +
    `BODY_BLOCKS_AFTER=${bodyBlocksAfter} BODY_RUNS=${args.body ? BODY_MARK_RUNS.length : 0} ` +
    `BODY_MARKS=${args.body ? BODY_MARK_RUNS.filter((run) => run.attributes !== undefined).length : 0} ` +
    `PARAGRAPH_LEN=${BODY_PARAGRAPH_TEXT.length} HEADING_LEN=${BODY_HEADING_TEXT.length}\n`,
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
