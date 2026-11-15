/**
 * Границы календаря occurrence (E7-S6, AC1, AC2, AC5, AC7; AD-14, AD-24, AD-40,
 * AD-50, AD-51, AD-52, AD-53).
 *
 * Рендерера в закреплённом стеке нет, поэтому разметка и границы проверяются
 * статически — так же, как экран расписания в E7-S5. Что доказывается сканом, а
 * не обещанием:
 * - все девять `testID` AC7 объявлены одним словарём и используются разметкой;
 * - ни один модуль среза не считает даты: нет `Date.parse`, создания `Date`,
 *   `toISOString`, `occ:v1:` (AD-14, AD-40);
 * - «сегодня» считается ровно одним `Intl.DateTimeFormat`, а не сдвигом через
 *   зону устройства (AC5);
 * - окно пишет через **движок**: в модуле окна стоит вызов
 *   `applyOccurrenceUpsertsInTransaction`, своего SQL и второй записи нет (AR8);
 * - `pages/note-schedule` не импортирует `shared/lib`/`heroui-native`, а
 *   `heroui-native`, hex и `StyleSheet.create` не появляются вне `shared/ui`.
 *
 * Тест живёт в `src/test`, потому что смотрит сразу на срез, страницу и движок:
 * граница нарушается появлением вызова в любом из них.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

const ENTITY = join(PROJECT_ROOT, 'src', 'entities', 'occurrence');
const PAGE = join(PROJECT_ROOT, 'src', 'pages', 'note-schedule');
const SYNC_CHANGES = join(PROJECT_ROOT, 'src', 'shared', 'lib', 'sync', 'changes.ts');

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

/** Продуктовые файлы: тесты — не разметка и не граница. */
function sources(directory: string): string[] {
  return walk(directory).filter(
    (file) =>
      SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension)) &&
      !file.includes('__tests__'),
  );
}

function read(file: string): string {
  return readFileSync(file, 'utf8');
}

/** Спецификаторы импортов файла (статические и динамические). */
function importsOf(source: string): string[] {
  const pattern = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g;
  const specifiers: string[] = [];

  for (const match of source.matchAll(pattern)) {
    const specifier = match[1];
    if (specifier !== undefined) specifiers.push(specifier);
  }

  return specifiers;
}

function projectPath(file: string): string {
  return relative(PROJECT_ROOT, file).replaceAll('\\', '/');
}

const SLICES = [ENTITY, PAGE];

