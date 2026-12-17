/**
 * Границы экрана расписания (E7-S5, AC1, AC2, AC5, AC6; AD-14, AD-40, AD-50, AD-52,
 * AD-53).
 *
 * Рендерера в закреплённом стеке нет, поэтому разметка и границы проверяются
 * статически — так же, как лист конфликта в E6-S6 и экран списка в E6-S8. Что
 * доказывается сканом, а не обещанием:
 * - все 14 `testID` AC5 объявлены одним словарём и используются в разметке;
 * - ни один модуль трёх срезов не вычисляет даты: нет `Date.parse`, `new Date(`,
 *   `toISOString` и нет `occ:v1:` (AD-14, AD-40);
 * - нет календарных библиотек (`rrule`, `date-fns`, `react-native-calendars`) —
 *   новых зависимостей в стеке не появляется (AD-53);
 * - `pages/note-schedule` не импортирует `shared/lib` и `heroui-native`, а
 *   `heroui-native`, hex и `StyleSheet.create` не появляются вне `shared/ui`
 *   (AD-50, AD-52, AD-53);
 * - маршрут `note/[noteId]` не переименован, новый экран объявлен в той же
 *   группе `Stack.Protected guard={!needsSignIn}` (AC6);
 * - Steiger-исключение точечное, а `local/pages-no-shared-lib` не ослаблен.
 *
 * Тест живёт в `src/test`, потому что смотрит сразу на срезы, страницу
 * открытой заметки и маршруты: граница нарушается появлением импорта в любом из
 * них.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

const ENTITY = join(PROJECT_ROOT, 'src', 'entities', 'schedule');
const FEATURE = join(PROJECT_ROOT, 'src', 'features', 'edit-schedule');
const PAGE = join(PROJECT_ROOT, 'src', 'pages', 'note-schedule');

const LAYOUT = join(PROJECT_ROOT, 'app', '_layout.tsx');
const NOTE_ROUTE = join(PROJECT_ROOT, 'app', 'note', '[noteId].tsx');
const SCHEDULE_ROUTE = join(PROJECT_ROOT, 'app', 'note', '[noteId]', 'schedule.tsx');
const NOTE_VIEW_PAGE = join(PROJECT_ROOT, 'src', 'pages', 'note-view', 'ui', 'NoteViewPage.tsx');
const STEIGER_CONFIG = join(PROJECT_ROOT, 'steiger.config.ts');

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

/** Продуктовые файлы среза: тесты не являются разметкой и не считаются границей. */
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

const SLICES = [ENTITY, FEATURE, PAGE];

