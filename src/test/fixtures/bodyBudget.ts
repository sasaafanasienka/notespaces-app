/**
 * Детерминированная фикстура замера бюджета тела (E4-S5, AC1; § G.1).
 *
 * Откуда она. Генератор текста и сценарий сессии появились в
 * `scripts/measure-body-budget.mts` — это ворота перед редактором, и их числа
 * записаны в `measurements.md` § G.1. С E4-S5 те же числа обязаны быть не только
 * воспроизводимыми командой, но и проверяемыми тестом: «100 КиБ текста дают
 * 143 405 Б снапшота» — это утверждение, а не цитата из отчёта. Поэтому
 * генератор, сборка документа схемы v1 и шаги сессии 0–4 вынесены сюда дословно;
 * скрипт и тест зовут один и тот же код, и разойтись они не могут.
 *
 * Что строит. `Y.Doc` по схеме v1 из `src/entities/note/model/noteBody.ts`:
 * `Y.Text('title')` и `Y.XmlFragment('body')` с блоками `paragraph` и `heading`
 * (`level` 1|2) и marks `bold`/`italic`/`underline`/`strike` как атрибутами
 * `Y.XmlText`. `meta` не строится: это константа в ~20 байт, на выводы она не
 * влияет. Размер текста — байты UTF-8 тела (кириллица — два байта на символ),
 * поэтому 100 КиБ — это ровно 102 400 Б текста.
 *
 * Чего модуль не делает: не печатает и не логирует ни текста, ни байтов
 * апдейтов, ни base64 (AD-39) — наружу уходят только длины, счётчики и снимки
 * блоков для контрольных измерений. Сети, базы и устройства здесь нет.
 */

import * as Y from 'yjs';

import { TEXT_ROOT, TITLE_ROOT } from '../../shared/lib/content/document/schema';

/** Фиксированный seed: два прогона обязаны дать побайтово те же документы. */
export const BODY_BUDGET_SEED = 20261113;

/** Целевые размеры тела в КиБ исходного текста (умножаются на 1024 при генерации). */
export const BODY_BUDGET_TARGETS_KIB = [50, 100] as const;

/** Заголовок документа: он живёт в `Y.Text('title')` (AD-26) и в бюджет тела не входит. */
export const BODY_BUDGET_TITLE = 'Бюджет тела 50/100 КиБ';

/** Marks схемы v1 в порядке `noteBody.ts`; другие атрибуты фикстура не выдумывает. */
export const BODY_BUDGET_MARKS = ['bold', 'italic', 'underline', 'strike'] as const;

/** Каждый N-й абзац правится «на месте» на шаге 1. */
export const BODY_BUDGET_PARAGRAPH_EDIT_EVERY = 5;

/** Сколько мелких правок «печати» делает шаг 4. */
export const BODY_BUDGET_TYPING_EDITS = 100;

export type BodyBudgetMark = (typeof BODY_BUDGET_MARKS)[number];

/** Прогон текста с одинаковым набором marks (как `NoteTextSpan`). */
export interface BodyBudgetRun {
  text: string;
  marks: readonly BodyBudgetMark[];
}

