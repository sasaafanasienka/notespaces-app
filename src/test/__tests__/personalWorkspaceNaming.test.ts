/**
 * Словарь личной папки (spec-personal-workspace-rename, AC1–AC3).
 *
 * Поведения «активной области» больше нет, и имена не должны его обещать:
 * - публичный API `entities/workspace` — единственная дверь, и в нём новый хук
 *   и перевод снимка в вид называются «личными» (AC1);
 * - ни в одном файле `src/` и `app/` старого имени не остаётся (AC2);
 * - поведение то же: ожидания лежат в `personalWorkspaceState.test.ts`, здесь
 *   проверяется только словарь (AC3).
 *
 * Имя-образец собрано из частей намеренно: страж обязан знать, что ищет, но
 * сам не должен попадать под свою же проверку.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

const SRC = join(PROJECT_ROOT, 'src');
const APP = join(PROJECT_ROOT, 'app');
const PUBLIC_API = join(SRC, 'entities', 'workspace', 'index.ts');

/** Сборка имени из частей: искомое имя не должно попадать в код целиком. */
const name = (...parts: readonly string[]): string => parts.join('');

const OLD_NAME = name('Active', 'Workspace');
const OLD_MODULE_NAME = name('active', 'Workspace');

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

function sources(directory: string): string[] {
  return walk(directory).filter((file) =>
    SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension)),
  );
}

function projectPath(file: string): string {
  return relative(PROJECT_ROOT, file).replaceAll('\\', '/');
}

describe('словарь личной папки (AC1, AC2)', () => {
  it('публичный API отдаёт usePersonalWorkspace и toPersonalWorkspaceView', () => {
    const index = readFileSync(PUBLIC_API, 'utf8');

    // Путь модуля и имя символа проверяются отдельно: порядок строк в блоке
    // экспорта — форматирование, а не контракт, и склейка в одну строку ломала
    // бы страж от любого переформатирования.
    expect(index).toContain("'./model/usePersonalWorkspace'");
    expect(index).toContain('usePersonalWorkspace');
    expect(index).toContain('toPersonalWorkspaceView');
    expect(index).toContain('PersonalWorkspaceView');
    expect(index).not.toContain(OLD_NAME);
  });

  it('старого имени нет ни в одном файле src и app', () => {
    const offenders: string[] = [];

    for (const file of [...sources(SRC), ...sources(APP)]) {
      const source = readFileSync(file, 'utf8');

      for (const old of [OLD_NAME, OLD_MODULE_NAME]) {
        if (source.includes(old)) offenders.push(`${projectPath(file)}: ${old}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('переименованные модули лежат рядом с тестом, старых файлов нет', () => {
    const model = join(SRC, 'entities', 'workspace', 'model');

    expect(readdirSync(model)).toContain('usePersonalWorkspace.ts');
    expect(readdirSync(model)).toContain('personalWorkspaceState.ts');
    expect(readdirSync(model)).not.toContain(`${OLD_MODULE_NAME}State.ts`);
  });
});
