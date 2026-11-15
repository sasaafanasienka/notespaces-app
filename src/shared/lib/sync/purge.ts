/**
 * Барьер авторизации: fence, закрытие сокетов, вычищение, команды, маркер
 * (E6-S5; AD-2, AD-25, AD-32, AD-35, AD-36, AD-37).
 *
 * Порядок здесь — не удобство, а требование AD-32, и он не переупорядочивается:
 *
 * 1. **fence** — запрет локальных записей для workspace. Ставится **до** любого
 *    чтения его данных: иначе между «прочитали заметки» и «запретили запись»
 *    успела бы пройти правка, которую purge тут же удалил бы, а пользователь
 *    считал бы сохранённой.
 * 2. **close-sockets** — `closeRealtime({userId, noteId})` для каждой известной
 *    заметки workspace и **до** первого `DELETE`: сокет, переживший вычищение,
 *    дописал бы байты в уже удалённую строку и «воскресил» контент отозванного
 *    доступа. `closeAllRealtime` здесь не вызывается вовсе: он закрыл бы сокеты
 *    других workspace, а «других открытых сокетов нет» — утверждение, которое
 *    пришлось бы проверять, а не свойство шага.
 * 3. **purge-content** — `yjs_snapshot` и `yjs_updates` по id заметок из
 *    проекции, все generation (AD-35: после отзыва решение пользователя не
 *    сохраняется).
 * 4. **purge-projection** — `notes` тех же заметок. Контент идёт первым: id
 *    берутся из проекции, и удалить проекцию раньше значило бы потерять список
 *    того, что чистить.
 * 5. **drop-commands** — все команды workspace, включая черновики `CREATE_NOTE`,
 *    у которых строки проекции ещё нет (workspace берётся из `payload_json`
 *    чтением, без переписывания байтов).
 * 6. **marker** — одна строка `access_revocations`: идентификатор workspace,
 *    поколение и момент. Ни текста, ни payload, ни контента.
 *
 * Шаги 3–6 выполняются **в одной** транзакции вызывающего (`sync/changes.ts`
 * открывает её на страницу и пишет туда же курсор и `authorization_generation`,
 * AC1/AC8). Поэтому падение любого шага откатывает все четыре: данные не
 * полустёрты, маркера нет, курсора нет. Fence и закрытые сокеты при этом не
 * откатываются — они не в базе, и это правильно: доступ уже отозван, повтор
 * барьера обязан начать снова с fence.
 *
 * Объём вычищения задаётся `invalidates` (AC4). `WORKSPACE` и `NOTE` дают один и
 * тот же локальный объём: отдельной таблицы workspace нет, а расписание и
 * occurrence — дети заметки, поэтому чистятся вместе с ней. С E7-S2 у
 * `SCHEDULE` и `OCCURRENCE` есть свои таблицы, и объём перестал быть булевым
 * флагом: `SCHEDULE` чистит расписания и их даты, `OCCURRENCE` — только даты,
 * `MEMBERSHIP` — ничего. Пустой или отсутствующий `invalidates` — весь workspace
 * (fail-safe: лучше удалить, чем оставить данные отозванного доступа). Команды
 * отбрасываются всегда: после отзыва они не нужны и не должны переживать purge
 * (AC5).
 *
 * `sync_state` не удаляется (AC4): курсор принадлежит пользователю, а не
 * workspace, и двигается вместе со страницей.
 *
 * Наблюдаемость (AD-39): наружу уходят только `workspaceId`, поколение, список
 * `invalidates` и счётчики — ни текста заметки, ни payload, ни байтов.
 */

import {
  deleteOccurrencesByWorkspace,
  deleteSchedulesByWorkspace,
  type SqlDriver,
} from '../storage';
import { fenceWorkspaceNotes } from '../content';
import { closeRealtime, realtimeSocketsCount } from '../realtime';

