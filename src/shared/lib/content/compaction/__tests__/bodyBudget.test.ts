/**
 * Числа § G.1, воспроизведённые тестом (E4-S5, AC1; FR10, NFR5, AR5).
 *
 * Зачем тест. Стоимость правки и предел документа до этой стори были известны
 * только по замеру `scripts/measure-body-budget.mts`, а замер — это отчёт, а не
 * утверждение, которое кто-то проверит на регрессии. Здесь тот же сценарий
 * (генератор, seed, шаги 0–4) прогоняется в vitest и сверяется с числами
 * `measurements.md` § G.1 побайтово: 100 КиБ текста → 143 405 Б снапшота,
 * 27,35 % предела документа, коэффициент 1 434,0 Б снапшота на 1 КиБ текста.
 *
 * Что доказывается и что нет. Доказывается размер документа и арифметика
 * бюджета: «≈350–390 КиБ текста» — это `524 288 / 1 434,0 = 365,6`, то есть
 * следствие коэффициента, а не вторая константа в коде (AR5). Не доказывается
 * поведение редактора на устройстве, IME и время отклика ввода — это приёмка S6.
 *
 * Числа печатаются одной строкой `[E4-S5]` и переносятся в `measurements.md` из
 * прогона, а не из головы. Текста заметки, байтов апдейтов и base64 в выводе нет
 * (AD-39) — только длины и счётчики.
 *
 * Команда прогона: `npx vitest run src/shared/lib/content/compaction/__tests__/bodyBudget.test.ts`.
 */

import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';

import { PROTOCOL_LIMITS } from '@/shared/config';
import { readLocalDocumentLimit } from '@/shared/lib/content';
import {
  BODY_BUDGET_PARAGRAPH_EDIT_EVERY,
  BODY_BUDGET_SEED,
  BODY_BUDGET_TYPING_EDITS,
  applyBodyBudgetParagraphEdits,
  applyBodyBudgetTyping,
  bodyBudgetSnapshotBytes,
  bodyBudgetTextStats,
  bodyBudgetVisibleBlocks,
  buildBodyBudgetBlocks,
  createBodyBudgetDocument,
  removeBodyBudgetSecondHalf,
  restoreBodyBudgetBlocks,
  type BodyBudgetBlock,
} from '@/test/fixtures/bodyBudget';

/** Серия § G.1: 100 КиБ текста — та, по которой считаются 143 405 Б и 27,35 %. */
const TARGET_KIB = 100;

/** Все размеры § G.1 для 100 КиБ: шаги 0–4 и контроль без надгробий. */
const G1_100_KIB = {
  textBytes: 102_400,
  blocks: 264,
  paragraphs: 231,
  headings: 33,
  runs: 607,
  markedRuns: 237,
  editedParagraphs: 46,
  step0: 135_184,
  step1: 135_870,
  step2: 66_631,
  step3: 138_295,
  step4: 143_405,
  compactedStep4: 135_446,
} as const;

/** Серия § G.1 для 50 КиБ: вторая точка коэффициента, а не второй сценарий. */
const G1_50_KIB = {
  textBytes: 51_200,
  blocks: 123,
  finalSnapshot: 74_225,
} as const;

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);

  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** Прогоняет сессию § G.1 (шаги 0–4) и возвращает размеры после каждого шага. */
function runSession(blocks: readonly BodyBudgetBlock[]): {
  readonly doc: Y.Doc;
  readonly snapshots: readonly number[];
  readonly editedParagraphs: number;
  readonly removedBlocks: number;
  readonly typingEdits: number;
} {
  const doc = createBodyBudgetDocument(blocks);
  const snapshots: number[] = [Y.encodeStateAsUpdate(doc).length];

  const editedParagraphs = applyBodyBudgetParagraphEdits(doc, BODY_BUDGET_PARAGRAPH_EDIT_EVERY);
  snapshots.push(Y.encodeStateAsUpdate(doc).length);

  const removal = removeBodyBudgetSecondHalf(doc);
  snapshots.push(Y.encodeStateAsUpdate(doc).length);

  restoreBodyBudgetBlocks(doc, removal.removedBlocks);
  snapshots.push(Y.encodeStateAsUpdate(doc).length);

  const typingEdits = applyBodyBudgetTyping(doc, BODY_BUDGET_TYPING_EDITS);
  snapshots.push(Y.encodeStateAsUpdate(doc).length);

  return { doc, snapshots, editedParagraphs, removedBlocks: removal.removedBlocks.length, typingEdits };
}

