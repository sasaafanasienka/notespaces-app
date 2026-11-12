/**
 * Вытеснение контента по бюджету устройства (E2-S6, AC2, AC5, AC6; AD-25, AD-55).
 *
 * Что делает модуль. Считает занятый объём, сравнивает с бюджетом и — если объём
 * больше — удаляет контент заметок в порядке LRU, пока объём не уложится в бюджет
 * или не кончатся кандидаты. Всё это в **одной эксклюзивной транзакции**: учёт,
 * выбор кандидатов и удаление. Иначе между «посчитали 65 MiB» и «удалили строку»
 * могла бы пройти чужая запись, и решение принималось бы по устаревшему числу
 * (AD-25).
 *
 * Почему учёт и удаление в одной транзакции — не оптимизация, а требование
 * корректности. Бюджет — инвариант «на диске не больше N байт». Проверять
 * инвариант вне транзакции, которая его меняет, значит проверять чужое
 * состояние: два параллельных прохода увидели бы одно и то же превышение и
 * вытеснили бы вдвое больше, чем нужно. Один писатель (AD-25) делает проверку и
 * изменение атомарными.
 *
 * Когда вытеснение не запускается (AC2):
 * - **открыта заметка** (`openNoteId`) — на экране документ, и его исчезновение
 *   выглядит как потеря данных;
 * - **идёт пачка prefetch** — байты ещё поступают, решение по неполной картине
 *   вытеснило бы то, что через секунду понадобится;
 * - **активна чужая транзакция** — драйвер не даст открыть вторую (`BEGIN
 *   IMMEDIATE`), и это правильно: вытеснение не вклинивается в чужую работу, а
 *   ждёт своей очереди. Поэтому вызывающий получает отказ, а не «полувытеснение».
 *
 * Почему при отсутствии кандидатов бюджет может быть превышен (AC6). Защищённые
 * строки (окно, открытая заметка, неотправленные правки, конфликт generation)
 * ценнее лимита: удалить их — значит потерять данные пользователя ради цифры.
 * Поэтому вытеснение останавливается, выставляет флаг `budgetExhausted`, и
 * prefetch больше не начинает запросов до следующего foreground — иначе он
 * продолжал бы растить объём, который всё равно не сможет удержать.
 */

import { CONTENT_BUDGET_BYTES } from '../../../config';
import type { SqlDriver } from '../../storage';
import { getContentDiagnostics, type PrefetchDiagnostics } from '../prefetch/diagnostics';
import { markContentUnavailable } from '../state';
import { YJS_UPDATES_TABLE, contentBytes, snapshotRows, tableExists } from './accounting';
import { listEvictionCandidates } from './candidates';

/** Причина, по которой проход ничего не сделал. */
export type EvictionReason =
  | 'open-note'
  | 'prefetch-active'
  | 'within-budget'
  | 'evicted'
  | 'no-candidates';

/**
 * Результат одного прохода по бюджету (AC2, AC5, AC6, AC8).
 *
 * Плоский объект, а не размеченное объединение: его показывают в диагностике,
 * пишут в замеры и проверяют в тестах, и во всех трёх местах полезно видеть
 * числа сразу, даже когда проход пропущен (тогда они нули — база не читалась).
 */
export interface EvictionOutcome {
  /** Проход пропущен guard'ом: база не читалась, ничего не менялось. */
  readonly skipped: boolean;
  readonly reason: EvictionReason;
  readonly budgetBytes: number;
  readonly bytesBefore: number;
  readonly bytesAfter: number;
  /** Строк снапшота после прохода (AC9). */
  readonly snapshotRows: number;
  /** Сколько заметок вытеснено за проход. */
  readonly evictedNotes: number;
  /** Сколько байт освобождено: `bytesBefore - bytesAfter` по удалённым строкам. */
  readonly evictedBytes: number;
  /** Сколько заметок было защищено на момент выбора (окно + открытая + правки). */
  readonly protectedNotes: number;
  /** Длительность транзакции вытеснения, мс (AC8). */
  readonly durationMs: number;
  /** Кандидатов не осталось, а бюджет всё ещё превышен (AC6). */
  readonly exhausted: boolean;
}

