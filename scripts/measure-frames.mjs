#!/usr/bin/env node
/**
 * Расчёт покадровой статистики по `adb shell dumpsys gfxinfo <pkg> framestats`.
 *
 * Зачем скрипт, а не «посчитать глазами»: цифры замера скролла (Story 1.6)
 * должны быть воспроизводимы одной командой, иначе их нельзя перепроверить.
 *
 * Что читает: файл с выводом `framestats` целиком. В файле может быть несколько
 * дампов подряд (по умолчанию FrameMetrics хранит последние ~120 кадров, поэтому
 * сценарий скролла снимается несколько раз, а статистика агрегируется).
 *
 * Что считает: по колонке `FrameCompleted − IntendedVsync` (наносекунды) —
 * длительность кадра, долю кадров > 16.6 мс (пропущенный vsync при 60 Гц) и
 * > 33 мс (пропущено ≥ 2 vsync), медиану/p90/p99 и максимум.
 *
 * Критерий приёмки из `measurements.md`: ≤ 1 % кадров > 33 мс.
 *
 * Запуск:
 *   adb shell dumpsys gfxinfo com.sasaafanasienka.notespacesapp framestats > frames.txt
 *   node scripts/measure-frames.mjs frames.txt
 */

import { readFileSync } from 'node:fs';
import process from 'node:process';

/** Длительность кадра при 60 Гц, мс. */
const FRAME_BUDGET_MS = 16.6;

/** «Пропущено ≥ 2 vsync» — второй порог методики, мс. */
const JANK_BUDGET_MS = 33;

/** Наносекунд в миллисекунде. */
const NS_PER_MS = 1e6;

/** Заголовок CSV-блока `framestats` начинается с колонки `Flags`. */
const HEADER_PREFIX = 'Flags,';

/** Колонки, которые нужны расчёту (индексы в заголовке). */
const Column = Object.freeze({
  intendedVsync: 'IntendedVsync',
  frameCompleted: 'FrameCompleted',
});

function fail(message) {
  process.stderr.write(`measure-frames: ${message}\n`);
  process.exit(1);
}

/** Разбирает одну строку CSV в массив чисел; `null`, если это не строка кадра. */
function parseFrameRow(line) {
  const parts = line.trim().split(',');

  if (parts.length < 14) {
    return null;
  }

  const values = parts.map((part) => Number(part));

  return values.every((value) => Number.isFinite(value)) ? values : null;
}

/**
 * Читает все блоки кадров из вывода `framestats`.
 *
 * Формат: заголовок `Flags,IntendedVsync,…`, строки кадров, затем строка
 * `---PROFILEDATA---` или пустая. Блоков может быть несколько — по одному на
 * каждый дамп в переданном файле.
 */
function parseDumps(text) {
  const lines = text.split(/\r?\n/u);
  const dumps = [];
  let current = null;
  let columns = null;

  for (const line of lines) {
    const trimmed = line.trim();

    if (trimmed.startsWith(HEADER_PREFIX) && trimmed.includes(Column.intendedVsync)) {
      columns = trimmed.split(',').map((name) => name.trim());
      current = { frames: [], columns };
      dumps.push(current);
      continue;
    }

    if (current === null || columns === null) {
      continue;
    }

    const row = parseFrameRow(trimmed);
    if (row === null) {
      // Заголовок следующего дампа или итоговые строки — блок закончился.
      current = null;
      columns = null;
      continue;
    }

    current.frames.push(row);
  }

  return dumps.filter((dump) => dump.frames.length > 0);
}

/** Длительности кадров в миллисекундах по всем дампам (AC9). */
function frameDurations(dumps) {
  const durations = [];
  let incomplete = 0;

  for (const dump of dumps) {
    const intendedIndex = dump.columns.indexOf(Column.intendedVsync);
    const completedIndex = dump.columns.indexOf(Column.frameCompleted);

    if (intendedIndex === -1 || completedIndex === -1) {
      fail('в заголовке framestats нет IntendedVsync/FrameCompleted');
    }

    for (const row of dump.frames) {
      const intended = row[intendedIndex];
      const completed = row[completedIndex];

      // Незавершённый кадр помечен нулём: в выборку он не входит.
      if (!Number.isFinite(completed) || completed === 0 || completed < intended) {
        incomplete += 1;
        continue;
      }

      durations.push((completed - intended) / NS_PER_MS);
    }
  }

  return { durations, incomplete };
}

/** Ближайший ранг (nearest-rank), как в методике холодного старта. */
function percentile(sorted, share) {
  if (sorted.length === 0) {
    return Number.NaN;
  }

  const rank = Math.ceil(share * sorted.length);

  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

function formatMs(value) {
  return Number.isFinite(value) ? value.toFixed(1) : '—';
}

function formatShare(count, total) {
  if (total === 0) {
    return '0.00 %';
  }

  return `${((count / total) * 100).toFixed(2)} %`;
}

function main() {
  const inputPath = process.argv[2];

  if (inputPath === undefined) {
    fail('укажите путь к файлу с выводом `dumpsys gfxinfo … framestats`');
  }

  const dumps = parseDumps(readFileSync(inputPath, 'utf8'));

  if (dumps.length === 0) {
    fail('в файле нет блоков framestats (нет строки Flags,IntendedVsync,…)');
  }

  const { durations, incomplete } = frameDurations(dumps);

  if (durations.length === 0) {
    fail('все кадры незавершённые: скролл не попал в выборку');
  }

  const sorted = [...durations].sort((left, right) => left - right);
  const over16 = sorted.filter((value) => value > FRAME_BUDGET_MS).length;
  const over33 = sorted.filter((value) => value > JANK_BUDGET_MS).length;
  const total = sorted.length;
  const jankShare = (over33 / total) * 100;

  const lines = [
    `дампов: ${dumps.length}, кадров в выборке: ${total}, незавершённых: ${incomplete}`,
    `кадров > ${FRAME_BUDGET_MS} мс: ${over16} (${formatShare(over16, total)})`,
    `кадров > ${JANK_BUDGET_MS} мс: ${over33} (${formatShare(over33, total)})`,
    `медиана ${formatMs(percentile(sorted, 0.5))} мс, p90 ${formatMs(percentile(sorted, 0.9))} мс, p99 ${formatMs(percentile(sorted, 0.99))} мс, максимум ${formatMs(sorted[total - 1])} мс`,
    `критерий ≤ 1 % кадров > ${JANK_BUDGET_MS} мс: ${jankShare <= 1 ? 'выполнен' : 'НЕ выполнен'} (${formatShare(over33, total)})`,
  ];

  process.stdout.write(`${lines.join('\n')}\n`);
}

main();
