/**
 * Бюджет тела заметки: сколько байт снапшота даёт текст 50 и 100 КиБ (ворота редактора).
 *
 * Зачем скрипт. Эпик E3H закрыт, следующим крупным куском стоит редактор, но решение
 * «редактор можно / сначала серверная чистка Y.Doc или клиентский rebase» принимается по числу,
 * а не по ощущению (epics.md, «Epics после E3H» и Приложение B п. 7: около 400 КиБ — стоп).
 * Число обязано быть воспроизводимым одной командой, иначе его нельзя перепроверить: генератор
 * текста детерминированный (фиксированный seed), сети, staging, эмулятора и устройства нет.
 *
 * Откуда берётся документ (E4-S5, AC1). Генератор, сборка документа схемы v1 и шаги сессии 0–4
 * живут в `src/test/fixtures/bodyBudget.ts`: с E4-S5 те же числа проверяет vitest, и две копии
 * генератора разошлись бы молча. Числа § G.1 этот переезд не меняет — скрипт печатает те же
 * `KEY=VALUE`, что и до него, и перезапускается для сверки.
 *
 * Что строит. `Y.Doc` по схеме v1 из `src/entities/note/model/noteBody.ts`: `Y.Text('title')` и
 * `Y.XmlFragment('body')` с блоками `paragraph` и `heading` (`level` 1|2) и marks
 * `bold`/`italic`/`underline`/`strike` как атрибутами `Y.XmlText`. `meta` не строится: это
 * константа в ~20 байт, на выводы она не влияет. Размер считается по байтам UTF-8 текста тела
 * (не по символам), поэтому целевые 50 и 100 КиБ — это ровно 51 200 и 102 400 байт текста,
 * независимо от того, что кириллица занимает два байта на символ.
 *
 * Что делает. Одну и ту же сессию правок для каждого размера:
 *   шаг 0 — базовый документ;
 *   шаг 1 — замена текста у каждого N-го абзаца (правка «на месте»);
 *   шаг 2 — удаление второй половины блоков;
 *   шаг 3 — вставка удалённой половины обратно в конец;
 *   шаг 4 — 100 мелких правок «печати» в разных блоках.
 *
 * Что снимает после каждого шага: `Y.encodeStateAsUpdate(doc).length` (снапшот), размер
 * инкрементального апдейта относительно state vector предыдущего шага, время
 * `encodeStateAsUpdate` (медиана пяти прогонов), размер того же апдейта в кадре через
 * `encodeSyncUpdate` из `src/protocol` (проверка, что кадр далёк от `maxInboundFrameBytes`),
 * отношение к `maxEncodedDocumentBytes` и остаток до него. В конце — вердикт `OK`/`STOP`,
 * коэффициент «байт снапшота на 1 КиБ текста» и оценка текста, при котором документ упрётся
 * в предел.
 *
 * Чего скрипт не делает и не печатает: текста заметки, байтов апдейтов, base64, идентификаторов
 * (AD-39). Только длины, времена и счётчики. Ни сети, ни базы, ни файлов, кроме версии `yjs`.
 *
 * Запуск (Node 22.23.4):
 *
 * ```
 * node --experimental-strip-types scripts/measure-body-budget.mts
 * ```
 *
 * Про `.mts`. Расширение не попадает под `tsconfig.include` (там `**\/*.ts` и `**\/*.tsx`),
 * поэтому `tsc`/`vitest`/CI скрипт не видят и новых настроек он не требует. Node в ESM не
 * разрешает импорты без расширения, а `src/protocol` пишет `export * from './awareness'`,
 * поэтому ниже регистрируется in-thread resolve-hook (Node 22.15+), как в
 * `scripts/realtime-live-update.mts`: это не правка `src/protocol` и не новая зависимость.
 */

import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/** Каталог скрипта и корень проекта: нужны для версии `yjs` и импортов `src`. */
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(SCRIPT_DIR, '..');