/** Шаги барьера в порядке исполнения (AC1). */
export type PurgeStep =
  | 'fence'
  | 'close-sockets'
  | 'purge-content'
  | 'purge-projection'
  | 'drop-commands'
  | 'marker';

/** Порядок шагов — объявлен данными, чтобы тест сравнивал с ним, а не с литералом. */
export const PURGE_STEPS: readonly PurgeStep[] = [
  'fence',
  'close-sockets',
  'purge-content',
  'purge-projection',
  'drop-commands',
  'marker',
];

/** Виды, которые контракт 1.1.0 может назвать в `invalidates` (AC4). */
export const INVALIDATES_SCOPES = [
  'WORKSPACE',
  'MEMBERSHIP',
  'NOTE',
  'SCHEDULE',
  'OCCURRENCE',
] as const;

/** Вид вычищаемых данных с точки зрения локальной схемы. */
export type InvalidateScope = (typeof INVALIDATES_SCOPES)[number];

/** Сколько удалено — только числа (AD-39). */
export interface PurgeCounts {
  /** Строк `notes`, удалённых у workspace. */
  readonly notes: number;
  /** Строк `yjs_snapshot` и `yjs_updates`, удалённых по этим заметкам. */
  readonly contentRows: number;
  /** Строк `schedules`, удалённых у workspace (E7-S2). */
  readonly schedules: number;
  /** Строк `occurrences`, удалённых у workspace (E7-S2). */
  readonly occurrences: number;
  /** Строк `outbox`, отброшенных у workspace. */
  readonly commands: number;
  /** Сокетов реально закрыто (разница `realtimeSocketsCount` до и после). */
  readonly socketsClosed: number;
}

/**
 * Что именно чистится в локальной схеме (E7-S2, AC7).
 *
 * Три независимых объёма, а не строка `'workspace' | 'none'`: после появления
 * таблиц `schedules`/`occurrences` `invalidates: ['SCHEDULE']` означает «есть
 * что удалить», и булев флаг сделал бы этот случай неотличимым от «чистить
 * нечего».
 */
export interface PurgeVolume {
  /** `notes` и контент (`yjs_snapshot`/`yjs_updates`). */
  readonly notes: boolean;
  /** `schedules` и — как следствие — occurrence этих расписаний. */
  readonly schedules: boolean;
  /** `occurrences`. */
  readonly occurrences: boolean;
}

/** Итог одного барьера: что вычищено и в каком порядке (AC1, AD-39). */
export interface AccessRevokedOutcome {
  /** Workspace, доступ к которому отозван (id разрешён AD-39). */
  readonly workspaceId: string;
  /** Поколение, на котором доступ отозван: оно же значение маркера. */
  readonly authorizationGeneration: number;
  /** Что сервер назвал в `invalidates`; пусто — весь workspace (AC4). */
  readonly invalidates: readonly string[];
  /**
   * Локальный объём: `workspace` — чистились данные workspace (заметки,
   * контент, расписания, occurrence), `none` — только команды и маркер.
   *
   * Значение осталось двоичным намеренно: оно отвечает на вопрос «осталось ли
   * на устройстве что-то из данных отозванного workspace», а не «какие именно
   * таблицы тронуты» — последнее видно в `counts`.
   */
  readonly scope: 'workspace' | 'none';
  /** Сколько удалено. */
  readonly counts: PurgeCounts;
  /** Наблюдённая трасса шагов в порядке исполнения. */
  readonly trace: readonly PurgeStep[];
}

/** Вход барьера: всё, что пришло изменением и что нужно для маркера. */
export interface AccessRevokedInput {
  /** Пользователь текущей сессии: ключ realtime-комнат (AD-2, AD-37). */
  readonly userId: string;
  /** Workspace из `data.workspaceId` барьера. */
  readonly workspaceId: string;
  /** `data.authorizationGeneration` — поколение отзыва, оно же маркер. */
  readonly authorizationGeneration: number;
  /** `data.invalidates`; отсутствие трактуется как «весь workspace» (AC4). */
  readonly invalidates?: readonly string[];
  /** Момент маркера; инъектируется тестом, по умолчанию `Date.now` (AC6). */
  readonly now?: () => number;
}