/** Блок до вставки в документ: вид, уровень заголовка и прогоны текста. */
export interface BodyBudgetBlock {
  readonly kind: 'paragraph' | 'heading';
  readonly level: 1 | 2 | null;
  readonly runs: readonly BodyBudgetRun[];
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
export function bodyBudgetRunsBytes(runs: readonly BodyBudgetRun[]): number {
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
function pickMarks(next: () => number): readonly BodyBudgetMark[] {
  const roll = next();

  if (roll < 0.55) return [];

  const count = roll < 0.8 ? 1 : 2;
  const start = Math.floor(next() * BODY_BUDGET_MARKS.length);
  const marks: BodyBudgetMark[] = [];

  for (let index = 0; index < count; index += 1) {
    marks.push(BODY_BUDGET_MARKS[(start + index) % BODY_BUDGET_MARKS.length]);
  }

  return marks;
}

/** Абзац: 2–5 предложений, разбитых на 1–2 прогона, часть прогонов с marks. */
function makeParagraph(next: () => number): BodyBudgetBlock {
  const sentences = 2 + Math.floor(next() * 4);
  const runs: BodyBudgetRun[] = [];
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
function makeHeading(next: () => number, level: 1 | 2): BodyBudgetBlock {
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
function trimRuns(runs: readonly BodyBudgetRun[], excessBytes: number): BodyBudgetRun[] {
  const result: BodyBudgetRun[] = runs.map((run) => ({ text: run.text, marks: run.marks }));
  let excess = excessBytes;

  while (excess > 0 && result.length > 0) {
    const last = result[result.length - 1];

    if (last === undefined) break;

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
export function buildBodyBudgetBlocks(targetBytes: number, seed: number): BodyBudgetBlock[] {
  const next = mulberry32(seed);
  const blocks: BodyBudgetBlock[] = [];
  let total = 0;
  let headings = 0;

  while (total < targetBytes) {
    const position = blocks.length;
    let block: BodyBudgetBlock;

    if (position % 8 === 0) {
      block = makeHeading(next, headings % 3 === 0 ? 1 : 2);
      headings += 1;
    } else {
      block = makeParagraph(next);
    }

    const bytes = bodyBudgetRunsBytes(block.runs);

    if (total + bytes <= targetBytes) {
      blocks.push(block);
      total += bytes;
      continue;
    }

    const runs = trimRuns(block.runs, bytes - (targetBytes - total));
    const deficit = targetBytes - (total + bodyBudgetRunsBytes(runs));

    if (deficit === 1 && runs.length > 0) {
      const last = runs[runs.length - 1];

      if (last !== undefined) last.text = `${last.text}.`;
    }

    if (runs.length > 0) blocks.push({ kind: block.kind, level: block.level, runs });
    total = targetBytes;
  }

  return blocks;
}

/** Атрибуты marks для `Y.XmlText.insert`: схема v1 хранит их как `true` (AC4). */
function marksAttributes(marks: readonly BodyBudgetMark[]): Record<string, unknown> | undefined {
  if (marks.length === 0) return undefined;

  const attributes: Record<string, unknown> = {};

  for (const mark of marks) attributes[mark] = true;

  return attributes;
}

/** Прогон текста → `Y.XmlText` с marks (nil — без атрибутов). */
function toTextNode(run: BodyBudgetRun): Y.XmlText {
  const text = new Y.XmlText();
  text.insert(0, run.text, marksAttributes(run.marks));

  return text;
}

/** Блок → `Y.XmlElement` схемы v1. */
function toElement(block: BodyBudgetBlock): Y.XmlElement {
  const element = new Y.XmlElement(block.kind);

  // `level` — число, поэтому атрибуты читаются через `Y.XmlElement<{level: number}>`,
  // как и в `noteSession.test.ts`; сам узел остаётся обычным `Y.XmlElement`.
  if (block.level !== null) {
    (element as Y.XmlElement<{ level: number }>).setAttribute('level', block.level);
  }

  element.insert(
    0,
    block.runs.map((run) => toTextNode(run)),
  );

  return element;
}

/** Читает marks из атрибутов дельты; неизвестные атрибуты не появляются по построению. */
function readMarks(attributes: Record<string, unknown> | undefined): readonly BodyBudgetMark[] {
  const marks: BodyBudgetMark[] = [];

  for (const mark of BODY_BUDGET_MARKS) {
    if (attributes?.[mark] === true) marks.push(mark);
  }

  return marks;
}

/** Читает прогоны `Y.XmlText` обратно в модель (для восстановления удалённой половины). */
function readRuns(text: Y.XmlText): BodyBudgetRun[] {
  const runs: BodyBudgetRun[] = [];

  for (const op of text.toDelta()) {
    if (typeof op.insert !== 'string' || op.insert === '') continue;

    runs.push({ text: op.insert, marks: readMarks(op.attributes) });
  }

  return runs;
}

/** Снимок блока из документа: шаг 3 пересобирает его заново, а не переиспользует структуры. */
function readBlock(element: Y.XmlElement): BodyBudgetBlock {
  const runs: BodyBudgetRun[] = [];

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
export function bodyBudgetVisibleBlocks(doc: Y.Doc): BodyBudgetBlock[] {
  const blocks: BodyBudgetBlock[] = [];

  for (const child of doc.getXmlFragment(TEXT_ROOT).toArray()) {
    if (child instanceof Y.XmlElement) blocks.push(readBlock(child));
  }

  return blocks;
}

/**
 * `clientID` документа замера — закреплён, а не случайный (E4-S6).
 *
 * `Y.Doc` выбирает `clientID` случайно, а `encodeStateAsUpdate` пишет его varuint
 * в заголовке каждой структуры: при 5-байтовом `clientID` снапшот § G.1 —
 * 135 184 Б, при 4-байтовом — 133 009 Б. Из-за этого тест S5, сверяющий числа
 * § G.1 побайтово, падал примерно в каждом шестом прогоне. Закреплённое значение
 * даёт ровно те байты, что записаны в § G.1, и повторяет их в любом прогоне.
 */
export const BODY_BUDGET_CLIENT_ID = 0x7fffffff;

/** Свежий документ схемы v1: заголовок и тело, всё одной транзакцией (как первичная загрузка). */
export function createBodyBudgetDocument(
  blocks: readonly BodyBudgetBlock[],
  options: { readonly clientId?: number } = {},
): Y.Doc {
  const doc = new Y.Doc();
  // `clientID` ставится до первой записи: после неё структуры уже подписаны
  // случайным, и размер снапшота зависел бы от него (см. `BODY_BUDGET_CLIENT_ID`).
  doc.clientID = options.clientId ?? BODY_BUDGET_CLIENT_ID;

  const title = doc.getText(TITLE_ROOT);
  const body = doc.getXmlFragment(TEXT_ROOT);

  doc.transact(() => {
    title.insert(0, BODY_BUDGET_TITLE);
    body.insert(
      0,
      blocks.map((block) => toElement(block)),
    );
  });

  return doc;
}

/** Размер снапшота свежего документа с тем же видимым содержимым (контроль компакции). */
export function bodyBudgetSnapshotBytes(blocks: readonly BodyBudgetBlock[]): number {
  return Y.encodeStateAsUpdate(createBodyBudgetDocument(blocks)).length;
}

/** Число блоков в корне `body`: то же, что `body.length` в скрипте. */
export function bodyBudgetBlockCount(doc: Y.Doc): number {
  return doc.getXmlFragment(TEXT_ROOT).length;
}

/** Статистика исходного текста: только счётчики, без самого текста (AD-39). */
export interface BodyBudgetTextStats {
  readonly textBytes: number;
  readonly textChars: number;
  readonly paragraphs: number;
  readonly headings: number;
  readonly runs: number;
  readonly markedRuns: number;
}

/** Счётчики сгенерированного текста: байты, символы, блоки, прогоны, прогоны с marks. */
export function bodyBudgetTextStats(blocks: readonly BodyBudgetBlock[]): BodyBudgetTextStats {
  const paragraphCount = blocks.filter((block) => block.kind === 'paragraph').length;
  const runs = blocks.flatMap((block) => block.runs);

  let textBytes = 0;
  let textChars = 0;

  for (const run of runs) {
    textBytes += utf8Bytes(run.text);
    textChars += run.text.length;
  }

  return {
    textBytes,
    textChars,
    paragraphs: paragraphCount,
    headings: blocks.length - paragraphCount,
    runs: runs.length,
    markedRuns: runs.filter((run) => run.marks.length > 0).length,
  };
}

/** Первый `Y.XmlText` блока: правка «на месте» меняет текст прогона, а не структуру блока. */
function firstTextNode(element: Y.XmlElement): Y.XmlText | null {
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) return child;
  }

  return null;
}

/** Текущие атрибуты первого прогона — чтобы замена текста не потеряла marks. */
function firstAttributes(text: Y.XmlText): Record<string, unknown> | undefined {
  const first = text.toDelta()[0];

  return first?.attributes as Record<string, unknown> | undefined;
}

/** Текст замены для шага 1: та же длина в символах, детерминированный словарь. */
function replacementText(index: number, length: number): string {
  const words: string[] = [];
  let size = 0;
  let cursor = (index * 5) % WORDS.length;

  while (size < length) {
    const word = WORDS[cursor % WORDS.length];

    if (word === undefined) break;

    words.push(word);
    size += word.length + 1;
    cursor += 1;
  }

  const joined = words.join(' ');
  const cut = joined.length > length ? joined.slice(0, Math.max(1, length - 1)) : joined;

  return `${cut}.`;
}

/**
 * Шаг 1: замена текста у каждого `every`-го абзаца — правка «на месте», структура блока не меняется.
 *
 * Возвращает число изменённых абзацев: скрипт печатает его, тест — сверяет сценарий.
 */
export function applyBodyBudgetParagraphEdits(doc: Y.Doc, every: number): number {
  const body = doc.getXmlFragment(TEXT_ROOT);
  let paragraphIndex = 0;
  let editedParagraphs = 0;

  for (const child of body.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName !== 'paragraph') continue;

    paragraphIndex += 1;

    if (paragraphIndex % every !== 0) continue;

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

  return editedParagraphs;
}

/** Итог удаления второй половины: снимок удалённых блоков и счётчики шага 2. */
export interface BodyBudgetRemoval {
  readonly removedBlocks: readonly BodyBudgetBlock[];
  readonly removedTextBytes: number;
  readonly kept: number;
  readonly total: number;
}

/** Шаг 2: удаление второй половины блоков. Снимок блоков нужен шагу 3. */
export function removeBodyBudgetSecondHalf(doc: Y.Doc): BodyBudgetRemoval {
  const body = doc.getXmlFragment(TEXT_ROOT);
  const beforeDelete = body.toArray();
  const half = Math.floor(beforeDelete.length / 2);
  const keep = beforeDelete.length - half;
  const removedBlocks: BodyBudgetBlock[] = [];

  for (const child of beforeDelete.slice(keep)) {
    if (child instanceof Y.XmlElement) removedBlocks.push(readBlock(child));
  }

  let removedTextBytes = 0;

  for (const block of removedBlocks) removedTextBytes += bodyBudgetRunsBytes(block.runs);

  doc.transact(() => {
    body.delete(keep, half);
  });

  return {
    removedBlocks,
    removedTextBytes,
    kept: keep,
    total: beforeDelete.length,
  };
}

/** Шаг 3: вставка удалённой половины обратно в конец — новыми структурами из снимка. */
export function restoreBodyBudgetBlocks(doc: Y.Doc, blocks: readonly BodyBudgetBlock[]): void {
  const body = doc.getXmlFragment(TEXT_ROOT);

  doc.transact(() => {
    body.insert(
      body.length,
      blocks.map((block) => toElement(block)),
    );
  });
}

/** Шаг 4: 100 мелких правок «печати» в разных блоках — по одной транзакции на правку. */
export function applyBodyBudgetTyping(doc: Y.Doc, edits: number): number {
  const body = doc.getXmlFragment(TEXT_ROOT);
  let appliedEdits = 0;

  for (let index = 0; index < edits; index += 1) {
    const elements = body.toArray();

    if (elements.length === 0) break;

    const element = elements[(index * 37 + 11) % elements.length];

    if (element === undefined || !(element instanceof Y.XmlElement)) continue;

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

  return appliedEdits;
}
