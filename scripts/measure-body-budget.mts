/**
 * Бюджет тела заметки: сколько байт снапшота даёт текст 50 и 100 КиБ (ворота редактора).
 *
 * Зачем скрипт. Эпик E3H закрыт, следующим крупным куском стоит редактор, но решение
 * «редактор можно / сначала серверная чистка Y.Doc или клиентский rebase» принимается по числу,
 * а не по ощущению (epics.md, «Epics после E3H» и Приложение B п. 7: около 400 КиБ — стоп).
 * Число обязано быть воспроизводимым одной командой, иначе его нельзя перепроверить: генератор
 * текста детерминированный (фиксированный seed), сети, staging, эмулятора и устройства нет.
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

/** Имена корней схемы v1 — из того же модуля, что у контентного слоя (AD-43). */
interface SchemaModule {
  readonly TEXT_ROOT: string;
  readonly TITLE_ROOT: string;
}

/** Одна операция дельты `Y.XmlText`; embed'ы в схеме v1 не участвуют. */
interface DeltaOp {
  readonly insert?: unknown;
  readonly attributes?: Record<string, unknown>;
}

/** Текстовый прогон блока: ровно то, что читает `noteBody.ts`. */
interface YTextLike {
  readonly length: number;
  toString(): string;
  insert(index: number, text: string, attributes?: Record<string, unknown>): void;
  delete(index: number, length: number): void;
  toDelta(): readonly DeltaOp[];
}

/** Элемент блока (`paragraph` или `heading`). */
interface YElementLike {
  readonly nodeName: string;
  readonly length: number;
  getAttribute(name: string): unknown;
  setAttribute(name: string, value: unknown): void;
  insert(index: number, items: readonly unknown[]): void;
  toArray(): readonly unknown[];
}

/** Корень `body`: список блоков. */
interface YFragmentLike {
  readonly length: number;
  insert(index: number, items: readonly unknown[]): void;
  delete(index: number, length: number): void;
  toArray(): readonly unknown[];
}

/** Документ заметки глазами скрипта: только публичное API Yjs. */
interface YDocLike {
  getText(name: string): YTextLike;
  getXmlFragment(name: string): YFragmentLike;
  transact(fn: () => void): void;
}

/** Модуль `yjs` в том объёме, который нужен замеру. */
interface YModule {
  Doc: new () => YDocLike;
  XmlElement: new (nodeName: string) => YElementLike;
  XmlText: new () => YTextLike;
  encodeStateAsUpdate(doc: unknown, stateVector?: Uint8Array): Uint8Array;
  encodeStateVector(doc: unknown): Uint8Array;
}

const protocol = (await import('../src/protocol/index.ts')) as unknown as ProtocolModule;
const schema = (await import('../src/shared/lib/content/document/schema.ts')) as unknown as SchemaModule;
const Y = (await import('yjs')) as unknown as YModule;

const DOC_LIMIT_BYTES = protocol.PROTOCOL_LIMITS.maxEncodedDocumentBytes;
const FRAME_LIMIT_BYTES = protocol.PROTOCOL_LIMITS.maxInboundFrameBytes;
const UPDATE_LIMIT_BYTES = protocol.PROTOCOL_LIMITS.maxEncodedUpdateBytes;

/** Порог из epics.md, Приложение B п. 7: «около 400 КиБ — стоп». 400 КиБ = 409 600 байт. */
const STOP_THRESHOLD_BYTES = 400 * 1024;

/** Целевые размеры тела в КиБ исходного текста (умножаются на 1024 при генерации). */
const TARGETS_KIB = [50, 100] as const;

/** Фиксированный seed: два прогона обязаны дать побайтово те же документы. */
const USEED = 20261113;

/** Сколько раз повторяется `encodeStateAsUpdate` для времени; в вывод идёт медиана. */
const ENCODE_REPEATS = 5;

/** Каждый N-й абзац правится «на месте» на шаге 1. */
const PARAGRAPH_EDIT_EVERY = 5;

/** Сколько мелких правок «печати» делает шаг 4. */
const TYPING_EDITS = 100;

/** Заголовок документа: он живёт в `Y.Text('title')` (AD-26) и в бюджет тела не входит. */
const TITLE_TEXT = 'Бюджет тела 50/100 КиБ';

/** Marks схемы v1 в порядке `noteBody.ts`; другие атрибуты скрипт не выдумывает. */
const MARKS = ['bold', 'italic', 'underline', 'strike'] as const;

type Mark = (typeof MARKS)[number];