/** Вход прохода по бюджету. */
export interface ContentBudgetOptions {
  /** Предел, байт; по умолчанию `CONTENT_BUDGET_BYTES` (64 MiB, AD-55). */
  readonly budgetBytes?: number;
  /** «Сейчас» для порога 7 дней; по умолчанию `Date.now()`. */
  readonly now?: number;
  /** Переопределение guard'а открытой заметки (тесты, AC2). */
  readonly openNoteId?: string | null;
  /** Переопределение guard'а пачки prefetch (тесты, AC2). */
  readonly prefetchBatchActive?: boolean;
  /** Переопределение защищённых id (тесты, AC2). */
  readonly protectedNoteIds?: readonly string[];
  /** Порог «неиспользованности», мс; по умолчанию 7 дней (AC4). */
  readonly idleAfterMs?: number;
  /**
   * Куда публиковать числа прохода (AC9).
   *
   * По умолчанию — процессные счётчики (`getContentDiagnostics`). Вход нужен
   * тестам и экрану со своими счётчиками: панель должна показывать числа того
   * движка, который их собрал, а не соседнего.
   */
  readonly diagnostics?: PrefetchDiagnostics;
}

/** Состояние guard'ов и последнего результата — то, что видно диагностике. */
export interface ContentBudgetState {
  readonly openNoteId: string | null;
  readonly prefetchBatchActive: boolean;
  readonly protectedNoteIds: readonly string[];
  readonly budgetExhausted: boolean;
  readonly lastOutcome: EvictionOutcome | null;
}

let openNoteId: string | null = null;
let prefetchBatchActive = false;
let protectedNoteIds: readonly string[] = [];
let budgetExhausted = false;
let lastOutcome: EvictionOutcome | null = null;

/**
 * Запоминает открытую заметку (AC2).
 *
 * Ставит дверь контента (`useNoteContent`) на монтирование и снимает на
 * размонтирование. Пока заметка открыта, вытеснение не запускается вовсе: даже
 * если бюджет превышен, удалять документ из-под пользователя нельзя.
 */
export function setOpenNoteId(noteId: string | null): void {
  openNoteId = noteId;
}

/**
 * Запоминает, идёт ли пачка prefetch (AC2).
 *
 * Ставит очередь на первом запросе пачки и снимает, когда очередь опустела.
 * Именно тогда, а не в момент записи снапшота, имеет смысл считать бюджет: во
 * время пачки байты ещё поступают.
 */
export function setPrefetchBatchActive(active: boolean): void {
  prefetchBatchActive = active;
}

/**
 * Запоминает защищённые id окна (AC3).
 *
 * Окну принадлежит то, что пользователь видит и что prefetch уже поставил в
 * очередь. Хранится снимком: окно меняется на каждом кадре прокрутки, а
 * вытеснение читает его один раз в начале транзакции.
 */
export function setProtectedNoteIds(ids: readonly string[]): void {
  protectedNoteIds = [...ids];
}

/** Снимок guard'ов и последнего прохода (диагностика, тесты). */
export function getContentBudgetState(): ContentBudgetState {
  return { openNoteId, prefetchBatchActive, protectedNoteIds, budgetExhausted, lastOutcome };
}

/** Бюджет исчерпан и кандидатов нет: prefetch не начинает новых запросов (AC6). */
export function isContentBudgetExhausted(): boolean {
  return budgetExhausted;
}

/**
 * Снимает флаг исчерпания (AC6).
 *
 * Единственный момент — foreground: после возврата в приложение пользователь
 * снова листает список, окно могло смениться, и запрет «не качать» стал бы
 * вечным. Сбрасывается флаг, а не данные: вытеснять по-прежнему нечего, но
 * попробовать снова можно — следующий проход честно скажет, стало ли легче.
 *
 * `diagnostics` — чтобы панель перестала показывать «prefetch стоит» сразу, а не
 * после следующего прохода: иначе индикатор врал бы о текущем разрешении.
 */
export function resetContentBudgetExhausted(diagnostics?: PrefetchDiagnostics): void {
  budgetExhausted = false;

  if (diagnostics === undefined) {
    return;
  }

  const current = diagnostics.getSnapshot();

  diagnostics.contentBudget({
    bytes: current.contentBytes,
    snapshotRows: current.snapshotRows,
    budgetBytes: current.contentBudgetBytes,
    evictedNotes: null,
    exhausted: false,
  });
}

