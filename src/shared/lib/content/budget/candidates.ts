/**
 * Кандидаты на вытеснение и порядок LRU (E2-S6, AC3, AC4; AD-55).
 *
 * Что здесь решается. Какие заметки вообще можно вытеснять и в каком порядке
 * идти по ним. Удаление и учёт — в `eviction.ts`, потому что это уже транзакция;
 * здесь только выборка, и её можно проверить на подготовленных строках.
 *
 * Кого вытеснять нельзя (AD-55, AC3):
 * - **видимое/prefetch-окно** — этот контент нужен пользователю прямо сейчас,
 *   его скачивание только что стоило байтов бюджета сессии;
 * - **открытую заметку** — у пользователя на экране документ, исчезновение
 *   которого выглядит как потеря данных;
 * - **заметки с `acked = 0` или `quarantined = 1`** в `yjs_updates` — там
 *   единственная копия неотправленной или конфликтной правки (AD-34, AD-35);
 * - **заметки с командами outbox в незавершённых состояниях** — метаданные ещё
 *   не подтверждены, и снапшот участвует в их отправке (AD-29, AD-31);
 * - **заметки с незавершённым конфликтом generation** — строки старой
 *   generation сохраняются до явного решения пользователя, а не «решаются»
 *   вытеснением (AD-35). В схеме эпика это видно по нескольким строкам
 *   `yjs_snapshot` у одной заметки: снапшот скоупится по generation, и вторая
 *   строка означает, что решение ещё не принято.
 *
 * Почему конфликт generation определяется по данным, а не по флагу в памяти.
 * Реестр недоступности (`state.ts`) живёт в процессе и пуст после перезапуска, а
 * строки старой generation остаются в базе. Если бы защита опиралась на реестр,
 * первый же запуск после падения вытеснил бы материал, который пользователь ещё
 * не решил (AD-35). Поэтому защита — в SQL: заметка с более чем одной generation
 * кандидатом не становится.
 *
 * Порядок (AC4). Сначала заметки, не использовавшиеся ≥ 7 дней, по возрастанию
 * `last_used_at`, затем остальные тоже по возрастанию. Порог включительный:
 * ровно 7 дней — уже «старая» заметка. Второй проход без порога нужен, потому
 * что «давно не открывали» — приоритет, а не условие: если старых не хватило на
 * бюджет, вытесняется самая старая из свежих, а не «ничего».
 */

import { CONTENT_EVICTION_IDLE_AFTER_MS } from '../../../config';
import type { SqlDriver } from '../../storage';
import { tableExists } from './accounting';

/** Имя таблицы outbox: в Epic 2 её нет, появится с sync-эпиком (AD-29). */
export const OUTBOX_TABLE = 'outbox';

/**
 * Состояния команд, при которых заметка защищена (AD-55).
 *
 * `PENDING`/`IN_FLIGHT` — команда ещё не отправлена, `PARKED` — ждёт решения по
 * конфликту, `RESOLVED` — решение принято, но команда ещё не ушла. `REJECTED` и
 * завершённые состояния в этот список не входят: материал больше не нужен.
 */
export const OUTBOX_UNFINISHED_STATES = ['PENDING', 'IN_FLIGHT', 'PARKED', 'RESOLVED'] as const;

/** Заметка-кандидат: ровно одна generation, её размер и «использованность». */
export interface EvictionCandidate {
  readonly noteId: string;
  readonly generation: number;
  /** `yjs_snapshot.last_used_at` — ключ LRU (AD-55). */
  readonly lastUsedAt: number;
  /** `length(state)` этой строки: столько байт освободится (AC1). */
  readonly stateBytes: number;
}

/** Вход выборки кандидатов. */
export interface EvictionCandidateQuery {
  /** «Сейчас» для порога 7 дней; подменяется в тестах (AC4). */
  readonly now: number;
  /** Защищённые id: окно prefetch и открытая заметка (AC3). */
  readonly protectedNoteIds?: readonly string[];
  /** Порог «неиспользованности», мс; по умолчанию 7 дней (AC4). */
  readonly idleAfterMs?: number;
}

/** Строка выборки кандидатов. */
interface CandidateRow {
  readonly note_id: string;
  readonly generation: number;
  readonly last_used_at: number;
  readonly state_bytes: number | null;
}

