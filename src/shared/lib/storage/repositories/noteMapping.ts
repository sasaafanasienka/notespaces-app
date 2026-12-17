/**
 * Маппинг между формой контракта (camelCase JSON) и колонками SQLite
 * (snake_case) — единственный модуль, где эти два словаря встречаются (AC5).
 *
 * Два правила, которые здесь держатся:
 * - `raw_json` — исходный JSON целиком. Он пишется из того же объекта, из
 *   которого собраны колонки, поэтому неизвестные поля контракта доезжают до
 *   базы и не теряются при повторной записи строки (AD-38);
 * - неизвестное значение enum не подменяется известным (AD-38): в проекции
 *   оно становится `UNSUPPORTED`, а в SQLite остаётся исходной строкой.
 */

import {
  UNSUPPORTED,
  type NoteInput,
  type NoteLifecycle,
  type NoteLifecycleValue,
  type NoteProjection,
  type NoteType,
  type NoteTypeValue,
} from './types';

/** Колонка `notes` в том виде, в каком её отдаёт драйвер (snake_case). */
export interface NoteRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly title: string | null;
  readonly type: string;
  readonly lifecycle: string;
  readonly note_generation: number;
  readonly version: number;
  readonly raw_json: string;
  readonly updated_at: string;
}

/** Колонки `notes` в порядке записи: один список для `SELECT` и `INSERT`. */
export const NOTE_COLUMNS = [
  'id',
  'workspace_id',
  'title',
  'type',
  'lifecycle',
  'note_generation',
  'version',
  'raw_json',
  'updated_at',
] as const;

const NOTE_TYPES: readonly string[] = ['TEXT', 'CHECKLIST'];

const NOTE_LIFECYCLES: readonly string[] = ['CREATING', 'READY', 'TOMBSTONED', 'PURGING', 'PURGED'];

function isNoteType(value: string): value is NoteType {
  return NOTE_TYPES.includes(value);
}

function isNoteLifecycle(value: string): value is NoteLifecycle {
  return NOTE_LIFECYCLES.includes(value);
}

/**
 * `type` строки → значение проекции. Незнакомое значение остаётся
 * незнакомым: `UNSUPPORTED`, а не первый подходящий тип (AD-38).
 */
export function toNoteTypeValue(value: string): NoteTypeValue {
  return isNoteType(value) ? value : UNSUPPORTED;
}

/** `lifecycle` строки → значение проекции; незнакомое — `UNSUPPORTED` (AD-38). */
export function toNoteLifecycleValue(value: string): NoteLifecycleValue {
  return isNoteLifecycle(value) ? value : UNSUPPORTED;
}

/**
 * Собирает строку `notes` из заметки контракта.
 *
 * `raw_json` — `JSON.stringify` входного объекта: и известные, и неизвестные
 * поля попадают в базу без разбора схемой, поэтому повторная запись той же
 * строки не может «потерять» поле, которого клиент не знает (AD-38).
 */
export function toNoteRow(note: NoteInput): NoteRow {
  // `id TEXT PRIMARY KEY` в SQLite (не INTEGER PRIMARY KEY) допускает NULL, а
  // два таких значения не конфликтуют между собой: строка без `id` сломала бы
  // и keyset-порядок, и идемпотентность записи (AC6). Поэтому идентификатор
  // проверяется на границе репозитория, а не «где-нибудь в sync».
  if (typeof note.id !== 'string' || note.id.length === 0) {
    throw new Error('Note id must be a non-empty string');
  }

  return {
    id: note.id,
    workspace_id: note.workspaceId,
    title: note.title ?? null,
    type: note.type,
    lifecycle: note.lifecycle,
    note_generation: note.noteGeneration,
    version: note.version,
    raw_json: JSON.stringify(note),
    updated_at: note.updatedAt,
  };
}

/** Строка `notes` → проекция списка (snake_case → camelCase). */
export function toNoteProjection(row: NoteRow): NoteProjection {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    type: toNoteTypeValue(row.type),
    lifecycle: toNoteLifecycleValue(row.lifecycle),
    noteGeneration: row.note_generation,
    version: row.version,
    updatedAt: row.updated_at,
    title: row.title,
    rawJson: row.raw_json,
  };
}