/**
 * Разрешение относительных импортов без расширения внутри `src/protocol` и `src/shared`.
 *
 * Хук срабатывает только для спецификаторов `./` и `../` без известного расширения и только
 * если `.ts`-вариант существует: остальное уходит в стандартный резолвер без изменений.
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

/** Минимальный структурный вид кодека: лимиты и сборка `SYNC`-кадра (AD-42, AD-50). */
interface ProtocolModule {
  readonly PROTOCOL_LIMITS: {
    readonly maxInboundFrameBytes: number;
    readonly maxEncodedUpdateBytes: number;
    readonly maxEncodedDocumentBytes: number;
  };
  encodeSyncUpdate(update: Uint8Array): Uint8Array;
}

/** Фикстура сессии (E4-S5): общая с vitest, чтобы числа были одни и те же. */
interface BodyBudgetBlock {
  readonly kind: 'paragraph' | 'heading';
  readonly level: 1 | 2 | null;
}

interface BodyBudgetModule {
  readonly BODY_BUDGET_SEED: number;
  readonly BODY_BUDGET_TARGETS_KIB: readonly number[];
  readonly BODY_BUDGET_TITLE: string;
  readonly BODY_BUDGET_PARAGRAPH_EDIT_EVERY: number;
  readonly BODY_BUDGET_TYPING_EDITS: number;
  buildBodyBudgetBlocks(targetBytes: number, seed: number): BodyBudgetBlock[];
  createBodyBudgetDocument(blocks: readonly BodyBudgetBlock[]): unknown;
  bodyBudgetBlockCount(doc: unknown): number;
  bodyBudgetTextStats(blocks: readonly BodyBudgetBlock[]): {
    readonly textBytes: number;
    readonly textChars: number;
    readonly paragraphs: number;
    readonly headings: number;
    readonly runs: number;
    readonly markedRuns: number;
  };
  applyBodyBudgetParagraphEdits(doc: unknown, every: number): number;
  bodyBudgetVisibleBlocks(doc: unknown): BodyBudgetBlock[];
  bodyBudgetSnapshotBytes(blocks: readonly BodyBudgetBlock[]): number;
  removeBodyBudgetSecondHalf(doc: unknown): {
    readonly removedBlocks: readonly BodyBudgetBlock[];
    readonly removedTextBytes: number;
    readonly kept: number;
    readonly total: number;
  };
  restoreBodyBudgetBlocks(doc: unknown, blocks: readonly BodyBudgetBlock[]): void;
  applyBodyBudgetTyping(doc: unknown, edits: number): number;
}

/** Модуль `yjs` в том объёме, который нужен замеру. */
interface YModule {
  Doc: new () => unknown;
  encodeStateAsUpdate(doc: unknown, stateVector?: Uint8Array): Uint8Array;
  encodeStateVector(doc: unknown): Uint8Array;
}

const protocol = (await import('../src/protocol/index.ts')) as unknown as ProtocolModule;
const budget = (await import('../src/test/fixtures/bodyBudget.ts')) as unknown as BodyBudgetModule;
const Y = (await import('yjs')) as unknown as YModule;

const DOC_LIMIT_BYTES = protocol.PROTOCOL_LIMITS.maxEncodedDocumentBytes;
const FRAME_LIMIT_BYTES = protocol.PROTOCOL_LIMITS.maxInboundFrameBytes;
const UPDATE_LIMIT_BYTES = protocol.PROTOCOL_LIMITS.maxEncodedUpdateBytes;

/** Порог из epics.md, Приложение B п. 7: «около 400 КиБ — стоп». 400 КиБ = 409 600 байт. */
const STOP_THRESHOLD_BYTES = 400 * 1024;

/** Сколько раз повторяется `encodeStateAsUpdate` для времени; в вывод идёт медиана. */
const ENCODE_REPEATS = 5;

/** Байты UTF-8 строки: размер заголовка считается так же, как размер тела. */
function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/** Метрики одного шага: только длины и время. */
interface StepMetrics {
  readonly snapshotBytes: number;
  readonly incrementBytes: number;
  readonly frameBytes: number | null;
  readonly encodeMedianMs: number;
  readonly encodeMinMs: number;
}