/**
 * Порядок вытеснения: «давно не использованные» → остальные, внутри — LRU (AC4).
 *
 * Функция чистая: ни базы, ни часов. Это позволяет проверить границу «ровно 7
 * дней» и правило «вчерашняя заметка вытесняется только после старых» на
 * подготовленных числах, не строя базу ради сортировки.
 */
export function sortEvictionCandidates(
  candidates: readonly EvictionCandidate[],
  options: Pick<EvictionCandidateQuery, 'now' | 'idleAfterMs'>,
): readonly EvictionCandidate[] {
  const idleAfterMs = options.idleAfterMs ?? CONTENT_EVICTION_IDLE_AFTER_MS;

  const byAge = (left: EvictionCandidate, right: EvictionCandidate): number =>
    left.lastUsedAt - right.lastUsedAt || left.noteId.localeCompare(right.noteId);

  const stale: EvictionCandidate[] = [];
  const fresh: EvictionCandidate[] = [];

  for (const candidate of candidates) {
    // Граница включительная: `>=` — ровно семь дней уже «старая» заметка (AC4).
    const age = options.now - candidate.lastUsedAt;

    if (age >= idleAfterMs) {
      stale.push(candidate);
    } else {
      fresh.push(candidate);
    }
  }

  return [...stale.sort(byAge), ...fresh.sort(byAge)];
}

/** Строит `NOT IN (?, …)` для защищённых id; пустой список — без условия. */
function protectedClause(ids: readonly string[]): { sql: string; params: string[] } {
  if (ids.length === 0) {
    return { sql: '', params: [] };
  }

  const placeholders = ids.map(() => '?').join(', ');

  return { sql: `s.note_id NOT IN (${placeholders})`, params: [...ids] };
}

/**
 * Читает кандидатов на вытеснение в порядке LRU (AC3, AC4).
 *
 * Один запрос: строки `yjs_snapshot` только текущей generation заметки, без
 * второй generation, без защищённых id, без неотправленных/карантинных апдейтов и
 * без незавершённых команд outbox. Условия по `yjs_updates` и `outbox`
 * добавляются в текст только при наличии таблицы: в схеме Epic 2 их нет, и
 * подзапрос к несуществующей таблице был бы ошибкой, а не пустым множеством.
 */
export async function listEvictionCandidates(
  driver: SqlDriver,
  query: EvictionCandidateQuery,
): Promise<readonly EvictionCandidate[]> {
  const protectedIds = query.protectedNoteIds ?? [];
  const protectedSql = protectedClause(protectedIds);

  const conditions: string[] = [
    'n.note_generation = s.generation',
    // Вторая generation у той же заметки — незавершённый конфликт (AD-35).
    `NOT EXISTS (
       SELECT 1 FROM yjs_snapshot other
       WHERE other.note_id = s.note_id AND other.generation <> s.generation
     )`,
    protectedSql.sql,
  ];
  const params: string[] = [...protectedSql.params];

  if (await tableExists(driver, 'yjs_updates')) {
    conditions.push(
      `NOT EXISTS (
         SELECT 1 FROM yjs_updates u
         WHERE u.note_id = s.note_id AND (u.acked = 0 OR u.quarantined = 1)
       )`,
    );
  }

  if (await tableExists(driver, OUTBOX_TABLE)) {
    const states = OUTBOX_UNFINISHED_STATES.map(() => '?').join(', ');
    conditions.push(
      `NOT EXISTS (
         SELECT 1 FROM ${OUTBOX_TABLE} o
         WHERE o.entity_id = s.note_id AND o.state IN (${states})
       )`,
    );
    params.push(...OUTBOX_UNFINISHED_STATES);
  }

  const sql = `
SELECT s.note_id AS note_id, s.generation AS generation,
       s.last_used_at AS last_used_at, length(s.state) AS state_bytes
FROM yjs_snapshot s
JOIN notes n ON n.id = s.note_id
WHERE ${conditions.filter((condition) => condition !== '').join(' AND ')}
ORDER BY s.last_used_at ASC, s.note_id ASC
`;

  const rows = await driver.getAll<CandidateRow>(sql, [...params]);
  const candidates = rows.map((row) => ({
    noteId: row.note_id,
    generation: row.generation,
    lastUsedAt: row.last_used_at,
    stateBytes: Number(row.state_bytes ?? 0),
  }));

  return sortEvictionCandidates(candidates, { now: query.now, idleAfterMs: query.idleAfterMs });
}