/** Прогон текста с одинаковым набором marks (как `NoteTextSpan`). */
interface Run {
  text: string;
  marks: readonly Mark[];
}

/** Блок до вставки в документ: вид, уровень заголовка и прогоны текста. */
interface BlockSpec {
  readonly kind: 'paragraph' | 'heading';
  readonly level: 1 | 2 | null;
  readonly runs: readonly Run[];
}

/** Словоформа для синтетического текста: русский язык, кириллица — два байта в UTF-8. */
const WORDS = [
  'заметка',
  'список',
  'сессия',
  'снимок',
  'обновление',
  'рамка',
  'протокол',
  'предел',
  'компакция',
  'синхронизация',
  'клиент',
  'сервер',
  'хранилище',
  'документ',
  'абзац',
  'заголовок',
  'пометка',
  'строка',
  'экран',
  'состояние',
  'сеть',
  'таймер',
  'повтор',
  'вопрос',
  'решение',
  'измерение',
  'бюджет',
  'редактор',
  'чистка',
  'перенос',
  'граница',
  'проверка',
  'отказ',
  'причина',
  'поведение',
  'ошибка',
  'запрос',
  'ответ',
  'сокет',
  'кадр',
  'сегодня',
  'вчера',
  'позже',
  'сначала',
  'внимание',
  'пример',
  'вывод',
  'правило',
  'смысл',
  'порядок',
] as const;

/** Байты UTF-8 строки: размер текста считается в байтах, а не в символах. */
function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/** Сумма байтов UTF-8 всех прогонов блока. */
function runsBytes(runs: readonly Run[]): number {
  let bytes = 0;
  for (const run of runs) bytes += utf8Bytes(run.text);

  return bytes;
}

/**
 * Детерминированный генератор псевдослучайных чисел (mulberry32).
 *
 * `Math.random` запрещён: без фиксированного seed два прогона дали бы разные размеры, и замер
 * перестал бы быть воспроизводимым.
 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);

    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Одно предложение: 5–13 слов, первая буква заглавная, в конце точка. */