/** Durable-маркер «доступ отозван» (AC6). */
export interface AccessRevocation {
  /** Workspace, к которому больше нет доступа. */
  readonly workspaceId: string;
  /** Поколение отзыва: страница с большим снимает маркер. */
  readonly authorizationGeneration: number;
  /** Момент вычищения, мс epoch. */
  readonly purgedAt: number;
}

const SELECT_WORKSPACE_NOTES_SQL = 'SELECT id FROM notes WHERE workspace_id = ? ORDER BY id ASC';

const COUNT_CONTENT_SQL = (table: 'yjs_snapshot' | 'yjs_updates', holes: string): string =>
  `SELECT COUNT(*) AS total FROM ${table} WHERE note_id IN (${holes})`;

const DELETE_CONTENT_SQL = (table: 'yjs_snapshot' | 'yjs_updates', holes: string): string =>
  `DELETE FROM ${table} WHERE note_id IN (${holes})`;

const COUNT_NOTES_SQL = (holes: string): string =>
  `SELECT COUNT(*) AS total FROM notes WHERE id IN (${holes})`;

const DELETE_NOTES_SQL = (holes: string): string => `DELETE FROM notes WHERE id IN (${holes})`;

/**
 * Команды workspace: по `entity_id` и — отдельно — все `CREATE_NOTE`.
 *
 * Два запроса, а не `SELECT * FROM outbox`: у терминальных строк нет срока
 * жизни, и полный скан с payload'ами каждого когда-либо отправленного намерения
 * рос бы вместе с историей пользователя. Здесь читаются только строки заметок
 * workspace и черновики; `payload_json` остальных `CREATE_NOTE` не выгружается.
 */
const SELECT_COMMANDS_BY_ENTITY_SQL = (holes: string): string =>
  `SELECT command_id, entity_id, type, payload_json FROM outbox WHERE entity_id IN (${holes})`;

const SELECT_CREATE_NOTE_SQL = `
SELECT command_id, entity_id, type, payload_json FROM outbox WHERE type = ?
`;

const COUNT_COMMANDS_SQL = (holes: string): string =>
  `SELECT COUNT(*) AS total FROM outbox WHERE command_id IN (${holes})`;

const DELETE_COMMANDS_SQL = (holes: string): string =>
  `DELETE FROM outbox WHERE command_id IN (${holes})`;

const SELECT_MARKERS_SQL = `
SELECT workspace_id, authorization_generation, purged_at
FROM access_revocations
ORDER BY workspace_id ASC
`;

/**
 * Маркер пишется монотонно.
 *
 * `ON CONFLICT` не даёт появиться второй строке (PK по `workspace_id`), а
 * `WHERE` не даёт позднему повтору **понизить** поколение: страница со старой
 * generation не должна откатить маркер и открыть доступ, которого нет.
 */
const UPSERT_MARKER_SQL = `
INSERT INTO access_revocations (workspace_id, authorization_generation, purged_at)
VALUES (?, ?, ?)
ON CONFLICT(workspace_id) DO UPDATE SET
  authorization_generation = excluded.authorization_generation,
  purged_at = excluded.purged_at
WHERE excluded.authorization_generation >= access_revocations.authorization_generation
`;

const DELETE_MARKER_SQL = `
DELETE FROM access_revocations
WHERE workspace_id = ? AND authorization_generation < ?
`;

/**
 * Предел числа параметров одного запроса.
 *
 * SQLite (и `node:sqlite`, и `expo-sqlite`) ограничивает число параметров
 * запроса; пачка заметок на устройстве легко больше лимита. Чанк меньше любого
 * из известных пределов, поэтому удаление не превращается в «а у больших
 * workspace'ов падает».
 */
