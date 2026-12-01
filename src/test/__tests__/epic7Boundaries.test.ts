/**
 * Границы эпика E7 (E7-S8, AC5; AD-14, AD-34, AD-39, AD-40, AD-44, AD-50).
 *
 * Что доказывается сканом, а не обещанием:
 * - **`occ:v1:` живёт только в тестах.** Ни одного места в продуктовом коде, где
 *   клиент строит серверный идентификатор occurrence (AD-14): формула — серверная,
 *   и её появление в `src` было бы вторым источником правды;
 * - **даты не разбираются в путях `localDate`.** В модулях, которые читают и пишут
 *   `localDate`/`startDate`, нет `Date.parse`, `new Date(`, `toISOString` и
 *   `toLocaleDateString`: `localDate` — строка, а не инстант (AD-14, AD-40);
 * - **календарных библиотек нет** ни в `package.json`, ни в импортах продуктовых
 *   файлов: зависимость, посчитавшая дату за сервер, разошлась бы с ним молча;
 * - **слои держатся:** `pages`/`widgets` не импортируют `shared/lib`, а
 *   `heroui-native`, `StyleSheet.create` и hex не выходят за `shared/ui` (AD-50);
 * - **сквозной сценарий идёт движком:** в `src/test/epic7` есть
 *   `createSyncSession`/`createPushRunner`/`createPullRunner` и нет прямых
 *   `pushSyncCommands`/`pullSyncChanges` — иначе «порядок AD-30» доказывал бы
 *   тест, который сам его и собрал;
 * - **`measurements.md` дополнен, а не переписан:** § `[E7]` стоит перед § `E4`, а
 *   все прежние разделы на месте (AC3; числовое доказательство — `git diff
 *   --numstat`, здесь — структурное).
 *
 * Тест живёт в `src/test`, потому что смотрит сразу на движок, слои, конфиг и
 * документы замера: граница нарушается появлением вызова в любом из них.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_ROOT = join(PROJECT_ROOT, 'src');
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

/** Файл теста: `__tests__` или `src/test` — там серверные id разрешены. */
function isTestFile(file: string): boolean {
  const path = relative(SOURCE_ROOT, file).replaceAll('\\', '/');

  return path.includes('__tests__') || path.startsWith('test/');
}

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

function read(file: string): string {
  return readFileSync(file, 'utf8');
}

function projectPath(file: string): string {
  return relative(PROJECT_ROOT, file).replaceAll('\\', '/');
}

/** Продуктовые файлы `src`: без тестов и без инфраструктуры тестов. */
function productionSources(): string[] {
  return walk(SOURCE_ROOT).filter(
    (file) => SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension)) && !isTestFile(file),
  );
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

/** Модули, через которые проходят `localDate`, `startDate` и окно (AD-14, AD-40). */
const DATE_PATHS = [
  'shared/lib/sync/changes.ts',
  'shared/lib/sync/occurrences.ts',
  'shared/lib/sync/schedules.ts',
  'shared/lib/sync/pull.ts',
  'shared/lib/storage/repositories/schedulesRepository.ts',
  'shared/lib/storage/repositories/occurrencesRepository.ts',
  'entities/occurrence/model/occurrenceRange.ts',
  'entities/occurrence/model/occurrenceListState.ts',
  'entities/occurrence/model/occurrenceWindow.ts',
  'entities/occurrence/model/useNoteOccurrences.ts',
  'entities/occurrence/model/calendarAutoload.ts',
  'entities/occurrence/model/calendarWindow.ts',
  'entities/schedule/model/recurrenceForm.ts',
  'entities/schedule/model/scheduleState.ts',
].map((path) => join(SOURCE_ROOT, path));