/**
 * Снимает метрики шага: снапшот (медиана времени по `ENCODE_REPEATS` прогонам), инкремент
 * относительно state vector предыдущего шага и размер того же апдейта в кадре `SYNC`.
 *
 * Кадр собирается тем же кодеком, что у приложения (`encodeSyncUpdate`), а не «примерно таким
 * же»: иначе проверка «кадр далёк от `maxInboundFrameBytes`» ничего не стоила бы.
 */
function measureStep(doc: unknown, previousStateVector: Uint8Array): StepMetrics {
  const increment = Y.encodeStateAsUpdate(doc, previousStateVector);
  const samples: number[] = [];
  let snapshotBytes = 0;

  for (let index = 0; index < ENCODE_REPEATS; index += 1) {
    const startedAt = performance.now();
    const snapshot = Y.encodeStateAsUpdate(doc);
    samples.push(performance.now() - startedAt);
    snapshotBytes = snapshot.length;
  }

  const sorted = [...samples].sort((left, right) => left - right);
  const frameBytes =
    increment.length <= UPDATE_LIMIT_BYTES ? protocol.encodeSyncUpdate(increment).length : null;

  return {
    snapshotBytes,
    incrementBytes: increment.length,
    frameBytes,
    encodeMedianMs: sorted[Math.floor(sorted.length / 2)] ?? 0,
    encodeMinMs: sorted[0] ?? 0,
  };
}

/** Копит строки вывода `KEY=VALUE`: одна строка — одна пара, как у соседних скриптов. */
const output: string[] = [];

function emit(key: string, value: string | number): void {
  output.push(`${key}=${value}`);
}

/** Число с фиксированной точностью — без «плавающей» записи в отчёте. */
function fixed(value: number, digits: number): string {
  return value.toFixed(digits);
}

/** Процент от предела документа. */
function percentOfDocLimit(bytes: number): number {
  return (bytes / DOC_LIMIT_BYTES) * 100;
}

/** Процент от потолка кадра. */
function percentOfFrameLimit(bytes: number): number {
  return (bytes / FRAME_LIMIT_BYTES) * 100;
}

/** Остаток до предела документа: отрицательное число означает, что предел уже превышен. */
function docHeadroom(bytes: number): number {
  return DOC_LIMIT_BYTES - bytes;
}

/** Печатает метрики шага с суффиксом номера. */
function emitStep(step: number, metrics: StepMetrics): void {
  emit(`SNAPSHOT_STEP${step}_BYTES`, metrics.snapshotBytes);
  emit(`INCREMENT_STEP${step}_BYTES`, metrics.incrementBytes);
  emit(`FRAME_STEP${step}_BYTES`, metrics.frameBytes === null ? 'NA' : metrics.frameBytes);
  emit(
    `FRAME_PCT_STEP${step}`,
    metrics.frameBytes === null ? 'NA' : fixed(percentOfFrameLimit(metrics.frameBytes), 4),
  );
  emit(`ENCODE_STEP${step}_MEDIAN_MS`, fixed(metrics.encodeMedianMs, 3));
  emit(`ENCODE_STEP${step}_MIN_MS`, fixed(metrics.encodeMinMs, 3));
  emit(`DOC_PCT_STEP${step}`, fixed(percentOfDocLimit(metrics.snapshotBytes), 2));
  emit(`HEADROOM_STEP${step}_BYTES`, docHeadroom(metrics.snapshotBytes));
}

/** Итог серии: нужен внешнему коду только для общего вердикта. */
interface SeriesResult {
  readonly targetKib: number;
  readonly finalSnapshotBytes: number;
  readonly verdict: 'OK' | 'STOP';
}

/**
 * Один размер текста: строит документ и прогоняет всю сессию правок.
 *
 * Порядок важен: метрики шага снимаются относительно state vector, снятого **после** предыдущего
 * шага. Для шага 0 предыдущего состояния нет, поэтому берётся state vector пустого документа —
 * это честный «инкремент от нуля», и он равен полному снапшоту.
 */
