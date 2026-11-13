/**
 * Предел документа: скан литералов и доказательство одного объявления (E4-S5, AC4; NFR5).
 *
 * Зачем статический страж. «Второй константы нет» — обещание, которое ломается
 * молча: достаточно один раз написать `524288` в потребителе, и лимитов станет
 * два. Поэтому тест сканирует исходники (`src/**`, `editor-web/**`), а не
 * доверяет договорённости, и отдельно доказывает, что в сгенерированном ассете
 * `assets/editor/editor-web.bundle.ts` лежит **одно** встроенное объявление
 * `src/protocol/limits.ts`, а не второе.
 *
 * Почему ассет — исключение, а не нарушение. `editor-web` переиспользует общий
 * чанкинг из `src/shared/lib/content/bridge`, поэтому сборка инлайнит
 * `src/protocol/limits.ts` целиком: это тот же единственный источник,
 * скомпилированный в бандл. Скан «src» его не видит (ассет лежит в `assets/`), а
 * проверка ниже подтверждает, что в ассете нет второго объявления: один маркер
 * модуля, один объект, все числа лимитов — внутри него.
 *
 * Живёт в `__tests__` рядом с другими стражами контентного слоя, потому что
 * читает файлы проекта, а не срез (NFR2), и по устройству скана `524288` в
 * тестах разрешён — иначе тест ловил бы сам себя.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../../../../', import.meta.url));

/** Лимит документа в любом написании, которое могло бы появиться в коде. */
const DOCUMENT_LIMIT_LITERAL = /(?:\b524288\b|\b524_288\b)/;

/** Все числа лимитов контракта: каждое обязано жить в `src/protocol/limits.ts`. */
const LIMIT_LITERALS = ['1048576', '921600', '16384', '524288'] as const;

const GENERATED_ASSET = 'assets/editor/editor-web.bundle.ts';

function readProjectFile(path: string): string {
  return readFileSync(`${PROJECT_ROOT}${path}`, 'utf8');
}

function listFiles(relativeDir: string): string[] {
  const files: string[] = [];

  for (const entry of readdirSync(`${PROJECT_ROOT}${relativeDir}`, { withFileTypes: true })) {
    const path = `${relativeDir}/${entry.name}`;

    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      files.push(...listFiles(path));
      continue;
    }

    if (/\.[cm]?[jt]sx?$/.test(entry.name)) files.push(path);
  }

  return files;
}

/** Код без комментариев: строки, начинающиеся с `*`, `//` или `/*`, числа не объявляют. */
function codeLines(source: string): string[] {
  return source.split(/\r?\n/).filter((line) => {
    const trimmed = line.trimStart();

    return !trimmed.startsWith('*') && !trimmed.startsWith('//') && !trimmed.startsWith('/*');
  });
}

function countOccurrences(source: string, needle: string): number {
  return source.split(needle).length - 1;
}

describe('E4-S5 — литерал 524288 живёт только в PROTOCOL_LIMITS (AC4)', () => {
  it('в исходниках `src` он есть только в `src/protocol/limits.ts`', () => {
    const offenders: string[] = [];

    for (const path of listFiles('/src')) {
      if (path.includes('__tests__') || path.includes('.test.')) continue;

      if (DOCUMENT_LIMIT_LITERAL.test(codeLines(readProjectFile(path)).join('\n'))) {
        offenders.push(path.replace(/^\//, ''));
      }
    }

    expect(offenders).toEqual(['src/protocol/limits.ts']);
  });

  it('в `editor-web/` и `src/widgets/` второго лимита документа нет', () => {
    for (const dir of ['/editor-web', '/src/widgets']) {
      for (const path of listFiles(dir)) {
        const code = codeLines(readProjectFile(path)).join('\n');

        expect(DOCUMENT_LIMIT_LITERAL.test(code), path).toBe(false);
        // Имени константы тоже быть не должно: лимит берётся из `PROTOCOL_LIMITS`.
        expect(code.includes('maxEncodedDocumentBytes'), path).toBe(false);
      }
    }
  });

  it('потребители берут PROTOCOL_LIMITS, а не своё число', () => {
    const offenders: string[] = [];

    for (const path of listFiles('/src')) {
      if (path.includes('__tests__') || path.includes('.test.')) continue;
      if (path === '/src/protocol/limits.ts') continue;

      const code = codeLines(readProjectFile(path)).join('\n');

      if (code.includes('maxEncodedDocumentBytes') && !code.includes('PROTOCOL_LIMITS')) {
        offenders.push(path);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('в сгенерированном ассете одно встроенное объявление единственного источника', () => {
    // Ассет лежит вне `src`, поэтому скан выше его не видит: это и есть причина
    // проверять его отдельно, а не «молча исключать».
    expect(GENERATED_ASSET.startsWith('assets/')).toBe(true);

    const asset = readProjectFile(GENERATED_ASSET);
    const marker = '// src/protocol/limits.ts';

    // Один маркер — один встроенный модуль лимитов в бандле.
    expect(countOccurrences(asset, marker)).toBe(1);

    const start = asset.indexOf(marker);
    const end = asset.indexOf('};', start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);

    // Всё объявление лимитов целиком — внутри одного среза ассета.
    const declaration = asset.slice(start, end + 2);
    expect(countOccurrences(declaration, 'maxEncodedDocumentBytes: 524288')).toBe(1);
    // `snapshotChunkBytes` — то же число контракта в том же объекте, не второй лимит.
    expect(countOccurrences(declaration, 'snapshotChunkBytes: 524288')).toBe(1);

    // Ни одного числа лимита за пределами этого объявления в ассете нет.
    for (const literal of LIMIT_LITERALS) {
      expect(countOccurrences(asset, literal), literal).toBe(
        countOccurrences(declaration, literal),
      );
    }

    // И второго объявления имени лимита документа в ассете тоже нет.
    expect(countOccurrences(asset, 'maxEncodedDocumentBytes:')).toBe(
      countOccurrences(declaration, 'maxEncodedDocumentBytes:'),
    );
  });

  it('бюджета по тексту в коде нет: ≈350–390 КиБ — следствие коэффициента (AR5)', () => {
    const offenders: string[] = [];

    for (const path of listFiles('/src')) {
      if (path.includes('__tests__') || path.includes('.test.')) continue;
      if (path.startsWith('/src/test/')) continue;

      const code = codeLines(readProjectFile(path)).join('\n');

      if (/\b(?:TEXT|BODY)_BUDGET\b/.test(code)) offenders.push(path);
      if (/\b(?:350|390)\s*(?:\*\s*1024|КиБ|KiB)/.test(code)) offenders.push(path);
    }

    expect(offenders).toEqual([]);
  });
});
