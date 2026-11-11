/**
 * Детерминированная dev-фикстура заметок (AC6, AC7).
 *
 * Это НЕ production-путь. `notes.title` — производная колонка с единственным
 * писателем: контентным слоем (AD-26, вне эпика). Здесь заголовок задаётся
 * только у каждой третьей заметки искусственно, чтобы список воспроизводил
 * обе ветки строки: реальный заголовок и детерминированный плейсхолдер, пока
 * контент не скачан (AD-47). Писателем `title` этот модуль не является.
 *
 * Детерминизм — требование воспроизводимости замеров (AC6): фиксированный
 * PRNG, фиксированная база времени, никаких `Math.random()` и `Date.now()`.
 * Поэтому повторный запуск на любой машине даёт те же `id`, `updated_at` и те
 * же значения полей, а идемпотентность записи обеспечивает `insertMany`
 * (`ON CONFLICT(id) DO NOTHING`).
 */

import type { NoteInput, NoteType } from '../repositories/types';

/** Workspace основной фикстуры — 1000 заметок для длинного списка. */
export const SEED_WORKSPACE_ID = 'seed-workspace-a';

/** Второй workspace — 10 заметок для проверки скоупинга (AC3, AC6). */
export const SEED_SECONDARY_WORKSPACE_ID = 'seed-workspace-b';

/** Сколько заметок создаётся в основном workspace. */
export const SEED_NOTE_COUNT = 1000;

/** Сколько заметок создаётся во втором workspace. */
export const SEED_SECONDARY_NOTE_COUNT = 10;

/** База `updated_at`: фиксированный инстант, а не текущее время. */
export const SEED_BASE_UPDATED_AT = '2026-01-01T00:00:00.000Z';

/** Константный seed PRNG: смена значения меняет всю фикстуру. */
export const SEED_PRNG_SEED = 0x5eed_0001;

const MINUTE_MS = 60_000;

const ULID_TIME_LENGTH = 10;

/** Алфавит Crockford base32 — как у ULID, без `I`, `L`, `O`, `U`. */
const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Длина отпечатка workspace и порядкового номера внутри `id`. */
const ULID_WORKSPACE_LENGTH = 7;
const ULID_SEQUENCE_LENGTH = 9;

const TITLE_WORDS = ['План', 'Встреча', 'Идеи', 'Список', 'Черновик', 'Отчёт', 'Поездка', 'Покупки'];

const SEED_BASE_MS = Date.parse(SEED_BASE_UPDATED_AT);

/**
 * mulberry32 — маленький детерминированный PRNG (AC6).
 *
 * Нужен только для разнообразия полей фикстуры; никакой криптографии и
 * никакого отношения к продакшн-генерации ID.
 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function encodeCrockford(value: number, length: number): string {
  let encoded = '';
  let rest = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;

  for (let index = 0; index < length; index += 1) {
    encoded = CROCKFORD_ALPHABET[rest % 32] + encoded;
    rest = Math.floor(rest / 32);
  }

  return encoded;
}

/** FNV-1a: стабильный 32-битный отпечаток workspace для части `id`. */
function workspaceHash(workspaceId: string): number {
  let hash = 0x811c9dc5;

  for (const character of workspaceId) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return hash >>> 0;
}

/**
 * ULID-подобный `id`: 26 символов Crockford base32 — 10 на фиксированное время,
 * 7 на отпечаток workspace и 9 на порядковый номер.
 *
 * Workspace входит в `id` намеренно: иначе `seedNotes` для двух разных
 * workspace с одинаковым `count` выдал бы одинаковые `id`, и вторая пачка
 * молча утонула бы в `ON CONFLICT(id) DO NOTHING` (AC6). Порядковый номер
 * делает `id` уникальным и воспроизводимым, не привязывая его к текущим часам.
 */
export function seedNoteId(workspaceId: string, sequence: number): string {
  return (
    encodeCrockford(SEED_BASE_MS, ULID_TIME_LENGTH) +
    encodeCrockford(workspaceHash(workspaceId), ULID_WORKSPACE_LENGTH) +
    encodeCrockford(sequence, ULID_SEQUENCE_LENGTH)
  );
}

/** Параметры генерации фикстуры одного workspace. */
export interface SeedFixtureOptions {
  readonly workspaceId: string;
  readonly count: number;
  /** Начало порядковых номеров: разные workspace получают разные `id`. */
  readonly sequenceStart?: number;
}

/**
 * Собирает `count` детерминированных `READY`-заметок одного workspace.
 *
 * `updated_at` убывает на минуту от фиксированной базы, поэтому порядок
 * страниц задан данными, а не часами машины. У каждой третьей заметки задан
 * `title`, у остальных он `null` (AC7).
 */
export function buildSeedNotes(options: SeedFixtureOptions): NoteInput[] {
  const { workspaceId, count, sequenceStart = 0 } = options;
  const total = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  const random = mulberry32(SEED_PRNG_SEED + sequenceStart);
  const notes: NoteInput[] = [];

  for (let index = 0; index < total; index += 1) {
    const sequence = sequenceStart + index;
    const updatedAt = new Date(SEED_BASE_MS - index * MINUTE_MS).toISOString();
    const type: NoteType = random() < 0.25 ? 'CHECKLIST' : 'TEXT';
    const version = 1 + Math.floor(random() * 5);
    const title =
      index % 3 === 0 ? `${TITLE_WORDS[Math.floor(random() * TITLE_WORDS.length)]} ${sequence + 1}` : null;

    notes.push({
      id: seedNoteId(workspaceId, sequence),
      workspaceId,
      title,
      type,
      lifecycle: 'READY',
      noteGeneration: 1,
      version,
      updatedAt,
    });
  }

  return notes;
}

/**
 * Полный dev-набор: 1000 заметок в workspace A и 10 в workspace B — одной
 * пачкой, то есть одной эксклюзивной транзакцией (AC6).
 */
export function buildDevSeedNotes(): NoteInput[] {
  return [
    ...buildSeedNotes({ workspaceId: SEED_WORKSPACE_ID, count: SEED_NOTE_COUNT }),
    ...buildSeedNotes({
      workspaceId: SEED_SECONDARY_WORKSPACE_ID,
      count: SEED_SECONDARY_NOTE_COUNT,
      sequenceStart: SEED_NOTE_COUNT,
    }),
  ];
}
