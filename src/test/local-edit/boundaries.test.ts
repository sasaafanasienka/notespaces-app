/**
 * Единственная точка отправки (E4-S3, AC6; AD-5, AD-33, AR12).
 *
 * Что доказывается сканом, а не обещанием:
 * - `RealtimeHandle.sendUpdate` вызывается ровно из пути правки `entities/note`,
 *   а мост и его порт не упоминают его вовсе: кадры шлёт контентный слой;
 * - новых продюсеров кадров не появляется: кадр `SYNC` собирается в трёх
 *   известных местах (кодек, движок и проверка лимита в координаторе правки), а
 *   `AWARENESS` — ровно в одном (движок, публикация присутствия; E10-S2).
 *
 * Тест живёт в `src/test`, потому что он смотрит на весь `src` сразу, а не на
 * один срез: правило «один продюсер» нарушается появлением нового импорта в
 * любом слое, и проверять его надо от корня (NFR5, NFR6).
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

function walk(directory: string): string[] {
  const files: string[] = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;

    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(fullPath));
    else files.push(fullPath);
  }

  return files;
}

function sourceFiles(directory: string): string[] {
  return walk(join(PROJECT_ROOT, directory)).filter((file) =>
    SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension)),
  );
}

function read(file: string): string {
  return readFileSync(file, 'utf8');
}

/** Продуктовые файлы `src`: тесты и тестовая инфраструктура — не писатели кадров. */
function productionFiles(): string[] {
  const testRoot = join(PROJECT_ROOT, 'src', 'test');

  return sourceFiles('src').filter(
    (file) => !file.includes('__tests__') && !file.startsWith(testRoot),
  );
}

function projectPath(file: string): string {
  return relative(PROJECT_ROOT, file).replaceAll('\\', '/');
}

describe('единственная точка отправки', () => {
  it('sendUpdate вызывается только из пути правки entities/note', () => {
    const callers = productionFiles()
      .filter((file) => /\.sendUpdate\s*\(/.test(read(file)))
      .map(projectPath);

    expect(callers).toEqual(['src/entities/note/model/noteSession.ts']);
  });

  it('мост и его порт не упоминают sendUpdate вовсе', () => {
    const bridgeFiles = [
      ...sourceFiles(join('src', 'shared', 'lib', 'content', 'bridge')),
      join(PROJECT_ROOT, 'src', 'entities', 'note', 'model', 'editorBridge.ts'),
    ].filter((file) => !file.includes('__tests__'));

    // Список не пуст: иначе проверка прошла бы на отсутствии файлов.
    expect(bridgeFiles.length).toBeGreaterThan(3);
    expect(bridgeFiles.filter((file) => read(file).includes('sendUpdate'))).toEqual([]);
  });

  it('новых продюсеров кадров нет: кадр собирается в четырёх известных местах', () => {
    const producers = productionFiles()
      .filter((file) => read(file).includes('encodeClientFrame('))
      .map(projectPath)
      .sort();

    // Четвёртое место — присутствие (E10-S2, AC1): ровно один `AWARENESS`-кадр
    // после `sync-step-1`. Переписанное ожидание E4-S3, причина названа:
    // до E10 у клиента не было ни одного продюсера awareness-кадра, потому что
    // присутствие не публиковалось вовсе. Контентных кадров по-прежнему три
    // (`SYNC`), и нового пути записи не появилось.
    expect(producers).toEqual([
      'src/protocol/frames.ts',
      'src/shared/lib/content/tail/outgoing.ts',
      'src/shared/lib/realtime/engine.ts',
      'src/shared/lib/realtime/handshake.ts',
    ]);
  });

  it('присутствие собирается ровно в одном месте — в движке (E10-S2, AC1)', () => {
    const producers = productionFiles()
      // Кодек объявляет `encodeAwareness`, но присутствие не публикует.
      .filter((file) => !projectPath(file).startsWith('src/protocol/'))
      .filter((file) => read(file).includes('encodeAwareness('))
      .map(projectPath);

    // Второй точки публикации присутствия нет: ни сессия, ни экран, ни
    // контентный слой не кодируют `AWARENESS`-кадр.
    expect(producers).toEqual(['src/shared/lib/realtime/engine.ts']);
  });
});