function makeSentence(next: () => number): string {
  const count = 5 + Math.floor(next() * 9);
  const words: string[] = [];

  for (let index = 0; index < count; index += 1) {
    words.push(WORDS[Math.floor(next() * WORDS.length)]);
  }

  const text = words.join(' ');

  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** Набор marks для прогона: у большинства текста их нет, у части — один или два. */
function pickMarks(next: () => number): readonly Mark[] {
  const roll = next();

  if (roll < 0.55) return [];

  const count = roll < 0.8 ? 1 : 2;
  const start = Math.floor(next() * MARKS.length);
  const marks: Mark[] = [];

  for (let index = 0; index < count; index += 1) {
    marks.push(MARKS[(start + index) % MARKS.length]);
  }

  return marks;
}

/** Абзац: 2–5 предложений, разбитых на 1–2 прогона, часть прогонов с marks. */
function makeParagraph(next: () => number): BlockSpec {
  const sentences = 2 + Math.floor(next() * 4);
  const runs: Run[] = [];
  let taken = 0;

  while (taken < sentences) {
    const take = Math.min(1 + Math.floor(next() * 2), sentences - taken);
    const parts: string[] = [];

    for (let index = 0; index < take; index += 1) parts.push(makeSentence(next));

    runs.push({ text: parts.join(' '), marks: pickMarks(next) });
    taken += take;
  }

  return { kind: 'paragraph', level: null, runs };
}

/** Заголовок раздела: 2–4 слова, без marks (marks на заголовке схема не запрещает, но не нужна). */
function makeHeading(next: () => number, level: 1 | 2): BlockSpec {
  const count = 2 + Math.floor(next() * 3);
  const words: string[] = [];

  for (let index = 0; index < count; index += 1) {
    words.push(WORDS[Math.floor(next() * WORDS.length)]);
  }

  return { kind: 'heading', level, runs: [{ text: words.join(' '), marks: [] }] };
}

/**
 * Подрезает прогоны блока до `excessBytes`, снимая байты с конца по границе символа.
 *
 * Нужно, чтобы текст попал в целевой размер ровно: последний абзац не «перелетает» 50/100 КиБ
 * на несколько байт и коэффициент не считался от другого объёма.
 */
function trimRuns(runs: readonly Run[], excessBytes: number): Run[] {
  const result: Run[] = runs.map((run) => ({ text: run.text, marks: run.marks }));
  let excess = excessBytes;

  while (excess > 0 && result.length > 0) {
    const last = result[result.length - 1];
    const bytes = utf8Bytes(last.text);

    if (bytes <= excess) {
      excess -= bytes;
      result.pop();
      continue;
    }

    let text = last.text;
    let removed = 0;

    while (removed < excess && text.length > 0) {
      const character = text.slice(-1);
      removed += utf8Bytes(character);
      text = text.slice(0, -1);
    }

    last.text = text;
    excess -= removed;
  }

  return result.filter((run) => run.text !== '');
}

/**
 * Строит блоки тела до ровно `targetBytes` байт UTF-8 текста.
 *
 * Смесь реалистичная: заголовок H1 в начале, дальше абзацы, каждый восьмой блок — заголовок
 * раздела (H2, каждый третий заголовок — H1). Размер добирается целыми блоками, последний
 * блок подрезается по границе символа; если после подрезки не хватает одного байта, он
 * добирается точкой — текст синтетический и никуда не печатается.
 */
function buildBlocks(targetBytes: number, seed: number): BlockSpec[] {
  const next = mulberry32(seed);
  const blocks: BlockSpec[] = [];
  let total = 0;
  let headings = 0;

  while (total < targetBytes) {
    const position = blocks.length;
    let block: BlockSpec;

    if (position % 8 === 0) {
      block = makeHeading(next, headings % 3 === 0 ? 1 : 2);
      headings += 1;
    } else {
      block = makeParagraph(next);
    }

    const bytes = runsBytes(block.runs);

    if (total + bytes <= targetBytes) {
      blocks.push(block);
      total += bytes;
      continue;
    }

    const runs = trimRuns(block.runs, bytes - (targetBytes - total));
    const deficit = targetBytes - (total + runsBytes(runs));

    if (deficit === 1 && runs.length > 0) {
      const last = runs[runs.length - 1];
      last.text = `${last.text}.`;
    }

    if (runs.length > 0) blocks.push({ kind: block.kind, level: block.level, runs });
    total = targetBytes;
  }

  return blocks;
}

/** Атрибуты marks для `Y.XmlText.insert`: схема v1 хранит их как `true` (AC4). */
function marksAttributes(marks: readonly Mark[]): Record<string, unknown> | undefined {
  if (marks.length === 0) return undefined;

  const attributes: Record<string, unknown> = {};

  for (const mark of marks) attributes[mark] = true;

  return attributes;
}

/** Прогон текста → `Y.XmlText` с marks (nil — без атрибутов). */
function toTextNode(run: Run): YTextLike {
  const text = new Y.XmlText();
  text.insert(0, run.text, marksAttributes(run.marks));

  return text;
}

/** Блок → `Y.XmlElement` схемы v1. */
function toElement(block: BlockSpec): YElementLike {
  const element = new Y.XmlElement(block.kind);

  if (block.level !== null) element.setAttribute('level', block.level);

  element.insert(
    0,
    block.runs.map((run) => toTextNode(run)),
  );

  return element;
}

/** Читает marks из атрибутов дельты; неизвестные атрибуты не появляются по построению. */
function readMarks(attributes: Record<string, unknown> | undefined): readonly Mark[] {
  const marks: Mark[] = [];

  for (const mark of MARKS) {
    if (attributes?.[mark] === true) marks.push(mark);
  }

  return marks;
}

/** Читает прогоны `Y.XmlText` обратно в модель (для восстановления удалённой половины). */
function readRuns(text: YTextLike): Run[] {
  const runs: Run[] = [];

  for (const op of text.toDelta()) {
    if (typeof op.insert !== 'string' || op.insert === '') continue;

    runs.push({ text: op.insert, marks: readMarks(op.attributes) });
  }

  return runs;
}

/** Снимок блока из документа: шаг 3 пересобирает его заново, а не переиспользует структуры. */
function readBlock(element: YElementLike): BlockSpec {
  const runs: Run[] = [];

  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) runs.push(...readRuns(child));
  }

  if (element.nodeName !== 'heading') return { kind: 'paragraph', level: null, runs };

  const level = Number(element.getAttribute('level')) === 1 ? 1 : 2;

  return { kind: 'heading', level, runs };
}

/**
 * Снимок всех видимых блоков документа.
 *
 * Нужен контролю компакции: он строит **свежий** документ из того же видимого содержимого и
 * показывает, сколько стоило бы тело без надгробий. Разница со снапшотом живого документа — это
 * и есть цена удалений и правок «на месте», которую снимает только серверная чистка или rebase.
 */