describe('разметка экрана (AC5)', () => {
  it('находит все три среза и страницу открытой заметки', () => {
    // Скан не вакуумный: без файлов проверки ниже прошли бы на пустоте.
    expect(sources(ENTITY).length).toBeGreaterThanOrEqual(4);
    expect(sources(FEATURE).length).toBeGreaterThanOrEqual(4);
    expect(sources(PAGE).length).toBeGreaterThanOrEqual(2);
    expect(read(NOTE_VIEW_PAGE).length).toBeGreaterThan(0);
  });

  it('объявляет 14 testID AC5 одним словарём', () => {
    const dictionary = read(join(PAGE, 'model', 'scheduleScreenState.ts'));

    for (const testID of [
      'note-schedule-open',
      'schedule-summary',
      'schedule-create',
      'schedule-edit',
      'schedule-delete',
      'schedule-start-date',
      'schedule-timezone',
      'schedule-save',
      'schedule-error',
      'schedule-unsaved',
    ]) {
      expect(dictionary, testID).toContain(`'${testID}'`);
    }

    const fields = read(join(FEATURE, 'ui', 'RecurrenceFields.tsx'));

    for (const testID of [
      'recurrence-frequency',
      'recurrence-interval',
      'recurrence-weekdays',
      'recurrence-end',
    ]) {
      expect(fields, testID).toContain(`'${testID}'`);
    }
  });

  it('берёт идентификаторы из словарей, а не пишет литералы в JSX', () => {
    const page = read(join(PAGE, 'ui', 'NoteSchedulePage.tsx'));

    expect(page).toContain('SCHEDULE_SCREEN_TEST_IDS');
    expect(page).not.toContain("testID={'schedule-");
    expect(page).not.toContain('testID="schedule-');

    const fields = read(join(FEATURE, 'ui', 'RecurrenceFields.tsx'));

    expect(fields).toContain('RECURRENCE_FIELD_TEST_IDS');
    expect(fields).not.toContain('testID="recurrence-');

    // То же — на всех продуктовых файлах трёх срезов: литерал `testID` в JSX
    // разошёлся бы со словарём, который проверяет AC5.
    const literal = /testID=["'{](?:schedule|recurrence)-/;
    const offenders: string[] = [];

    for (const directory of SLICES) {
      for (const file of sources(directory)) {
        if (literal.test(read(file))) offenders.push(projectPath(file));
      }
    }

    expect(offenders).toEqual([]);
  });

  it('показывает сводку подтверждённого расписания из поля testID', () => {
    const summary = read(join(ENTITY, 'ui', 'ScheduleSummary.tsx'));

    expect(summary).toContain('testID={testID}');
    expect(read(join(PAGE, 'ui', 'NoteSchedulePage.tsx'))).toContain('SCHEDULE_SCREEN_TEST_IDS.summary');
  });

  it('ставит переход на расписание в открытой заметке', () => {
    const page = read(NOTE_VIEW_PAGE);

    expect(page).toContain('note-schedule-open');
    // Адрес берётся из реестра маршрутов (`shared/config`), а не литералом:
    // литерал пережил бы переименование файла маршрута.
    expect(page).toContain('pathname: NOTE_SCHEDULE_ROUTE');
  });
});

describe('даты не считаются (AC1, AC2; AD-14, AD-40)', () => {
  it('не заводит Date, Date.parse и toISOString в трёх срезах', () => {
    const forbidden = ['Date.parse', 'new Date(', 'toISOString', 'occ:v1:'];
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

  it('не тянет календарные библиотеки и WebView', () => {
    const forbidden = ['rrule', 'date-fns', 'react-native-calendars', 'react-native-webview'];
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

  it('не логирует контент и не пишет в консоль (AD-39)', () => {
    const offenders: string[] = [];

    for (const directory of SLICES) {
      for (const file of sources(directory)) {
        const source = read(file);

        if (source.includes('console.')) offenders.push(projectPath(file));
      }
    }

    expect(offenders).toEqual([]);
  });
});

describe('слои и стили (AC5; AD-50, AD-52, AD-53)', () => {
  it('страница не импортирует движок, кит и чужие слои напрямую', () => {
    const offenders: string[] = [];

    for (const file of sources(PAGE)) {
      for (const specifier of importsOf(read(file))) {
        if (specifier.includes('shared/lib')) offenders.push(`${projectPath(file)}: ${specifier}`);
        if (specifier.includes('heroui-native')) offenders.push(`${projectPath(file)}: ${specifier}`);
        if (specifier.includes('widgets/')) offenders.push(`${projectPath(file)}: ${specifier}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('страница берёт действия и поля из публичного API срезов', () => {
    const page = read(join(PAGE, 'ui', 'NoteSchedulePage.tsx'));
    const specifiers = importsOf(page);
    const featureImports = specifiers.filter((specifier) => specifier.includes('features/'));

    // E7-S7 добавил два действия пользователя (пропуск даты и отметка пункта), и
    // страница композирует их так же, как `edit-schedule` (AD-50): ровно один
    // срез на жест, без импорта движка и без чтения outbox со страницы.
    expect(featureImports).toEqual([
      '@/features/edit-schedule',
      '@/features/skip-occurrence',
      '@/features/toggle-checklist-item',
    ]);
    expect(specifiers).toContain('@/entities/schedule');
    expect(specifiers).toContain('@/entities/occurrence');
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

  it('не отдаёт наружу внутренние пути срезов', () => {
    const specifiers = [...importsOf(read(join(PAGE, 'ui', 'NoteSchedulePage.tsx')))];

    expect(
      specifiers.filter(
        (specifier) =>
          /^@\/(entities|features)\/[^/]+$/.test(specifier) === false &&
          (specifier.startsWith('@/entities/') || specifier.startsWith('@/features/')),
      ),
    ).toEqual([]);
  });
});

describe('маршрут (AC6)', () => {
  it('сохраняет имя маршрута заметки и объявляет новый экран', () => {
    const layout = read(LAYOUT);

    expect(layout).toContain('<Stack.Screen name="note/[noteId]" />');
    expect(layout).toContain('<Stack.Screen name="note/[noteId]/schedule" />');
    // Оба объявления — внутри защищённой группы `!needsSignIn` (AD-36).
    expect(layout).toContain('guard={!needsSignIn}');
    expect(layout.indexOf('<Stack.Screen name="note/[noteId]" />')).toBeGreaterThan(
      layout.indexOf('guard={!needsSignIn}'),
    );
    expect(layout.indexOf('<Stack.Screen name="note/[noteId]/schedule" />')).toBeLessThan(
      layout.indexOf('<Stack.Screen name="dev-seed" />'),
    );
  });

  it('не переименовывает файл заметки и добавляет вложенный маршрут', () => {
    expect(read(NOTE_ROUTE)).toContain('NoteViewPage');
    expect(read(SCHEDULE_ROUTE)).toContain('NoteSchedulePage');
    // Файл `index.tsx` в каталоге заметки сделал бы имя экрана
    // `note/[noteId]/index` и сломал бы объявление `Stack.Screen` выше.
    expect(walk(join(PROJECT_ROOT, 'app', 'note')).map(projectPath).sort()).toEqual([
      'app/note/[noteId].tsx',
      'app/note/[noteId]/schedule.tsx',
    ]);
  });

  it('экран не вводит deep links и сетевых переходов', () => {
    const route = read(SCHEDULE_ROUTE);

    expect(route).not.toContain('Linking');
    expect(route).not.toContain('openURL');
  });
});

describe('Steiger: исключение точечное (AC5)', () => {
  it('снимает `insignificant-slice` для трёх срезов, а не для слоёв', () => {
    const config = read(STEIGER_CONFIG);

    expect(config).toContain("'src/entities/schedule/**'");
    expect(config).toContain("'src/features/edit-schedule/**'");
    expect(config).toContain("'src/pages/note-schedule/**'");
    expect(config).not.toContain("files: ['src/entities/**']");
    expect(config).not.toContain("files: ['src/features/**']");
    expect(config).not.toContain("files: ['src/pages/**']");
  });

  it('не ослабляет правило «pages не импортируют shared/lib»', () => {
    const config = read(STEIGER_CONFIG);

    expect(config).toContain("'local/pages-no-shared-lib': 'error'");
  });
});

describe('E11-S5: расписание под правом и без завершения сессии', () => {
  it('reads the active edit context and has no own Edit/session-finish action', () => {
    const page = read(join(PAGE, 'ui', 'NoteSchedulePage.tsx'));
    const viewModel = read(join(PAGE, 'model', 'scheduleScreenState.ts'));

    expect(page).toContain('useNoteEditContext');
    expect(page).toContain('sessionEditable');
    expect(page).not.toContain('note-view-edit');
    expect(page).not.toContain('finishEdit(');
    expect(viewModel).toContain('sessionEditable');
  });
});