/**
 * Состояние контента строки списка (AC7, UX-DR2).
 *
 * Три различимых состояния, и различать их обязательно, потому что подписи
 * разные:
 * - `loaded` — снапшот текущей generation есть: контент скачан и применён;
 * - `missing` — «ещё не скачано»: строки нет, и это нормальный старт;
 * - `unavailable` — «контент недоступен»: сервер ответил `404`/`409`, guard схемы
 *   не пропустил документ или снапшот вытеснен по бюджету (AD-55). Для отказов
 *   повтор запроса бессмысленен до следующего изменения generation, для
 *   вытеснения — наоборот: `EVICTED` снимается первым же успешным `GET`.
 *
 * Почему реестр в памяти, а не колонка. В `yjs_snapshot` нет и не может быть
 * колонки статуса: миграция v2 закреплена в E2-S1, а инвариант эпика запрещает
 * создавать контентные таблицы/колонки «на будущее» (таблица tail-апдейтов не
 * создаётся, состав `yjs_snapshot` фиксирован AD-55). Поэтому терминальный
 * отказ живёт как состояние процесса, ключ — `(noteId, generation)`; после
 * перезапуска заметка снова читается как `missing` и один раз пробуется сеть.
 * Это осознанная цена: она не создаёт второго владельца строки и не превращает
 * проекцию в место, где хранится контентное состояние.
 *
 * Реестр не является кэшем ответов (AD-51): он хранит только причину отказа и
 * не содержит ни байтов, ни ETag.
 */

import type { SqlDriver } from '../storage';
import {
  readSnapshotKeysByWorkspace,
  readSnapshotMeta,
} from './snapshot/snapshotRepository';

/** Состояние контента для текущей generation (AC7). */
export type NoteContentState = 'loaded' | 'missing' | 'unavailable';

/** Причина недоступности контента; `null` — недоступности нет. */
export type NoteContentUnavailableReason =
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'SCHEMA_UNSUPPORTED'
  | 'TYPE_MISMATCH'
  | 'GENERATION_MISMATCH'
  | 'DOCUMENT_SCHEMA_INVALID'
  /**
   * Ответ крупнее лимита заметки (E2-S5, AC4).
   *
   * Отказ терминален для сессии: сервер отдаст тот же размер и в следующий раз,
   * поэтому очередь prefetch помечает заметку недоступной и идёт дальше, а не
   * возвращает её в окно навсегда.
   */
  | 'CONTENT_TOO_LARGE'
  /**
   * Контент вытеснен по бюджету устройства (E2-S6, AC5; AD-55).
   *
   * Отличается от остальных причин тем, что это не отказ: снапшот удалён ради
   * места, `notes.title` остался, и повторный `GET` восстановит контент. Поэтому
   * `EVICTED` не исключает заметку из окна prefetch навсегда — в отличие от
   * `NOT_FOUND` или `CONTENT_TOO_LARGE`, повтор по которым вернёт тот же
   * результат (см. `isTerminalUnavailableReason`).
   */
  | 'EVICTED'
  /**
   * Тело `NoteContent` не той формы (E2-S5, AC4).
   *
   * Это расхождение с контрактом, а не сетевая ошибка: повторять запрос в той же
   * сессии бессмысленно, пока сервер не исправлен.
   */
  | 'INVALID_CONTENT_BODY';

const UNAVAILABLE = new Map<string, NoteContentUnavailableReason>();

function availabilityKey(noteId: string, generation: number): string {
  return `${noteId}\u0000${generation}`;
}

/** Помечает контент недоступным до смены generation (AC3, AC7). */
export function markContentUnavailable(
  noteId: string,
  generation: number,
  reason: NoteContentUnavailableReason,
): void {
  UNAVAILABLE.set(availabilityKey(noteId, generation), reason);
}

/** Снимает отметку недоступности: контент снова пришёл и применился. */
export function clearContentUnavailable(noteId: string, generation: number): void {
  UNAVAILABLE.delete(availabilityKey(noteId, generation));
}

/** Причина недоступности, если контент был помечен; иначе `null`. */
export function readContentUnavailableReason(
  noteId: string,
  generation: number,
): NoteContentUnavailableReason | null {
  return UNAVAILABLE.get(availabilityKey(noteId, generation)) ?? null;
}

/**
 * Забывает все отметки.
 *
 * Нужна после полного wipe (AD-37: смена пользователя, явный logout): строки
 * снапшотов исчезают, но реестр живёт в памяти процесса и иначе пережил бы
 * очистку хранилища. Экспортируется наружу, чтобы wipe сессии мог её вызвать,
 * не зная о внутреннем устройстве контентного слоя.
 */
export function resetContentAvailability(): void {
  UNAVAILABLE.clear();
}

/**
 * Терминальна ли причина: вернёт ли повторный `GET` тот же отказ (E2-S6, AC5).
 *
 * `NOT_FOUND`/`CONFLICT` термальны, пока не сменится generation; guard'ы схемы и
 * типа — пока сервер не исправлен; слишком крупный ответ и битое тело — по той же
 * причине. `EVICTED` — не терминальна: контент удалён ради бюджета, и следующий
 * `GET` его восстановит (AD-55). Окну prefetch это различие нужно, чтобы
 * вытесненная заметка не выпала из окна навсегда: без него вытеснение выглядело
 * бы как «контент пропал», а не «контент освободили».
 */
export function isTerminalUnavailableReason(reason: NoteContentUnavailableReason): boolean {
  return reason !== 'EVICTED';
}

/**
 * Комбинирует наличие строки снапшота и терминальный отказ в состояние (AC7).
 *
 * Отметка недоступности сильнее наличия строки: `404` после успешной загрузки
 * (заметку удалили) обязан показать «недоступно», иначе UI продолжит обещать
 * контент, которого больше нет. Снапшот при этом не удаляется — он ещё
 * пригодится, если заметка вернётся в той же generation.
 */
export function resolveContentState(input: {
  readonly hasSnapshot: boolean;
  readonly unavailableReason?: NoteContentUnavailableReason | null;
}): NoteContentState {
  if (input.unavailableReason !== undefined && input.unavailableReason !== null) {
    return 'unavailable';
  }

  return input.hasSnapshot ? 'loaded' : 'missing';
}

/** Ключ снимка без байтов: пара, по которой список отличает `loaded` от `missing`. */
export interface NoteSnapshotKey {
  readonly noteId: string;
  readonly generation: number;
}

/**
 * Ключи снимков workspace одним локальным чтением (E3H-S2, AC2, AD-54).
 *
 * Ни HTTP, ни колонки `state`. `readNoteContentState` этой функцией не
 * заменяется: открытая заметка по-прежнему читает одну пару и реестр отказов.
 */
export async function readWorkspaceSnapshotKeys(
  driver: SqlDriver,
  workspaceId: string,
): Promise<readonly NoteSnapshotKey[]> {
  return readSnapshotKeysByWorkspace(driver, workspaceId);
}

/** Читает состояние контента из SQLite и реестра — без сети (AC7). */
export async function readNoteContentState(
  driver: SqlDriver,
  noteId: string,
  generation: number,
): Promise<NoteContentState> {
  const unavailableReason = readContentUnavailableReason(noteId, generation);

  if (unavailableReason !== null) {
    return resolveContentState({ hasSnapshot: true, unavailableReason });
  }

  const meta = await readSnapshotMeta(driver, noteId, generation);

  return resolveContentState({ hasSnapshot: meta !== null });
}