describe('E7: даты и id occurrence — серверные (AD-14, AD-40)', () => {
  it('держит `occ:v1:` только в тестах', () => {
    const sources = productionSources();

    // Страж не имеет права пройти вхолостую: пустой список ничего не докажет.
    expect(sources.length).toBeGreaterThan(100);
    expect(sources).toContain(join(SOURCE_ROOT, 'shared', 'lib', 'storage', 'index.ts'));

    const offenders = sources.filter((file) => read(file).includes('occ:v1:'));

    expect(offenders.map(projectPath)).toEqual([]);
  });

  it('не разбирает и не форматирует даты в путях `localDate`', () => {
    // Анти-вакуум: все заявленные модули существуют и читаются.
    for (const file of DATE_PATHS) {
      expect(read(file).length).toBeGreaterThan(0);
    }

    const forbidden = ['Date.parse', 'new Date(', 'toISOString', 'toLocaleDateString'];
    const offenders: string[] = [];

    for (const file of DATE_PATHS) {
      const source = read(file);

      for (const needle of forbidden) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('не тянет календарные библиотеки ни в конфиг, ни в импорты', () => {
    const packages = JSON.parse(read(join(PROJECT_ROOT, 'package.json'))) as {
      readonly dependencies?: Readonly<Record<string, string>>;
      readonly devDependencies?: Readonly<Record<string, string>>;
    };
    const names = Object.keys({ ...packages.dependencies, ...packages.devDependencies });
    const calendar = names.filter((name) =>
      /rrule|date-fns|calendar|datetimepicker/.test(name),
    );

    expect(calendar).toEqual([]);

    const offenders: string[] = [];

    for (const file of productionSources()) {
      for (const specifier of importsOf(read(file))) {
        if (/rrule|date-fns|react-native-calendars|datetimepicker/.test(specifier)) {
          offenders.push(`${projectPath(file)}: ${specifier}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});

describe('E7: слои и стили (AD-50)', () => {
  it('держит `pages` и `widgets` без импортов `shared/lib`', () => {
    const offenders: string[] = [];

    for (const directory of [join(SOURCE_ROOT, 'pages'), join(SOURCE_ROOT, 'widgets')]) {
      for (const file of walk(directory)) {
        if (!SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension))) continue;

        for (const specifier of importsOf(read(file))) {
          if (specifier.includes('shared/lib')) offenders.push(`${projectPath(file)}: ${specifier}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('не выпускает кит, `StyleSheet.create` и hex за `shared/ui`', () => {
    const hex = /#[0-9a-fA-F]{3,8}\b/;
    const offenders: string[] = [];
    const sources = productionSources();

    // Анти-вакуум: обход обязан найти продуктовые файлы, иначе скан ничего не значит.
    expect(sources.length).toBeGreaterThan(100);

    for (const file of sources) {
      const path = relative(SOURCE_ROOT, file).replaceAll('\\', '/');

      if (path.startsWith('shared/ui/') || path.startsWith('config/')) continue;

      const source = read(file);

      if (source.includes('heroui-native')) offenders.push(`${projectPath(file)}: heroui-native`);
      if (source.includes('StyleSheet.create')) {
        offenders.push(`${projectPath(file)}: StyleSheet.create`);
      }
      if (hex.test(source)) offenders.push(`${projectPath(file)}: hex`);
    }

    expect(offenders).toEqual([]);
  });
});

describe('E7: сквозной сценарий идёт движком, а не вокруг него (AD-30, AD-34)', () => {
  const EPIC_TEST_DIR = join(SOURCE_ROOT, 'test', 'epic7');

  it('собирает сессию существующим оркестратором', () => {
    const support = read(join(EPIC_TEST_DIR, 'support.ts'));

    for (const needle of [
      'createSyncSession',
      'createPushRunner',
      'createPullRunner',
      'compactWithDurableStateVector',
      'applyOccurrenceUpsertsInTransaction',
    ]) {
      expect(support, needle).toContain(needle);
    }

    // Второго пути нет: ни прямого HTTP, ни своей транзакции страницы.
    for (const forbidden of ['pushSyncCommands', 'pullSyncChanges', 'classifyPage', 'applyPageInTransaction']) {
      expect(support, forbidden).not.toContain(forbidden);
    }
  });

  it('не подменяет порядок AD-30 в самом тесте', () => {
    const test = read(join(EPIC_TEST_DIR, 'endToEnd.test.ts'));

    expect(test).toContain('SYNC_SESSION_PHASES');
    expect(test).toContain('duplicate');
    expect(test).not.toContain('withExclusiveTransaction');
  });

  it('печатает числа одной строкой `[E7]` без контента (AD-39)', () => {
    const test = read(join(EPIC_TEST_DIR, 'endToEnd.test.ts'));

    expect(test).toContain('[E7]');
    expect(test).toContain('process.stdout.write');
    // Ни консольного лога как «отчёта», ни base64 в выводе.
    expect(test).not.toContain('console.');
    expect(test).not.toContain('toString(\'base64\')');
  });
});

describe('E7: замер дополнен, а не переписан (AC3)', () => {
  const MEASUREMENTS = join(PROJECT_ROOT, '_bmad-output', 'implementation-artifacts', 'measurements.md');

  it('ставит § E7 перед § E4 и сохраняет прежние разделы', () => {
    const measurements = readFileSync(MEASUREMENTS, 'utf8');
    const e7 = measurements.indexOf('## E7 —');
    const e6 = measurements.indexOf('## E6 —');
    const e4 = measurements.indexOf('## E4 —');

    expect(e7).toBeGreaterThan(0);
    expect(e6).toBeGreaterThan(0);
    expect(e4).toBeGreaterThan(0);

    // Порядок как у § `[Q1]` и § `[E6]`: новый раздел читает § `E4` как «до».
    expect(e7).toBeGreaterThan(e6);
    expect(e7).toBeLessThan(e4);

    for (const heading of [
      '## Q1 —',
      '## E6 —',
      '## E4 —',
      '## E4-S1 —',
      '## E4-S2 —',
      '## E4-S3 —',
      '## E4-S5 —',
      '## G.1 —',
      '## S3.4 —',
    ]) {
      expect(measurements, heading).toContain(heading);
    }
  });
});