const PARAM_CHUNK = 400;

/** Делит список на пачки по `PARAM_CHUNK`, сохраняя порядок. */
function chunk<T>(items: readonly T[]): readonly (readonly T[])[] {
  const chunks: T[][] = [];

  for (let index = 0; index < items.length; index += PARAM_CHUNK) {
    chunks.push(items.slice(index, index + PARAM_CHUNK));
  }

  return chunks;
}

/** Плейсхолдеры `?, ?, ?` для `IN (…)`. */
function holes(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

/**
 * Разбирает `invalidates` в локальный объём; пусто/нет — весь workspace (AC4).
 *
 * Правила названы данными, а не ветвлением по месту:
 * - `WORKSPACE` и `NOTE` — всё: заметка и есть строка workspace в этой схеме, а
 *   расписание с occurrence — её дети (ADR: ссылочной целостности в базе нет,
 *   её держат репозитории, и оставить ребёнка после удаления родителя нельзя);
 * - `SCHEDULE` — расписания и их occurrence: расписание без дат осталось бы
 *   половиной состояния, а даты без расписания не бывают (E7-S2, AC3);
 * - `OCCURRENCE` — только occurrence;
 * - `MEMBERSHIP` — ничего: локальной таблицы участников нет и не появится;
 * - неизвестный вид — та же неопределённость, что пустой `invalidates`:
 *   fail-safe важнее «не удалить лишнего» (AC4).
 *
 * `WORKSPACE` сильнее остальных: он не сужается до перечисленного рядом.
 */
export function resolveInvalidateVolume(
  invalidates: readonly string[] | undefined,
): PurgeVolume {
  const named = (invalidates ?? []).filter((scope) => scope.length > 0);
  const known = new Set<string>(INVALIDATES_SCOPES);
  const everything: PurgeVolume = { notes: true, schedules: true, occurrences: true };

  if (named.length === 0 || named.some((scope) => !known.has(scope))) {
    return everything;
  }

  if (named.includes('WORKSPACE') || named.includes('NOTE')) {
    return everything;
  }

  const schedules = named.includes('SCHEDULE');

  return {
    notes: false,
    schedules,
    occurrences: schedules || named.includes('OCCURRENCE'),
  };
}

/** Читает durable-маркеры барьера (AC6). Отсутствие строк — пустой список. */
export async function readAccessRevocations(
  reader: SqlDriver,
): Promise<readonly AccessRevocation[]> {
  const rows = await reader.getAll<{
    workspace_id: string;
    authorization_generation: number;
    purged_at: number;
  }>(SELECT_MARKERS_SQL);

  return rows.map((row) => ({
    workspaceId: row.workspace_id,
    authorizationGeneration: row.authorization_generation,
    purgedAt: row.purged_at,
  }));
}

/** Id всех известных заметок workspace — то, что чистится и чьи сокеты закрываются. */
export async function collectWorkspaceNoteIds(
  reader: SqlDriver,
  workspaceId: string,
): Promise<readonly string[]> {
  const rows = await reader.getAll<{ id: string }>(SELECT_WORKSPACE_NOTES_SQL, [workspaceId]);

  return rows.map((row) => row.id);
}

/**
 * Ставит fence на workspace и закрывает сокеты его заметок (шаги 1–2, AC1–AC3).
 *
 * Вызывается **до** транзакции вычищения: fence обязан стоять до первого чтения
 * данных workspace, а сокет — закрыться до первого `DELETE` (проверяется
 * тестом-обёрткой драйвера, а не глазами). Порядок внутри:
 * `fence(workspace)` → чтение id заметок → `fence(notes)` → закрытие сокетов.
 * Чтение идёт после запрета записи, поэтому набор заметок не может измениться
 * между закрытием сокетов и транзакцией: любая запись в workspace уже
 * отвергается fence'ом.
 */
export interface PreparedAccessRevoked {
  /** Известные заметки workspace на момент барьера. */
  readonly noteIds: readonly string[];
  /** Сколько сокетов реально закрыто. */
  readonly socketsClosed: number;
  /** Наблюдённая часть трассы (шаги 1–2). */
  readonly trace: readonly PurgeStep[];
}

export async function prepareAccessRevoked(
  driver: SqlDriver,
  input: AccessRevokedInput,
): Promise<PreparedAccessRevoked> {
  // (1) fence — до любого чтения данных workspace.
  fenceWorkspaceNotes(input.workspaceId, []);

  const noteIds = await collectWorkspaceNoteIds(driver, input.workspaceId);
  fenceWorkspaceNotes(input.workspaceId, noteIds);

  // (2) сокеты — до первого DELETE. Считается разница, а не число вызовов:
  // заметка без сокета не «закрывает» ничего, и счётчик обязан это показать.
  const socketsBefore = realtimeSocketsCount();
  for (const noteId of noteIds) {
    closeRealtime({ userId: input.userId, noteId });
  }
  const socketsClosed = socketsBefore - realtimeSocketsCount();

  return { noteIds, socketsClosed, trace: ['fence', 'close-sockets'] };
}

/** Итог шагов 3–6: только числа, без контента (AD-39). */
export interface PurgeInTransactionResult {
  readonly counts: PurgeCounts;
  /** Локальный объём, который назвал `invalidates` (AC4). */
  readonly scope: 'workspace' | 'none';
  /** Ключи заметок удалённой проекции — для снятия per-note fence. */
  readonly removedNoteIds: readonly string[];
  /** Шаги, выполненные внутри транзакции, в порядке исполнения. */
  readonly trace: readonly PurgeStep[];
}

/**
 * Удаляет контент и проекцию названного объёма; возвращает счётчики (AC4).
 *
 * Порядок внутри шага — часть AD-32: контент **всех** заметок удаляется до
 * проекции, потому что id контента берутся из неё. С E7-S2 в этом же шаге
 * чистятся `schedules` и `occurrences`: они — часть проекции (подтверждённое
 * состояние), а не отдельный шаг, и порядок `fence → сокеты → контент →
 * проекция → команды → маркер` не переупорядочивается (E7-S2, AC7).
 *
 * Объём задаётся тремя флагами, а не «что у нас есть»: `SCHEDULE` без заметок —
 * законный вызов, и он обязан удалить расписание и его даты, оставив `notes` и
 * контент нетронутыми.
 */
async function purgeWorkspaceRows(
  tx: SqlDriver,
  noteIds: readonly string[],
  volume: PurgeVolume,
): Promise<{
  readonly notes: number;
  readonly contentRows: number;
  readonly schedules: number;
  readonly occurrences: number;
}> {
  let contentRows = 0;
  let notes = 0;

  // Два прохода, а не один: контент **всех** заметок удаляется до проекции,
  // иначе «сначала контент, затем проекция» выполнялось бы только внутри пачки.
  if (volume.notes) {
    for (const part of chunk(noteIds)) {
      const placeholders = holes(part.length);
      const snapshotRows = await tx.getAll<{ total: number }>(
        COUNT_CONTENT_SQL('yjs_snapshot', placeholders),
        [...part],
      );
      const updateRows = await tx.getAll<{ total: number }>(
        COUNT_CONTENT_SQL('yjs_updates', placeholders),
        [...part],
      );

      await tx.run(DELETE_CONTENT_SQL('yjs_snapshot', placeholders), [...part]);
      await tx.run(DELETE_CONTENT_SQL('yjs_updates', placeholders), [...part]);

      contentRows += (snapshotRows[0]?.total ?? 0) + (updateRows[0]?.total ?? 0);
    }

    for (const part of chunk(noteIds)) {
      const placeholders = holes(part.length);
      const noteRows = await tx.getAll<{ total: number }>(COUNT_NOTES_SQL(placeholders), [...part]);

      await tx.run(DELETE_NOTES_SQL(placeholders), [...part]);
      notes += noteRows[0]?.total ?? 0;
    }
  }

  // Дети заметки удаляются по её id: `workspace_id` у `schedules`/`occurrences`
  // нет, а id собраны барьером до удаления проекции (E7-S2, AC7).
  const schedules = volume.schedules ? await deleteSchedulesByWorkspace(tx, noteIds) : 0;
  const occurrences = volume.occurrences
    ? await deleteOccurrencesByWorkspace(tx, noteIds)
    : 0;

  return { notes, contentRows, schedules, occurrences };
}

/**
 * `workspaceId` из сохранённого `payload_json` — чтение, а не правка (AC5).
 *
 * `JSON.parse` вместо `parsePayload`: испорченная строка не должна отменять
 * вычищение (fail-safe барьера важнее диагностики отдельной команды), а
 * `parsePayload` бросает типизированно. Здесь испорченный payload просто не
 * называет workspace, и строка удаляется только по `entity_id`.
 */
function payloadWorkspaceId(payloadJson: string): string | null {
  try {
    const parsed: unknown = JSON.parse(payloadJson);

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }

    const value = (parsed as Readonly<Record<string, unknown>>)['workspaceId'];

    return typeof value === 'string' && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

/**
 * Отбрасывает команды workspace (шаг 5, AC5).
 *
 * Две причины удалить строку: её `entity_id` — заметка workspace (собрано до
 * удаления проекции) или это `CREATE_NOTE` черновика, у которого строки
 * проекции ещё нет, а workspace назван в `payload_json`. Второе условие и есть
 * причина, по которой `entity_id` недостаточен: у черновика его просто нет в
 * `notes`. `payload_json` не переписывается — только читается.
 *
 * Терминальные команды (`APPLIED`/`RESOLVED`/`REJECTED`) удаляются наравне с
 * остальными: после отзыва они не нужны и не должны переживать purge (AC5).
 */
async function dropWorkspaceCommands(
  tx: SqlDriver,
  workspaceId: string,
  noteIds: ReadonlySet<string>,
): Promise<number> {
  const doomed = new Set<string>();

  for (const part of chunk([...noteIds])) {
    const rows = await tx.getAll<{ command_id: string }>(
      SELECT_COMMANDS_BY_ENTITY_SQL(holes(part.length)),
      [...part],
    );

    for (const row of rows) {
      doomed.add(row.command_id);
    }
  }

  const drafts = await tx.getAll<{ command_id: string; payload_json: string }>(
    SELECT_CREATE_NOTE_SQL,
    ['CREATE_NOTE'],
  );

  for (const draft of drafts) {
    if (payloadWorkspaceId(draft.payload_json) === workspaceId) {
      doomed.add(draft.command_id);
    }
  }

  if (doomed.size === 0) {
    return 0;
  }

  let removed = 0;

  for (const part of chunk([...doomed])) {
    const placeholders = holes(part.length);
    const counted = await tx.getAll<{ total: number }>(COUNT_COMMANDS_SQL(placeholders), [...part]);
    await tx.run(DELETE_COMMANDS_SQL(placeholders), [...part]);
    removed += counted[0]?.total ?? 0;
  }

  return removed;
}

/**
 * Шаги 3–6 барьера внутри уже открытой транзакции страницы (AC1, AC4–AC6).
 *
 * Своей транзакции не открывает: `sync/changes.ts` обязан записать в ту же
 * транзакцию изменения других workspace и курсор с поколением, иначе падение
 * между purge и курсором оставило бы полустёртое состояние.
 */
export async function applyAccessRevokedInTransaction(
  tx: SqlDriver,
  input: AccessRevokedInput,
  prepared: Pick<PreparedAccessRevoked, 'noteIds'>,
): Promise<PurgeInTransactionResult> {
  const volume = resolveInvalidateVolume(input.invalidates);
  const trace: PurgeStep[] = [];

  // (3) контент и (4) проекция — один шаг AD-32: id контента берутся из
  // проекции, поэтому контент удаляется первым (AC4). С E7-S2 в этот же шаг
  // входят `schedules`/`occurrences`; шаг наблюдается в трассе ровно один раз.
  const purged =
    volume.notes || volume.schedules || volume.occurrences
      ? await purgeWorkspaceRows(tx, prepared.noteIds, volume)
      : { notes: 0, contentRows: 0, schedules: 0, occurrences: 0 };

  if (volume.notes) {
    trace.push('purge-content');
  }

  if (volume.notes || volume.schedules || volume.occurrences) {
    trace.push('purge-projection');
  }

  // (5) команды — всегда: после отзыва они не нужны (AC5).
  const commands = await dropWorkspaceCommands(tx, input.workspaceId, new Set(prepared.noteIds));
  trace.push('drop-commands');

  // (6) маркер: одна строка без данных (AC6).
  const purgedAt = (input.now ?? Date.now)();

  await tx.run(UPSERT_MARKER_SQL, [input.workspaceId, input.authorizationGeneration, purgedAt]);
  trace.push('marker');

  // `scope` отвечает на вопрос «остались ли на устройстве данные отозванного
  // workspace»: `MEMBERSHIP` не чистит ни одной строки данных, поэтому `none`,
  // а `SCHEDULE`/`OCCURRENCE` — `workspace`, хотя `notes` не тронуты.
  const scope =
    volume.notes || volume.schedules || volume.occurrences ? 'workspace' : 'none';

  return {
    counts: {
      notes: purged.notes,
      contentRows: purged.contentRows,
      schedules: purged.schedules,
      occurrences: purged.occurrences,
      commands,
      socketsClosed: 0,
    },
    scope,
    removedNoteIds: volume.notes ? prepared.noteIds : [],
    trace,
  };
}

/**
 * Полный барьер: шаги 1–6 с собственной транзакцией (AC1).
 *
 * Нужен там, где барьер приходит не страницей pull (код закрытия `1008` с
 * `ACCESS_REVOKED`, `sync/changes.ts` его не зовёт) и в тестах трассы. Одна
 * реализация шагов: обе точки входа используют `prepareAccessRevoked` и
 * `applyAccessRevokedInTransaction`, второго пути вычищения нет.
 */
export async function applyAccessRevoked(
  driver: SqlDriver,
  input: AccessRevokedInput,
): Promise<AccessRevokedOutcome> {
  const prepared = await prepareAccessRevoked(driver, input);

  const purged = await driver.withExclusiveTransaction(async (tx) =>
    applyAccessRevokedInTransaction(tx, input, prepared),
  );

  return {
    workspaceId: input.workspaceId,
    authorizationGeneration: input.authorizationGeneration,
    invalidates: [...(input.invalidates ?? [])],
    scope: purged.scope,
    counts: { ...purged.counts, socketsClosed: prepared.socketsClosed },
    trace: [...prepared.trace, ...purged.trace],
  };
}

/**
 * Снимает маркер: страница с поколением выше принесла новый доступ (AC6, AC2).
 *
 * `DELETE … WHERE authorization_generation < ?` — часть транзакции страницы:
 * маркер исчезает ровно вместе с применением её изменений. Синхронный возврат
 * «сколько строк» невозможен (у `SqlDriver.run` нет счётчика), поэтому факт
 * удаления определяется тем, что вызывающий уже прочитал маркер и сравнил
 * поколения.
 */
export async function deleteAccessRevocationsInTransaction(
  tx: SqlDriver,
  workspaceId: string,
  pageGeneration: number,
): Promise<void> {
  await tx.run(DELETE_MARKER_SQL, [workspaceId, pageGeneration]);
}