function runSeries(targetKib: number): SeriesResult {
  const targetBytes = targetKib * 1024;
  const blocks = budget.buildBodyBudgetBlocks(targetBytes, budget.BODY_BUDGET_SEED + targetKib);
  const doc = budget.createBodyBudgetDocument(blocks);
  const stats = budget.bodyBudgetTextStats(blocks);

  emit('TARGET_KIB', targetKib);
  emit('SOURCE_TEXT_BYTES', stats.textBytes);
  emit('SOURCE_TEXT_CHARS', stats.textChars);
  emit('TITLE_BYTES', utf8Bytes(budget.BODY_BUDGET_TITLE));
  emit('BLOCKS', budget.bodyBudgetBlockCount(doc));
  emit('PARAGRAPHS', stats.paragraphs);
  emit('HEADINGS', stats.headings);
  emit('TEXT_RUNS', stats.runs);
  emit('MARKED_RUNS', stats.markedRuns);
  emit('PARAGRAPH_EDIT_EVERY', budget.BODY_BUDGET_PARAGRAPH_EDIT_EVERY);
  emit('TYPING_EDITS_PLANNED', budget.BODY_BUDGET_TYPING_EDITS);

  // Шаг 0: базовый документ. Инкремент — от пустого state vector.
  const step0 = measureStep(doc, Y.encodeStateVector(new Y.Doc()));
  emitStep(0, step0);
  let stateVector = Y.encodeStateVector(doc);

  // Шаг 1: замена текста у каждого N-го абзаца — правка «на месте», структура блока не меняется.
  const editedParagraphs = budget.applyBodyBudgetParagraphEdits(
    doc,
    budget.BODY_BUDGET_PARAGRAPH_EDIT_EVERY,
  );

  emit('STEP1_EDITED_PARAGRAPHS', editedParagraphs);
  const step1 = measureStep(doc, stateVector);
  emitStep(1, step1);
  stateVector = Y.encodeStateVector(doc);

  // Контроль: сколько стоил бы тот же видимый текст в свежем документе (цена правок «на месте»).
  const compactedStep1 = budget.bodyBudgetSnapshotBytes(budget.bodyBudgetVisibleBlocks(doc));
  emit('COMPACTED_STEP1_BYTES', compactedStep1);
  emit('TOMBSTONE_OVERHEAD_STEP1_BYTES', step1.snapshotBytes - compactedStep1);

  // Шаг 2: удаление второй половины блоков. Снимок блоков нужен шагу 3.
  const removal = budget.removeBodyBudgetSecondHalf(doc);
  const step2 = measureStep(doc, stateVector);
  emit('STEP2_REMOVED_BLOCKS', removal.removedBlocks.length);
  emit('STEP2_REMOVED_TEXT_BYTES', removal.removedTextBytes);
  emitStep(2, step2);
  emit('DELETE_KEPT_SHARE_PCT', fixed((removal.kept / removal.total) * 100, 2));
  emit('SNAPSHOT_AFTER_DELETE_DELTA_BYTES', step2.snapshotBytes - step1.snapshotBytes);
  emit(
    'SNAPSHOT_AFTER_DELETE_DELTA_PCT',
    step1.snapshotBytes === 0
      ? 'NA'
      : fixed(((step2.snapshotBytes - step1.snapshotBytes) / step1.snapshotBytes) * 100, 2),
  );
  stateVector = Y.encodeStateVector(doc);

  // Контроль удаления: свежий документ с той же оставшейся половиной. Разница со снапшотом —
  // это байты, которые удаление не вернуло, то есть ровно то, что снимает компакция/rebase.
  const compactedStep2 = budget.bodyBudgetSnapshotBytes(budget.bodyBudgetVisibleBlocks(doc));
  emit('COMPACTED_STEP2_BYTES', compactedStep2);
  emit('TOMBSTONE_OVERHEAD_STEP2_BYTES', step2.snapshotBytes - compactedStep2);

  // Шаг 3: вставка удалённой половины обратно в конец — новыми структурами из снимка.
  budget.restoreBodyBudgetBlocks(doc, removal.removedBlocks);

  const step3 = measureStep(doc, stateVector);
  emit('STEP3_RESTORED_BLOCKS', removal.removedBlocks.length);
  emitStep(3, step3);
  stateVector = Y.encodeStateVector(doc);

  // Шаг 4: 100 мелких правок «печати» в разных блоках — по одной транзакции на правку.
  const appliedEdits = budget.applyBodyBudgetTyping(doc, budget.BODY_BUDGET_TYPING_EDITS);

  const step4 = measureStep(doc, stateVector);
  emit('STEP4_EDITS', appliedEdits);
  emitStep(4, step4);

  // Сводка серии: вердикт по правилу epics.md и коэффициент бюджета.
  const finalSnapshot = step4.snapshotBytes;

  // Контроль после сессии: сколько весило бы то же видимое тело без надгробий и дублей структур.
  const compactedStep4 = budget.bodyBudgetSnapshotBytes(budget.bodyBudgetVisibleBlocks(doc));
  emit('COMPACTED_STEP4_BYTES', compactedStep4);
  emit('TOMBSTONE_OVERHEAD_STEP4_BYTES', finalSnapshot - compactedStep4);

  const maxSnapshot = Math.max(
    step0.snapshotBytes,
    step1.snapshotBytes,
    step2.snapshotBytes,
    step3.snapshotBytes,
    step4.snapshotBytes,
  );
  const textKib = stats.textBytes / 1024;
  const coefficientBase = step0.snapshotBytes / textKib;
  const coefficientFinal = finalSnapshot / textKib;

  emit('FINAL_SNAPSHOT_BYTES', finalSnapshot);
  emit('MAX_SNAPSHOT_BYTES', maxSnapshot);
  emit('COEFF_BYTES_PER_KIB_BASE', fixed(coefficientBase, 1));
  emit('COEFF_BYTES_PER_KIB_FINAL', fixed(coefficientFinal, 1));
  emit('MAX_TEXT_KIB_BASE', fixed(DOC_LIMIT_BYTES / coefficientBase, 1));
  emit('MAX_TEXT_KIB_FINAL', fixed(DOC_LIMIT_BYTES / coefficientFinal, 1));
  emit('FINAL_PCT_OF_LIMIT', fixed(percentOfDocLimit(finalSnapshot), 2));
  emit('FINAL_HEADROOM_BYTES', docHeadroom(finalSnapshot));
  emit('STOP_THRESHOLD_HIT', finalSnapshot >= STOP_THRESHOLD_BYTES ? 1 : 0);

  const verdict: 'OK' | 'STOP' = finalSnapshot >= STOP_THRESHOLD_BYTES ? 'STOP' : 'OK';
  emit('SERIES_VERDICT', verdict);

  return { targetKib, finalSnapshotBytes: finalSnapshot, verdict };
}

