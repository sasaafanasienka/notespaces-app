/**
 * Границы справочника папок (миграция v8; AD-24, AD-38, AD-50).
 *
 * Два обещания, которые нельзя удержать поведенческим тестом без рендерера, и
 * оба проверяются по исходникам — **без комментариев**: строка в комментарии не
 * доказывает вызов, и именно на такой ловушке прежний страж проходил вхолостую.
 *
 * 1. **Перевод один.** «Контрактная папка → вход справочника» объявлен ровно в
 *    одном месте — в хранилище (`toDirectoryInputs`), и модули вне хранилища его
 *    не импортируют. Проверяется весь `src`, а не один файл: обещание «ни в одном
 *    файле» обязано падать на любом файле. Импорт не сверяется по формату строки
 *    (`from '../storage'` против `from '@/shared/lib/storage'`) — сверяется, что
 *    имя приходит из хранилища и что своей копии перевода нет.
 * 2. **Экран областей действительно пишет справочник.** Строки эффекта
 *    проверяются на настоящем коде страницы: `rememberRows(rowsToRemember)`,
 *    где `rowsToRemember` собран из `workspaceDirectoryRows(list.phase,
 *    list.items)`. Удаление вызова из эффекта роняет этот тест, а не только
 *    комментарий рядом.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_ROOT = join(PROJECT_ROOT, 'src');
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

const STORAGE_REPOSITORY = 'src/shared/lib/storage/repositories/workspacesRepository.ts';
const WORKSPACES_PAGE = 'src/pages/workspaces/ui/WorkspacesPage.tsx';

/** Все продовые исходники: тесты и тестовая инфраструктура исключены. */
function collectSources(directory: string): string[] {
  const files: string[] = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) {
      if (entry.name === '__tests__') {
        continue;
      }

      files.push(...collectSources(path));
      continue;
    }

    if (SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) {
      files.push(path);
    }
  }

  return files;
}

/**
 * Исходник без комментариев: страж смотрит на код, а не на прозу.
 *
 * Комментарии в этом репозитории объясняют решения и часто называют функции по
 * имени, поэтому поиск подстроки по сырому файлу доказывает только то, что автор
 * умеет писать комментарии.
 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

interface ImportStatement {
  readonly names: readonly string[];
  readonly from: string;
}

/** Импортные утверждения файла: имя → откуда, без сверки оформления строки. */
function importsOf(source: string): readonly ImportStatement[] {
  const statements: ImportStatement[] = [];
  const pattern = /import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"]([^'"]+)['"]/g;

  for (const match of source.matchAll(pattern)) {
    const names = (match[1] ?? '')
      .split(',')
      .map((name) => name.replace(/^\s*type\s+/, '').split(/\s+as\s+/)[0]?.trim() ?? '')
      .filter((name) => name !== '');

    statements.push({ names, from: match[2] ?? '' });
  }

  return statements;
}

function relativeToRoot(path: string): string {
  return relative(PROJECT_ROOT, path).split('\\').join('/');
}

describe('перевод папок в справочник один', () => {
  it('объявлен только в хранилище и нигде больше', () => {
    const offenders = collectSources(SOURCE_ROOT)
      .filter((path) => stripComments(readFileSync(path, 'utf8')).includes('function toDirectoryInputs'))
      .map(relativeToRoot);

    expect(offenders).toEqual([STORAGE_REPOSITORY]);
  });

  it('модули вне хранилища импортируют его из хранилища, а не объявляют заново', () => {
    const users = collectSources(SOURCE_ROOT).filter((path) => {
      const code = stripComments(readFileSync(path, 'utf8'));

      return code.includes('toDirectoryInputs(') && relativeToRoot(path) !== STORAGE_REPOSITORY;
    });

    expect(users.map(relativeToRoot)).toEqual(
      expect.arrayContaining(['src/shared/lib/sync/projection.ts']),
    );

    for (const path of users) {
      const statement = importsOf(stripComments(readFileSync(path, 'utf8'))).find(
        (entry) => entry.names.includes('toDirectoryInputs') && /(^|\/)storage$/.test(entry.from),
      );

      expect(statement, relativeToRoot(path)).toBeDefined();
    }
  });

  it('своей копии перевода нет ни в одном файле', () => {
    const offenders = collectSources(SOURCE_ROOT)
      .filter((path) => stripComments(readFileSync(path, 'utf8')).includes('toWorkspaceDirectoryInputs'))
      .map(relativeToRoot);

    expect(offenders).toEqual([]);
  });
});

describe('экран областей пишет справочник папок', () => {
  const page = stripComments(readFileSync(join(PROJECT_ROOT, WORKSPACES_PAGE), 'utf8'));

  it('строки пишутся из полного ответа списка, а не из строк экрана', () => {
    // Решение о фазе — в модели, а не в разметке: эффект получает его готовым.
    expect(page).toContain('workspaceDirectoryRows(list.phase, list.items)');
    expect(page).not.toContain('workspaceDirectoryRows(list.phase, list.rows)');
  });

  it('эффект зовёт запись справочника настоящим вызовом', () => {
    expect(page).toMatch(/rememberRows\s*\(\s*rowsToRemember\s*\)/);
    expect(page).toMatch(/useEffect\(\s*\(\)\s*=>\s*\{\s*rememberRows\(rowsToRemember\)/);
  });

  it('страж не вакуумен: страница и комментарии действительно есть', () => {
    const raw = readFileSync(join(PROJECT_ROOT, WORKSPACES_PAGE), 'utf8');

    // Анти-вакуум: если файл переехал или переименовался, проверки выше ничего
    // не доказывали бы.
    expect(raw).toContain('useWorkspaceDirectory');
    expect(raw).not.toBe(stripComments(raw));
  });
});