function visibleBlocks(body: YFragmentLike): BlockSpec[] {
  const blocks: BlockSpec[] = [];

  for (const child of body.toArray()) {
    if (child instanceof Y.XmlElement) blocks.push(readBlock(child));
  }

  return blocks;
}

/** Размер снапшота свежего документа с тем же видимым содержимым (контроль компакции). */
function compactedSnapshotBytes(blocks: readonly BlockSpec[]): number {
  return Y.encodeStateAsUpdate(createDocument(blocks)).length;
}

/** Первый `Y.XmlText` блока: правка «на месте» меняет текст прогона, а не структуру блока. */
function firstTextNode(element: YElementLike): YTextLike | null {
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) return child;
  }

  return null;
}

/** Текущие атрибуты первого прогона — чтобы замена текста не потеряла marks. */
function firstAttributes(text: YTextLike): Record<string, unknown> | undefined {
  const first = text.toDelta()[0];

  return first?.attributes;
}

/** Текст замены для шага 1: та же длина в символах, детерминированный словарь. */
function replacementText(index: number, length: number): string {
  const words: string[] = [];
  let size = 0;
  let cursor = (index * 5) % WORDS.length;

  while (size < length) {
    const word = WORDS[cursor % WORDS.length];
    words.push(word);
    size += word.length + 1;
    cursor += 1;
  }

  const joined = words.join(' ');
  const cut = joined.length > length ? joined.slice(0, Math.max(1, length - 1)) : joined;

  return `${cut}.`;
}