describe('разметка календаря (AC7)', () => {
  it('находит срез и страницу, а не пустоту', () => {
    expect(sources(ENTITY).length).toBeGreaterThanOrEqual(6);
    expect(sources(PAGE).length).toBeGreaterThanOrEqual(3);
  });

  it('объявляет девять testID AC7 одним словарём', () => {
    const dictionary = read(join(PAGE, 'model', 'scheduleScreenState.ts'));

    for (const testID of [
      'occurrence-list',
      'occurrence-row',
      'occurrence-today',
      'occurrence-date',
      'calendar-empty',
      'calendar-no-schedule',
      'calendar-window-from',
      'calendar-window-to',
      'calendar-refresh',
    ]) {
      expect(dictionary, testID).toContain(`'${testID}'`);
    }
  });

  it('берёт идентификаторы из словаря, а не пишет литералы в JSX', () => {
    const page = read(join(PAGE, 'ui', 'NoteSchedulePage.tsx'));

    expect(page).toContain('CALENDAR_SCREEN_TEST_IDS');
    expect(page).toContain('OccurrenceList');

    const literal = /testID=["'{](?:occurrence|calendar)-/;
    const offenders: string[] = [];

    for (const directory of SLICES) {
      for (const file of sources(directory)) {
        if (literal.test(read(file))) offenders.push(projectPath(file));
      }
    }

    expect(offenders).toEqual([]);
  });

  it('передаёт каждый идентификатор списка в разметку', () => {
    const page = read(join(PAGE, 'ui', 'NoteSchedulePage.tsx'));

    for (const key of [
      'list',
      'row',
      'date',
      'today',
      'empty',
      'noSchedule',
      'from',
      'to',
      'refresh',
    ]) {
      expect(page, key).toContain(`CALENDAR_SCREEN_TEST_IDS.${key}`);
    }
  });
});

describe('даты не считаются (AC1, AC4, AC5; AD-14, AD-40)', () => {
  it('не заводит Date, разбор строки и синтез id в срезе и на странице', () => {
    const forbidden = [
      'Date.parse',
      'new Date(',
      'toISOString',
      'occ:v1:',
      'getTimezoneOffset',
      'toLocaleDateString',
      'getDate(',
      'getMonth(',
      'getFullYear(',
    ];
    const offenders: string[] = [];

    for (const directory of SLICES) {
      for (const file of sources(directory)) {
        const source = read(file);

        for (const needle of forbidden) {
          if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('считает «сегодня» ровно одним Intl.DateTimeFormat', () => {
    const source = read(join(ENTITY, 'model', 'seriesToday.ts'));

    // Считаются вызовы конструктора, а не упоминания в комментариях.
    expect(source.match(/new Intl\.DateTimeFormat\(/g)).toHaveLength(1);
    expect(source).toContain('formatToParts');
    expect(source).toContain('timeZone');
  });

  it('читает диапазон строковым BETWEEN, а не сравнением дат', () => {
    const source = read(join(ENTITY, 'model', 'occurrenceRange.ts'));

    expect(source).toContain('local_date');
    expect(source).toContain('BETWEEN');
    expect(source).toContain('ORDER BY');
  });

  it('не тянет календарные библиотеки и WebView', () => {
    const forbidden = [
      'rrule',
      'date-fns',
      'react-native-calendars',
      'react-native-webview',
      'NetInfo',
    ];
    const offenders: string[] = [];

    for (const directory of SLICES) {
      for (const file of sources(directory)) {
        for (const specifier of importsOf(read(file))) {
          for (const needle of forbidden) {
            if (specifier.includes(needle)) offenders.push(`${projectPath(file)}: ${specifier}`);
          }
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});

describe('окно — транспорт, а не второй путь записи (AC2; AD-24, AD-51)', () => {
  it('зовёт транзакционную функцию движка, а не свой SQL', () => {
    const window = read(join(ENTITY, 'model', 'occurrenceWindow.ts'));

    expect(window).toContain('applyOccurrenceUpsertsInTransaction');
    expect(window).toContain('listNoteOccurrences');
    expect(read(SYNC_CHANGES)).toContain('export async function applyOccurrenceUpsertsInTransaction');
  });

  it('не содержит SQL и признаков транзакции в срезе', () => {
    const sql = /\b(SELECT|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/;
    const offenders: string[] = [];

    for (const file of sources(ENTITY)) {
      if (sql.test(read(file))) offenders.push(projectPath(file));
    }

    expect(offenders).toEqual([]);
  });

  it('не занимает второй push/pull и не двигает курсор (AD-30)', () => {
    const offenders: string[] = [];
    const forbidden = [
      'pullPages',
      'createPullRunner',
      'runPush',
      'createPushRunner',
      'pushSyncCommands',
      'pullSyncChanges',
      'writeSyncStateInTransaction',
    ];

    for (const file of sources(ENTITY)) {
      const source = read(file);

      for (const needle of forbidden) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('не отдаёт наружу второй словарь ошибок окна как API экрана', () => {
    const page = read(join(PAGE, 'ui', 'NoteSchedulePage.tsx'));

    expect(page).toContain('useNoteOccurrences');
    expect(page).not.toContain('applyOccurrence');
  });

  it('не логирует контент (AD-39)', () => {
    const offenders: string[] = [];

    for (const directory of SLICES) {
      for (const file of sources(directory)) {
        if (read(file).includes('console.')) offenders.push(projectPath(file));
      }
    }

    expect(offenders).toEqual([]);
  });
});

describe('слои и стили (AC7; AD-50, AD-52, AD-53)', () => {
  it('страница не импортирует движок и кит напрямую', () => {
    const offenders: string[] = [];

    for (const file of sources(PAGE)) {
      for (const specifier of importsOf(read(file))) {
        if (specifier.includes('shared/lib')) offenders.push(`${projectPath(file)}: ${specifier}`);
        if (specifier.includes('heroui-native')) offenders.push(`${projectPath(file)}: ${specifier}`);
        if (specifier.includes('widgets/')) offenders.push(`${projectPath(file)}: ${specifier}`);
        if (specifier.includes('@/entities/occurrence/')) {
          offenders.push(`${projectPath(file)}: ${specifier}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('срез не импортирует другие срезы и верхние слои', () => {
    const offenders: string[] = [];

    for (const file of sources(ENTITY)) {
      for (const specifier of importsOf(read(file))) {
        if (/^@\/(pages|widgets|features|entities)\//.test(specifier)) {
          offenders.push(`${projectPath(file)}: ${specifier}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('ни кит, ни hex, ни StyleSheet.create не появляются вне shared/ui', () => {
    const forbidden = ['heroui-native', 'StyleSheet.create'];
    const hex = /#[0-9a-fA-F]{3,8}\b/;
    const offenders: string[] = [];

    for (const directory of SLICES) {
      for (const file of sources(directory)) {
        const source = read(file);

        for (const needle of forbidden) {
          if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
        }

        if (hex.test(source)) offenders.push(`${projectPath(file)}: hex`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('держит pages и widgets без импортов shared/lib (AD-50)', () => {
    const offenders: string[] = [];

    for (const directory of [join('src', 'pages'), join('src', 'widgets')]) {
      for (const file of walk(join(PROJECT_ROOT, directory))) {
        if (!SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension))) continue;
        if (importsOf(read(file)).some((specifier) => specifier.includes('shared/lib'))) {
          offenders.push(projectPath(file));
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});