/** Версия пакета `yjs` из `node_modules`: воспроизводимость замера начинается с окружения. */
function readPackageVersion(path: string): string {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown };

    return typeof parsed.version === 'string' ? parsed.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

function main(): void {
  emit('NODE_VERSION', process.version);
  emit('YJS_VERSION', readPackageVersion(join(PROJECT_ROOT, 'node_modules', 'yjs', 'package.json')));
  emit('DOC_LIMIT_BYTES', DOC_LIMIT_BYTES);
  emit('FRAME_LIMIT_BYTES', FRAME_LIMIT_BYTES);
  emit('UPDATE_LIMIT_BYTES', UPDATE_LIMIT_BYTES);
  emit('STOP_THRESHOLD_BYTES', STOP_THRESHOLD_BYTES);
  emit('STOP_THRESHOLD_PCT_OF_LIMIT', fixed(percentOfDocLimit(STOP_THRESHOLD_BYTES), 2));
  emit('ENCODE_ROUNDS', ENCODE_REPEATS);

  const results = budget.BODY_BUDGET_TARGETS_KIB.map((targetKib) => runSeries(targetKib));
  const stopped = results.filter((result) => result.verdict === 'STOP');

  emit('GATE_VERDICT', stopped.length > 0 ? 'STOP' : 'OK');
  emit(
    'RECOMMENDATION',
    stopped.length > 0 ? 'SERVER_COMPACTION_OR_CLIENT_REBASE' : 'EDITOR_GATE_OPEN',
  );

  process.stdout.write(`${output.join('\n')}\n`);
}

main();
