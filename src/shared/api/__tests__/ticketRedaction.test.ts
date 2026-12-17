import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  API_ORIGIN,
  REALTIME_ORIGIN,
  REALTIME_TICKET_LENGTH,
  REALTIME_TICKET_MAX_AGE_MS,
} from '@/shared/config';
import { openTestDatabase } from '@/test/database';

import { createApiClient } from '../client';
import { ApiError } from '../errors';
import { redactTicket, redactTicketUrl, REDACTED_TICKET, TICKET_PATTERN } from '../redaction';
import type { CreateRealtimeTicketResult } from '../types';
import { FakeTransport, type FakeStep } from './fakeTransport';

/**
 * Redaction тикета и его отсутствие в логах, БД и чужих слоях (E3-S2, AC4, AC5).
 *
 * Тест намеренно «чёрный ящик»: он не проверяет, что где-то вызван
 * `redactTicket`, он ловит `console.*` и падает, если в аргументах встретился
 * тикет или `ticket=<43>`. Так утечка видна даже в чужом коде, который
 * логирует по-своему.
 */

const NOTE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const TRACE_ID = 'trace-0001';
const TICKET = `${'A'.repeat(REALTIME_TICKET_LENGTH - 1)}a`;
const SOCKET_BASE = `${REALTIME_ORIGIN}/notes/${NOTE_ID}`;
const SOCKET_URL = `${SOCKET_BASE}?ticket=${TICKET}`;

const CONSOLE_LEVELS = ['log', 'info', 'warn', 'error', 'debug'] as const;

/** Всё, что тест успел сказать в консоль: строки, как их увидел бы лог. */
const logged: string[] = [];

function captureConsole(): void {
  for (const level of CONSOLE_LEVELS) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      for (const arg of args) {
        logged.push(typeof arg === 'string' ? arg : JSON.stringify(arg));
      }
    });
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  logged.length = 0;
});

function ticketBody(): string {
  return JSON.stringify({
    ticket: TICKET,
    websocketUrl: SOCKET_BASE,
    protocol: 'notespaces-yjs-v2',
    noteGeneration: 1,
    expiresAt: new Date(Date.now() + REALTIME_TICKET_MAX_AGE_MS).toISOString(),
  });
}

function problemBody(code: string, status: number): string {
  return JSON.stringify({
    type: 'https://notespaces.example/problems/realtime-ticket',
    title: 'Request failed',
    status,
    code,
    traceId: TRACE_ID,
  });
}

function applied(result: CreateRealtimeTicketResult): Extract<
  CreateRealtimeTicketResult,
  { applied: true }
> {
  if (!result.applied) throw new Error('expected an applied realtime ticket result');
  return result;
}

async function captureError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected the operation to fail');
}

function makeClient(steps: readonly FakeStep[]): ReturnType<typeof createApiClient> {
  return createApiClient({
    transport: new FakeTransport(steps),
    apiOrigin: API_ORIGIN,
    getAccessToken: () => 'access-1',
    now: () => Date.now(),
  });
}

describe('redactTicket and redactTicketUrl (AC5)', () => {
  it('replaces a ticket value with the redaction marker', () => {
    expect(redactTicket(`ticket=${TICKET}`)).toBe(`ticket=${REDACTED_TICKET}`);
    expect(redactTicket(`${SOCKET_BASE}?ticket=${TICKET}`)).toBe(
      `${SOCKET_BASE}?ticket=${REDACTED_TICKET}`,
    );
  });

  it('keeps the allowed diagnostics: noteId, traceId, code and the length (AC5)', () => {
    const diagnostic = `CONFLICT (HTTP 409) noteId=${NOTE_ID} traceId=${TRACE_ID} ticketLength=${TICKET.length}`;

    // Без тикета строка не меняется вовсе: redaction не «вырезает всё».
    expect(redactTicket(diagnostic)).toBe(diagnostic);

    const withTicket = `${diagnostic} ticket=${TICKET}`;
    const redacted = redactTicket(withTicket);

    expect(redacted).not.toContain(TICKET);
    expect(redacted).toContain(NOTE_ID);
    expect(redacted).toContain(TRACE_ID);
    expect(redacted).toContain('CONFLICT');
    expect(redacted).toContain(`ticketLength=${TICKET.length}`);
  });

  it('redacts the ticket query parameter of a socket URL and keeps the URL shape', () => {
    const redacted = redactTicketUrl(SOCKET_URL);

    expect(redacted).toBe(`${SOCKET_BASE}?ticket=${REDACTED_TICKET}`);
    expect(redacted.startsWith('wss://')).toBe(true);
    expect(redacted).not.toContain(TICKET);
  });

  it('redacts a ticket that ended up in another query parameter or after an empty value', () => {
    expect(redactTicketUrl(`${SOCKET_BASE}?access=${TICKET}&ticket=`)).toBe(
      `${SOCKET_BASE}?access=${REDACTED_TICKET}&ticket=${REDACTED_TICKET}`,
    );
  });

  it('matches exactly the contract ticket shape and nothing shorter', () => {
    expect(TICKET_PATTERN.test(TICKET)).toBe(true);
    expect(TICKET_PATTERN.test(TICKET.slice(1))).toBe(false);
    expect(TICKET_PATTERN.test(`${TICKET}A`)).toBe(false);
    expect(TICKET_PATTERN.test(`${TICKET.slice(1)}+`)).toBe(false);
    // Завершающий перевод строки не должен проходить как «конец значения».
    expect(TICKET_PATTERN.test(`${TICKET}\n`)).toBe(false);
  });
});

