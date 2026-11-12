/**
 * Карантин generation: причины и публичное чтение (E3-S4, AC5; AD-35).
 *
 * Карантин — это строки tail'а с `quarantined = 1`, а не отдельное хранилище.
 * Причина при этом **не колонка**: таблица несёт флаг, а не историю решения
 * (AC1 фиксирует состав колонок), поэтому причина передаётся в `quarantine(...)`
 * и возвращается вызывающему. Здесь она названа один раз — как закрытый набор.
 *
 * Три причины и что они значат:
 * - `GENERATION_MISMATCH` — переданная generation не равна `notes.note_generation`
 *   (в кадре generation нет, её передаёт вызывающий);
 * - `NOTE_GENERATION_STALE` — сервер прислал self-describing `ERROR` без поля
 *   generation: синхронизация заметки остановлена, соединение обязано читаться
 *   как `read-only` без переподключений (порт/статус S3);
 * - `SCHEMA_UNSUPPORTED` — апдейт относится к версии схемы документа, которую эта
 *   сборка не понимает (AD-43), или его байты нечитаемы: разобрать и применить
 *   такой апдейт нельзя, но и удалять его без решения пользователя нельзя.
 *
 * Ни одна из причин не запускает rebase: строки сохраняются до явного решения
 * пользователя (AD-35). Компакция и вытеснение карантин не удаляют (AD-55).
 */

import { openAppDatabase, type Db } from '../../storage';
import { readQuarantinedUpdates } from './tailRepository';
import type { TailQuarantineReason, TailScope, TailUpdate } from './types';

/** Закрытый набор причин карантина (AC5). */
export const TAIL_QUARANTINE_REASONS = [
  'GENERATION_MISMATCH',
  'NOTE_GENERATION_STALE',
  'SCHEMA_UNSUPPORTED',
] as const;

/** Проверка «значение извне — известная причина, а не что угодно». */
export function isTailQuarantineReason(value: unknown): value is TailQuarantineReason {
  return (
    typeof value === 'string' &&
    (TAIL_QUARANTINE_REASONS as readonly string[]).includes(value)
  );
}

/** Зависимости чтения карантина. */
export interface ReadQuarantinedOptions {
  /** Открытие базы; по умолчанию — синглтон приложения. */
  readonly openDatabase?: () => Promise<Pick<Db, 'driver'>>;
}

/**
 * Читает карантинные строки пары `(noteId, generation)` (AC5, AD-35).
 *
 * Только чтение: ни применения, ни удаления, ни «попробовать ещё раз». Строки
 * отдаются целиком, включая байты `update`: это материал для явного решения
 * пользователя (S6) и для диагностики, а не контент для показа в списке.
 */
export async function readQuarantined(
  scope: TailScope,
  options: ReadQuarantinedOptions = {},
): Promise<readonly TailUpdate[]> {
  const openDatabase = options.openDatabase ?? openAppDatabase;
  const db = await openDatabase();

  return readQuarantinedUpdates(db.driver, scope);
}
