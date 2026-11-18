/**
 * Страж языка: в пользовательском коде не остаётся кириллических литералов.
 *
 * Проверяются только `src/` и `app/` без тестов: русские комментарии и JSDoc
 * разрешены (они не доходят до пользователя), а тестовые фикстуры живут в
 * `src/test/**` и рядом с тестами. Строки и JSX-текст сканируются одним
 * проходом; комментарии вырезаются до проверки.
 *
 * Allowlist пуст намеренно: любое исключение должно быть точным файлом с
 * причиной, а не «этот каталог можно не смотреть».
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const CYRILLIC = /[А-Яа-яЁё]/u;

/** Исключения: файл и причина. Сейчас исключений нет. */
const ALLOWLIST: ReadonlyArray<{ readonly file: string; readonly reason: string }> = [];

/** Нарушение: файл, строка и фрагмент литерала. */
interface Offense {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

function collectSourceFiles(directory: string): string[] {
  const files: string[] = [];

  // `src/test/**` — тестовая инфраструктура и фикстуры, а не пользовательский код.
  if (directory === join(PROJECT_ROOT, 'src', 'test')) return files;

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);

    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '__tests__') continue;
      files.push(...collectSourceFiles(full));
      continue;
    }

    if (!/\.(?:ts|tsx)$/u.test(entry.name) || /\.test\./u.test(entry.name)) continue;
    files.push(full);
  }

  return files;
}

/**
 * Вырезает комментарии, собирает строковые литералы и оставляет JSX-текст.
 *
 * Возвращает очищенный код (для поиска кириллицы вне строк) и найденные
 * строковые фрагменты. Шаблонные строки считаются строкой целиком.
 */
function scanSource(source: string): {
  readonly strings: ReadonlyArray<{ readonly line: number; readonly text: string }>;
  readonly code: string;
} {
  type Mode = 'code' | 'line' | 'block' | 'single' | 'double' | 'template';

  const strings: Array<{ line: number; text: string }> = [];
  let code = '';
  let mode: Mode = 'code';
  let line = 1;
  let literal = '';
  let literalLine = 1;

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index] ?? '';
    const next = source[index + 1] ?? '';

    if (mode === 'code') {
      if (character === '/' && next === '/') {
        mode = 'line';
        code += '  ';
        index += 1;
        continue;
      }

      if (character === '/' && next === '*') {
        mode = 'block';
        code += '  ';
        index += 1;
        continue;
      }

      if (character === "'" || character === '"' || character === '`') {
        mode =
          character === "'" ? 'single' : character === '"' ? 'double' : 'template';
        literal = '';
        literalLine = line;
        code += ' ';
        continue;
      }

      code += character;
      if (character === '\n') line += 1;
      continue;
    }

    if (mode === 'line') {
      if (character === '\n') {
        mode = 'code';
        line += 1;
        code += '\n';
      } else {
        code += ' ';
      }
      continue;
    }

    if (mode === 'block') {
      if (character === '*' && next === '/') {
        mode = 'code';
        code += '  ';
        index += 1;
      } else {
        code += character === '\n' ? '\n' : ' ';
        if (character === '\n') line += 1;
      }
      continue;
    }

    // Строковый литерал.
    if (character === '\\') {
      literal += next;
      code += ' ';
      index += 1;
      continue;
    }

    const closing =
      (mode === 'single' && character === "'") ||
      (mode === 'double' && character === '"') ||
      (mode === 'template' && character === '`');

    if (closing) {
      strings.push({ line: literalLine, text: literal });
      mode = 'code';
      code += ' ';
      continue;
    }

    literal += character;
    code += character === '\n' ? '\n' : ' ';
    if (character === '\n') line += 1;
  }

  return { strings, code };
}

function lineOf(source: string, index: number): number {
  let line = 1;

  for (let cursor = 0; cursor < index; cursor += 1) {
    if (source[cursor] === '\n') line += 1;
  }

  return line;
}

function scanFile(file: string): Offense[] {
  const source = readFileSync(file, 'utf8');
  const { strings, code } = scanSource(source);
  const offenses: Offense[] = [];
  const relativeFile = relative(PROJECT_ROOT, file).split(sep).join('/');

  for (const literal of strings) {
    if (CYRILLIC.test(literal.text)) {
      offenses.push({
        file: relativeFile,
        line: literal.line,
        text: literal.text.replace(/\s+/gu, ' ').trim().slice(0, 140),
      });
    }
  }

  // JSX-текст и прочий код вне строк: комментарии и литералы уже вырезаны.
  for (let index = 0; index < code.length; index += 1) {
    if (!CYRILLIC.test(code[index] ?? '')) continue;

    const start = Math.max(0, code.lastIndexOf('\n', index) + 1);
    const end = code.indexOf('\n', index);
    const text = code
      .slice(start, end === -1 ? code.length : end)
      .replace(/\s+/gu, ' ')
      .trim()
      .slice(0, 140);

    offenses.push({ file: relativeFile, line: lineOf(code, index), text });
    index = end === -1 ? code.length : end;
  }

  return offenses;
}

describe('english copy boundary', () => {
  it('keeps user-facing code free of Cyrillic literals', () => {
    const allowlisted = new Set(ALLOWLIST.map((entry) => entry.file));
    const files = [
      ...collectSourceFiles(join(PROJECT_ROOT, 'src')),
      ...collectSourceFiles(join(PROJECT_ROOT, 'app')),
    ];
    const offenses = files
      .filter((file) => !allowlisted.has(relative(PROJECT_ROOT, file).split(sep).join('/')))
      .flatMap(scanFile);

    if (offenses.length > 0) {
      const report = offenses
        .map((offense) => `${offense.file}:${offense.line}: ${offense.text}`)
        .join('\n');

      throw new Error(
        `Cyrillic literals are not allowed outside comments; move the copy to COPY:\n${report}`,
      );
    }

    expect(offenses).toEqual([]);
  });

  it('keeps every allowlist entry explicit and reasoned', () => {
    for (const entry of ALLOWLIST) {
      expect(entry.reason.trim().length, entry.file).toBeGreaterThan(0);
    }
  });
});