describe('console interception on every ticket failure path (AC5)', () => {
  const PATHS: readonly (readonly [string, FakeStep])[] = [
    ['404', { status: 404, body: problemBody('NOT_FOUND', 404) }],
    ['409', { status: 409, body: problemBody('CONFLICT', 409) }],
    ['429', { status: 429, body: problemBody('RATE_LIMITED', 429) }],
    ['503', { status: 503, body: problemBody('SERVICE_UNAVAILABLE', 503) }],
    ['network', { fail: 'network' }],
    [
      'invalid-response',
      {
        status: 201,
        body: JSON.stringify({
          ticket: TICKET,
          websocketUrl: SOCKET_BASE,
          protocol: 'notespaces-yjs-v2',
          // Нарушение контракта: генерация не целое ≥ 1.
          noteGeneration: 0,
          expiresAt: '2026-11-12T18:01:00.000Z',
        }),
      },
    ],
  ];

  it.each(PATHS)('writes no ticket to console.* on %s', async (_label, step) => {
    captureConsole();
    const client = makeClient([step]);

    const error = await captureError(client.createRealtimeTicket({ noteId: NOTE_ID }));

    // Клиент не логирует вовсе: тикет не может утечь из самого клиента (AC5).
    expect(logged).toEqual([]);

    // Диагностика, которую движок имеет право вывести: только разрешённые поля.
    const diagnostic = {
      noteId: NOTE_ID,
      traceId: error.traceId ?? '',
      code: error.code ?? error.kind,
      ticketLength: TICKET.length,
      message: redactTicket(error.message),
      stack: redactTicket(error.stack ?? ''),
      socketUrl: redactTicketUrl(SOCKET_URL),
    };

    for (const level of CONSOLE_LEVELS) {
      console[level]('realtime ticket failed', diagnostic);
      console[level](`message: ${diagnostic.message}`);
      console[level](`socket: ${diagnostic.socketUrl}`);
    }

    expect(logged.length).toBeGreaterThan(0);
    for (const entry of logged) {
      expect(entry).not.toContain(TICKET);
      expect(entry).not.toMatch(/ticket=[A-Za-z0-9_-]{43}/);
      // Ни одного 43-символьного фрагмента тикета в любом аргументе.
      expect(entry).not.toMatch(new RegExp(`[A-Za-z0-9_-]{${REALTIME_TICKET_LENGTH}}`));
    }

    const joined = logged.join('\n');
    expect(joined).toContain(NOTE_ID);
    expect(joined).toContain(String(TICKET.length));
    expect(joined).toContain(error.code ?? error.kind);
    if (error.traceId !== undefined && error.traceId.length > 0) {
      expect(joined).toContain(TRACE_ID);
    }
  });

  it('would catch a leak: the unredacted URL does contain the ticket (control)', () => {
    expect(SOCKET_URL).toContain(TICKET);
    expect(SOCKET_URL).toMatch(/ticket=[A-Za-z0-9_-]{43}/);
    expect(redactTicketUrl(SOCKET_URL)).not.toContain(TICKET);
  });
});

describe('ticket never leaves shared/api (AC4)', () => {
  const SRC_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

  function collectSourceFiles(directory: string): string[] {
    const collected: string[] = [];

    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') continue;
        collected.push(...collectSourceFiles(path));
        continue;
      }
      if (!entry.name.endsWith('.ts') && !entry.name.endsWith('.tsx')) continue;
      collected.push(path);
    }

    return collected;
  }

  it('mentions the ticket nowhere in shared/lib/storage and shared/lib/content', () => {
    const directories = [
      join(SRC_ROOT, 'shared', 'lib', 'storage'),
      join(SRC_ROOT, 'shared', 'lib', 'content'),
    ];

    const offenders: string[] = [];
    let scanned = 0;

    for (const directory of directories) {
      for (const path of collectSourceFiles(directory)) {
        scanned += 1;
        if (readFileSync(path, 'utf8').includes('ticket')) {
          offenders.push(path.slice(SRC_ROOT.length));
        }
      }
    }

    expect(scanned).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });

  it('stores no value equal to the ticket in any SQLite table', async () => {
    const db = await openTestDatabase();

    try {
      // Заметка в базе есть: скан таблиц смотрит на непустую схему, а не на пустоту.
      await db.driver.run(
        `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          NOTE_ID,
          '01M75ZGGNQ9419TA45QD8SFEFF',
          null,
          'TEXT',
          'READY',
          1,
          1,
          JSON.stringify({ id: NOTE_ID }),
          new Date().toISOString(),
        ],
      );

      const client = makeClient([{ status: 201, body: ticketBody() }]);
      const result = applied(await client.createRealtimeTicket({ noteId: NOTE_ID }));
      expect(result.ticket.ticket).toBe(TICKET);

      const tables = await db.driver.getAll<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table'",
      );
      expect(tables.length).toBeGreaterThanOrEqual(3);

      const hits: string[] = [];
      for (const table of tables) {
        const rows = await db.driver.getAll<Record<string, unknown>>(
          `SELECT * FROM "${table.name}"`,
        );
        for (const row of rows) {
          for (const [column, value] of Object.entries(row)) {
            // Текст и BLOB: тикет, положенный в `yjs_snapshot.state`, не должен
            // проходить мимо доказательства только потому, что это байты (AC4).
            const text =
              typeof value === 'string'
                ? value
                : value instanceof Uint8Array
                  ? Buffer.from(value).toString('latin1')
                  : undefined;
            if (text !== undefined && text.includes(TICKET)) {
              hits.push(`${table.name}.${column}`);
            }
          }
        }
      }

      expect(hits).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