/** Забывает guard'ы и последний проход: полный wipe (AD-37) и тесты. */
export function resetContentBudgetState(): void {
  openNoteId = null;
  prefetchBatchActive = false;
  protectedNoteIds = [];
  budgetExhausted = false;
  lastOutcome = null;
}

/**
 * Удаляет весь контент заметки: все generation одной инструкцией (AC5).
 *
 * Экспортируется ради проверки самого правила AC5 («все строки всех generation
 * одной транзакцией»): кандидатом заметка с двумя generation не становится
 * (AD-35), поэтому публичный путь это свойство не упражняет, а инструкция обязана
 * быть именно такой — `WHERE note_id = ?`, без фильтра по generation. Если
 * вторая строка появится в той же транзакции, она уйдёт вместе с первой, а не
 * останется сиротой, которую никто не вытеснит.
 */
export async function evictNoteContent(tx: SqlDriver, noteId: string): Promise<void> {
  await tx.run('DELETE FROM yjs_snapshot WHERE note_id = ?', [noteId]);

  // Tail-апдейты удаляются вместе со снапшотом (AD-55). В схеме Epic 2 таблицы
  // нет, поэтому шаг — no-op; появится она — тот же код начнёт её чистить.
  if (await tableExists(tx, YJS_UPDATES_TABLE)) {
    await tx.run(`DELETE FROM ${YJS_UPDATES_TABLE} WHERE note_id = ?`, [noteId]);
  }
}

/** Публикует числа прохода в диагностику — панель `/dev-content` (AC9). */
function publish(outcome: EvictionOutcome, diagnostics?: PrefetchDiagnostics): void {
  lastOutcome = outcome;

  (diagnostics ?? getContentDiagnostics()).contentBudget({
    bytes: outcome.bytesAfter,
    snapshotRows: outcome.snapshotRows,
    budgetBytes: outcome.budgetBytes,
    evictedNotes: outcome.skipped ? null : outcome.evictedNotes,
    exhausted: budgetExhausted,
  });
}

/**
 * Проход по бюджету внутри уже открытой транзакции (AC2, AC5).
 *
 * Единственный вариант, который годится для записи снапшота: учёт обязан быть в
 * той же транзакции, что и запись (AD-25, AD-55). Если guard'ы запрещают
 * вытеснение, проход возвращается, ничего не прочитав, — запись снапшота от
 * этого не страдает.
 */