describe('E4-S5 — § G.1 воспроизводится тестом (AC1)', () => {
  it('100 КиБ: 143 405 Б после сессии, коэффициент и процент — из § G.1', () => {
    const blocks = buildBodyBudgetBlocks(TARGET_KIB * 1024, BODY_BUDGET_SEED + TARGET_KIB);
    const stats = bodyBudgetTextStats(blocks);

    // Исходный текст — ровно 100 КиБ байт UTF-8 (кириллица: два байта на символ).
    expect(stats.textBytes).toBe(G1_100_KIB.textBytes);
    expect(blocks).toHaveLength(G1_100_KIB.blocks);
    expect(stats.paragraphs).toBe(G1_100_KIB.paragraphs);
    expect(stats.headings).toBe(G1_100_KIB.headings);
    expect(stats.runs).toBe(G1_100_KIB.runs);
    expect(stats.markedRuns).toBe(G1_100_KIB.markedRuns);

    const session = runSession(blocks);
    const [step0, step1, step2, step3, step4] = session.snapshots;

    // Побайтовое совпадение с `measurements.md` § G.1 — это и есть «числа не с головы».
    expect([step0, step1, step2, step3, step4]).toEqual([
      G1_100_KIB.step0,
      G1_100_KIB.step1,
      G1_100_KIB.step2,
      G1_100_KIB.step3,
      G1_100_KIB.step4,
    ]);
    expect(session.editedParagraphs).toBe(G1_100_KIB.editedParagraphs);
    expect(session.typingEdits).toBe(BODY_BUDGET_TYPING_EDITS);

    // Контроль компакции: цена надгробий и дублей структур (5,5 % § G.1).
    const compacted = bodyBudgetSnapshotBytes(bodyBudgetVisibleBlocks(session.doc));
    expect(compacted).toBe(G1_100_KIB.compactedStep4);
    expect(step4 - compacted).toBe(7_959);

    const finalBytes = step4 ?? 0;
    const coefficient = finalBytes / TARGET_KIB;

    // Коэффициент § G.1: 1 350–1 485 Б снапшота на 1 КиБ текста.
    expect(coefficient).toBeCloseTo(1_434.05, 2);
    expect(coefficient).toBeGreaterThanOrEqual(1_350);
    expect(coefficient).toBeLessThanOrEqual(1_485);

    // Процент предела — 27,35 %, а не «примерно четверть».
    expect(((finalBytes / PROTOCOL_LIMITS.maxEncodedDocumentBytes) * 100).toFixed(2)).toBe('27.35');

    // Бюджет по тексту — следствие коэффициента, а не константа в коде (AR5).
    const textBudgetKib = PROTOCOL_LIMITS.maxEncodedDocumentBytes / coefficient;
    expect(textBudgetKib).toBeCloseTo(365.6, 1);
    expect(textBudgetKib).toBeGreaterThanOrEqual(350);
    expect(textBudgetKib).toBeLessThanOrEqual(390);

    // Замер стоимости проверки предела на локальном пути (NFR8, § E4-S5).
    const mirror = new Y.Doc();
    Y.applyUpdate(mirror, Y.encodeStateAsUpdate(session.doc));
    const vector = Y.encodeStateVector(mirror);
    const paragraph = mirror.getXmlFragment('body').get(0) as Y.XmlElement;
    (paragraph.get(0) as Y.XmlText).insert(1, '!');
    const update = Y.encodeStateAsUpdate(mirror, vector);
    const samples: number[] = [];
    let measured: number | null = null;

    for (let run = 0; run < 5; run += 1) {
      const startedAt = performance.now();
      measured = readLocalDocumentLimit(session.doc, update).documentBytes;
      samples.push(performance.now() - startedAt);
    }

    // Размер — «документ плюс дельта», а не «плюс длина апдейта байт в байт»:
    // снапшот слитого состояния кодируется компактнее самого апдейта.
    expect(measured).toBeGreaterThan(finalBytes);
    expect(measured ?? 0).toBeLessThanOrEqual(finalBytes + update.length);
    expect(measured ?? 0).toBeGreaterThan(finalBytes + update.length - 1_024);

    console.log(
      `[E4-S5] ${JSON.stringify({
        targetKib: TARGET_KIB,
        textBytes: stats.textBytes,
        blocks: blocks.length,
        snapshots: session.snapshots,
        finalSnapshot: finalBytes,
        coefficientBytesPerKib: Number(coefficient.toFixed(1)),
        percentOfDocumentLimit: Number(
          ((finalBytes / PROTOCOL_LIMITS.maxEncodedDocumentBytes) * 100).toFixed(2),
        ),
        textBudgetKib: Number(textBudgetKib.toFixed(1)),
        tombstoneOverheadBytes: step4 - compacted,
        limitCheckMsMedian: Number(median(samples).toFixed(3)),
        documentLimitBytes: PROTOCOL_LIMITS.maxEncodedDocumentBytes,
      })}`,
    );

    session.doc.destroy();
    mirror.destroy();
  });

  it('50 КиБ: вторая точка коэффициента совпадает с § G.1', () => {
    const blocks = buildBodyBudgetBlocks(50 * 1024, BODY_BUDGET_SEED + 50);
    const stats = bodyBudgetTextStats(blocks);

    expect(stats.textBytes).toBe(G1_50_KIB.textBytes);
    expect(blocks).toHaveLength(G1_50_KIB.blocks);

    const session = runSession(blocks);
    const finalBytes = session.snapshots[4] ?? 0;

    expect(finalBytes).toBe(G1_50_KIB.finalSnapshot);
    // 1 484,5 Б/КиБ — верхняя граница § G.1: она тоже воспроизводится.
    expect(Number((finalBytes / 50).toFixed(1))).toBe(1_484.5);

    session.doc.destroy();
  });
});