/** Свежий документ схемы v1: заголовок и тело, всё одной транзакцией (как первичная загрузка). */
function createDocument(blocks: readonly BlockSpec[]): YDocLike {
  const doc = new Y.Doc();
  const title = doc.getText(schema.TITLE_ROOT);
  const body = doc.getXmlFragment(schema.TEXT_ROOT);

  doc.transact(() => {
    title.insert(0, TITLE_TEXT);
    body.insert(
      0,
      blocks.map((block) => toElement(block)),
    );
  });

  return doc;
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
function measureStep(doc: YDocLike, previousStateVector: Uint8Array): StepMetrics {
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
    encodeMedianMs: sorted[Math.floor(sorted.length / 2)],
    encodeMinMs: sorted[0],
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
  const blocks = buildBlocks(targetBytes, USEED + targetKib);
  const doc = createDocument(blocks);
  const body = doc.getXmlFragment(schema.TEXT_ROOT);

  const paragraphCount = blocks.filter((block) => block.kind === 'paragraph').length;
  const headingCount = blocks.length - paragraphCount;
  const runs = blocks.flatMap((block) => block.runs);
  const markedRuns = runs.filter((run) => run.marks.length > 0).length;

  let textBytes = 0;
  let textChars = 0;

  for (const run of runs) {
    textBytes += utf8Bytes(run.text);
    textChars += run.text.length;
  }

  emit('TARGET_KIB', targetKib);
  emit('SOURCE_TEXT_BYTES', textBytes);
  emit('SOURCE_TEXT_CHARS', textChars);
  emit('TITLE_BYTES', utf8Bytes(TITLE_TEXT));
  emit('BLOCKS', body.length);
  emit('PARAGRAPHS', paragraphCount);
  emit('HEADINGS', headingCount);
  emit('TEXT_RUNS', runs.length);
  emit('MARKED_RUNS', markedRuns);
  emit('PARAGRAPH_EDIT_EVERY', PARAGRAPH_EDIT_EVERY);
  emit('TYPING_EDITS_PLANNED', TYPING_EDITS);

  // Шаг 0: базовый документ. Инкремент — от пустого state vector.
  const step0 = measureStep(doc, Y.encodeStateVector(new Y.Doc()));
  emitStep(0, step0);
  let stateVector = Y.encodeStateVector(doc);

  // Шаг 1: замена текста у каждого N-го абзаца — правка «на месте», структура блока не меняется.
  let paragraphIndex = 0;
  let editedParagraphs = 0;

  for (const child of body.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName !== 'paragraph') continue;

    paragraphIndex += 1;

    if (paragraphIndex % PARAGRAPH_EDIT_EVERY !== 0) continue;

    const target = firstTextNode(child);

    if (target === null || target.length === 0) continue;

    const previousLength = target.length;
    const attributes = firstAttributes(target);
    const replacement = replacementText(editedParagraphs, previousLength);

    doc.transact(() => {
      target.delete(0, target.length);
      target.insert(0, replacement, attributes);
    });

    editedParagraphs += 1;
  }

  emit('STEP1_EDITED_PARAGRAPHS', editedParagraphs);
  const step1 = measureStep(doc, stateVector);
  emitStep(1, step1);
  stateVector = Y.encodeStateVector(doc);

  // Контроль: сколько стоил бы тот же видимый текст в свежем документе (цена правок «на месте»).
  const compactedStep1 = compactedSnapshotBytes(visibleBlocks(body));
  emit('COMPACTED_STEP1_BYTES', compactedStep1);
  emit('TOMBSTONE_OVERHEAD_STEP1_BYTES', step1.snapshotBytes - compactedStep1);

  // Шаг 2: удаление второй половины блоков. Снимок блоков нужен шагу 3.
  const beforeDelete = body.toArray();
  const half = Math.floor(beforeDelete.length / 2);
  const keep = beforeDelete.length - half;
  const removedBlocks: BlockSpec[] = [];

  for (const child of beforeDelete.slice(keep)) {
    if (child instanceof Y.XmlElement) removedBlocks.push(readBlock(child));
  }

  let removedTextBytes = 0;

  for (const block of removedBlocks) removedTextBytes += runsBytes(block.runs);

  doc.transact(() => {
    body.delete(keep, half);
  });

  const step2 = measureStep(doc, stateVector);
  emit('STEP2_REMOVED_BLOCKS', removedBlocks.length);
  emit('STEP2_REMOVED_TEXT_BYTES', removedTextBytes);
  emitStep(2, step2);
  emit('DELETE_KEPT_SHARE_PCT', fixed((keep / beforeDelete.length) * 100, 2));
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
  const compactedStep2 = compactedSnapshotBytes(visibleBlocks(body));
  emit('COMPACTED_STEP2_BYTES', compactedStep2);
  emit('TOMBSTONE_OVERHEAD_STEP2_BYTES', step2.snapshotBytes - compactedStep2);

  // Шаг 3: вставка удалённой половины обратно в конец — новыми структурами из снимка.
  doc.transact(() => {
    body.insert(
      body.length,
      removedBlocks.map((block) => toElement(block)),
    );
  });

  const step3 = measureStep(doc, stateVector);
  emit('STEP3_RESTORED_BLOCKS', removedBlocks.length);
  emitStep(3, step3);
  stateVector = Y.encodeStateVector(doc);

  // Шаг 4: 100 мелких правок «печати» в разных блоках — по одной транзакции на правку.
  let appliedEdits = 0;

  for (let index = 0; index < TYPING_EDITS; index += 1) {
    const elements = body.toArray();

    if (elements.length === 0) break;

    const element = elements[(index * 37 + 11) % elements.length];

    if (!(element instanceof Y.XmlElement)) continue;

    const target = firstTextNode(element);

    if (target === null || target.length === 0) continue;

    const position = (index * 13) % target.length;
    const chunk = index % 5 === 0 ? 'абв' : 'аб';

    doc.transact(() => {
      target.insert(position, chunk);

      if (target.length > 1) target.delete(Math.min(position, target.length - 1), 1);
    });

    appliedEdits += 1;
  }

  const step4 = measureStep(doc, stateVector);
  emit('STEP4_EDITS', appliedEdits);
  emitStep(4, step4);

  // Сводка серии: вердикт по правилу epics.md и коэффициент бюджета.
  const finalSnapshot = step4.snapshotBytes;

  // Контроль после сессии: сколько весило бы то же видимое тело без надгробий и дублей структур.
  const compactedStep4 = compactedSnapshotBytes(visibleBlocks(body));
  emit('COMPACTED_STEP4_BYTES', compactedStep4);
  emit('TOMBSTONE_OVERHEAD_STEP4_BYTES', finalSnapshot - compactedStep4);

  const maxSnapshot = Math.max(
    step0.snapshotBytes,
    step1.snapshotBytes,
    step2.snapshotBytes,
    step3.snapshotBytes,
    step4.snapshotBytes,
  );
  const textKib = textBytes / 1024;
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

  const results = TARGETS_KIB.map((targetKib) => runSeries(targetKib));
  const stopped = results.filter((result) => result.verdict === 'STOP');

  emit('GATE_VERDICT', stopped.length > 0 ? 'STOP' : 'OK');
  emit(
    'RECOMMENDATION',
    stopped.length > 0 ? 'SERVER_COMPACTION_OR_CLIENT_REBASE' : 'EDITOR_GATE_OPEN',
  );

  process.stdout.write(`${output.join('\n')}\n`);
}

main();