export async function enforceContentBudgetInTransaction(
  tx: SqlDriver,
  options: ContentBudgetOptions = {},
): Promise<EvictionOutcome> {
  const budgetBytes = options.budgetBytes ?? CONTENT_BUDGET_BYTES;
  const open = options.openNoteId !== undefined ? options.openNoteId : openNoteId;
  const batchActive =
    options.prefetchBatchActive !== undefined ? options.prefetchBatchActive : prefetchBatchActive;
  const protectedIds = options.protectedNoteIds ?? protectedNoteIds;

  if (open !== null) {
    // Заметка открыта: не читаем даже объём — решение уже принято.
    return {
      skipped: true,
      reason: 'open-note',
      budgetBytes,
      bytesBefore: 0,
      bytesAfter: 0,
      snapshotRows: 0,
      evictedNotes: 0,
      evictedBytes: 0,
      protectedNotes: protectedIds.length,
      durationMs: 0,
      exhausted: false,
    };
  }

  if (batchActive) {
    return {
      skipped: true,
      reason: 'prefetch-active',
      budgetBytes,
      bytesBefore: 0,
      bytesAfter: 0,
      snapshotRows: 0,
      evictedNotes: 0,
      evictedBytes: 0,
      protectedNotes: protectedIds.length,
      durationMs: 0,
      exhausted: false,
    };
  }

  // Часы транзакции — реальные: длительность вытеснения (AC8) измеряется
  // миллисекундами процесса, а не доменным временем `last_used_at`.
  const startedAt = Date.now();
  const now = options.now ?? startedAt;
  const bytesBefore = await contentBytes(tx);

  if (bytesBefore <= budgetBytes) {
    const outcome: EvictionOutcome = {
      skipped: false,
      reason: 'within-budget',
      budgetBytes,
      bytesBefore,
      bytesAfter: bytesBefore,
      snapshotRows: await snapshotRows(tx),
      evictedNotes: 0,
      evictedBytes: 0,
      protectedNotes: protectedIds.length,
      durationMs: Date.now() - startedAt,
      exhausted: false,
    };

    publish(outcome, options.diagnostics);

    return outcome;
  }

  const candidates = await listEvictionCandidates(tx, {
    now,
    protectedNoteIds: protectedIds,
    idleAfterMs: options.idleAfterMs,
  });

  if (candidates.length === 0) {
    // Кандидатов нет, а бюджет превышен: защищённые строки не трогаем, prefetch
    // останавливаем до foreground (AC6).
    budgetExhausted = true;

    const outcome: EvictionOutcome = {
      skipped: false,
      reason: 'no-candidates',
      budgetBytes,
      bytesBefore,
      bytesAfter: bytesBefore,
      snapshotRows: await snapshotRows(tx),
      evictedNotes: 0,
      evictedBytes: 0,
      protectedNotes: protectedIds.length,
      durationMs: Date.now() - startedAt,
      exhausted: true,
    };

    publish(outcome, options.diagnostics);

    return outcome;
  }

  let bytesLeft = bytesBefore;
  let evictedNotes = 0;

  for (const candidate of candidates) {
    if (bytesLeft <= budgetBytes) {
      break;
    }

    await evictNoteContent(tx, candidate.noteId);

    // Вытесненная заметка показывает «контент не загружен» до первого `GET`
    // (AC5, AD-55). Отметка снимается первым успешным `GET`, поэтому окно
    // prefetch не теряет эту строку навсегда.
    //
    // Отметка ставится до коммита, а реестр в памяти откатом не откатывается:
    // если транзакция всё же упадёт, строка останется, а отметка `EVICTED` —
    // тоже, и строка покажет «контент не загружен», хотя он есть. Это
    // исправляется первым успешным `GET` (он снимает отметку) и стоит дешевле
    // обратной ошибки: «строки нет, а отметки нет» дала бы `missing`, то есть
    // «ещё не скачано», и спрятала бы причину.
    markContentUnavailable(candidate.noteId, candidate.generation, 'EVICTED');

    bytesLeft -= candidate.stateBytes;
    evictedNotes += 1;
  }

  // Итог перечитывается, а не берётся из вычитания: `length(state)` по строке —
  // то же число, но повторное измерение не даёт арифметике разойтись с базой,
  // если строку успели переписать в этой же транзакции.
  const bytesAfter = await contentBytes(tx);

  if (bytesAfter > budgetBytes) {
    // Цикл закончился, а бюджет всё ещё превышен — значит кандидаты кончились
    // (AC8: инвариант «≤ бюджета **или** кандидатов не осталось»).
    budgetExhausted = true;
  }

  const outcome: EvictionOutcome = {
    skipped: false,
    reason: 'evicted',
    budgetBytes,
    bytesBefore,
    bytesAfter,
    snapshotRows: await snapshotRows(tx),
    evictedNotes,
    evictedBytes: bytesBefore - bytesAfter,
    protectedNotes: protectedIds.length,
    durationMs: Date.now() - startedAt,
    exhausted: bytesAfter > budgetBytes,
  };

  publish(outcome, options.diagnostics);

  return outcome;
}

/**
 * Открывает свою эксклюзивную транзакцию и проводит по ней бюджет (AC2, AC5).
 *
 * Точка вызова — завершение пачки prefetch: во время пачки guard запрещает
 * вытеснение, а после неё байты уже не поступают и решение принимается по
 * итоговому объёму. Если в этот момент открыта чужая транзакция, драйвер не
 * пустит вторую — ошибка уходит вызывающему, и вызывающий обязан её пережить
 * (вытеснение — обслуживание, а не путь пользователя).
 */
export async function enforceContentBudget(
  driver: SqlDriver,
  options: ContentBudgetOptions = {},
): Promise<EvictionOutcome> {
  const guardsAllowWork =
    (options.openNoteId !== undefined ? options.openNoteId : openNoteId) === null &&
    (options.prefetchBatchActive !== undefined
      ? options.prefetchBatchActive
      : prefetchBatchActive) === false;

  if (!guardsAllowWork) {
    // Guard проверяется до транзакции: нечего блокировать писателя ради
    // прохода, который всё равно ничего не сделает (AC2).
    return enforceContentBudgetInTransaction(driver, options);
  }

  return driver.withExclusiveTransaction(async (tx) =>
    enforceContentBudgetInTransaction(tx, options),
  );
}
