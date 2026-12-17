/**
 * Границы календаря и действий occurrence (E7-S6, E7-S7; AD-14, AD-20, AD-24,
 * AD-40, AD-49, AD-50, AD-51, AD-52, AD-53).
 *
 * Рендерера в закреплённом стеке нет, поэтому разметка и границы проверяются
 * статически — так же, как экран расписания в E7-S5. Что доказывается сканом, а
 * не обещанием:
 * - все девять `testID` E7-S6 и десять `testID` E7-S7 объявлены одним словарём и
 *   используются разметкой;
 * - ни один модуль среза не считает даты: нет `Date.parse`, создания `Date`,
 *   `toISOString`, `occ:v1:` (AD-14, AD-40);
 * - «сегодня» считается ровно одним `Intl.DateTimeFormat`, а не сдвигом через
 *   зону устройства (AC5);
 * - окно пишет через **движок**: в модуле окна стоит вызов
 *   `applyOccurrenceUpsertsInTransaction`, своего SQL и второй записи нет (AR8);
 * - путь overlay не трогает Yjs: в срезах действий и сущности нет `transact`,
 *   `applyUpdate`, `insertUpdate` и `yjs_updates`, а срез действия не импортирует
 *   `yjs` вовсе (AD-20, AD-49);
 * - `pages/note-schedule` не импортирует `shared/lib`/`heroui-native`, срезы
 *   действий не импортируют друг друга и внутренности чужих срезов, а
 *   `heroui-native`, hex и `StyleSheet.create` не появляются вне `shared/ui`;
 * - автодогрузка дат окна (CAP-5) живёт в сущности (`calendarAutoload.ts`): в
 *   странице и модели экрана нет ни запроса, ни проводки догрузки, а сама
 *   догрузка идёт существующим окном и существующей параллельностью.
 *
 * Тест живёт в `src/test`, потому что смотрит сразу на срез, страницу, срезы
 * действий и движок: граница нарушается появлением вызова в любом из них.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

const ENTITY = join(PROJECT_ROOT, 'src', 'entities', 'occurrence');
const PAGE = join(PROJECT_ROOT, 'src', 'pages', 'note-schedule');
const CALENDAR_PAGE = join(PROJECT_ROOT, 'src', 'pages', 'calendar');
const CALENDAR_ROUTE = join(PROJECT_ROOT, 'app', 'calendar.tsx');
const APP_TAB_BAR = join(PROJECT_ROOT, 'src', 'widgets', 'app-tab-bar', 'ui', 'AppTabBar.tsx');
const APP_TAB_BAR_HOST = join(PROJECT_ROOT, 'app', 'providers', 'AppTabBarHost.tsx');
const APP_LAYOUT = join(PROJECT_ROOT, 'app', '_layout.tsx');
const SKIP_FEATURE = join(PROJECT_ROOT, 'src', 'features', 'skip-occurrence');
const TOGGLE_FEATURE = join(PROJECT_ROOT, 'src', 'features', 'toggle-checklist-item');
const SYNC_CHANGES = join(PROJECT_ROOT, 'src', 'shared', 'lib', 'sync', 'changes.ts');
const CHECKLIST_READ = join(
  PROJECT_ROOT,
  'src',
  'shared',
  'lib',
  'content',
  'checklist',
  'read.ts',
);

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

const SLICES = [ENTITY, PAGE, CALENDAR_PAGE, SKIP_FEATURE, TOGGLE_FEATURE];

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

describe('разметка действий и пунктов (E7-S7, AC5)', () => {
  it('объявляет десять testID E7-S7 и шесть новых имён', () => {
    const dictionary = read(join(PAGE, 'model', 'scheduleScreenState.ts'));

    for (const testID of [
      'occurrence-list',
      'occurrence-row',
      'occurrence-skip',
      'occurrence-restore',
      'occurrence-skipped',
      'occurrence-checklist',
      'occurrence-checklist-item',
      'occurrence-unsaved',
      'calendar-empty',
      'calendar-no-schedule',
    ]) {
      expect(dictionary, testID).toContain(`'${testID}'`);
    }
  });

  it('передаёт каждый идентификатор действия в разметку страницы', () => {
    const page = read(join(PAGE, 'ui', 'NoteSchedulePage.tsx'));

    for (const key of [
      'skip',
      'restore',
      'skipped',
      'unsaved',
      'checklist',
      'checklistItem',
      'select',
      'resolve',
    ]) {
      expect(page, key).toContain(`OCCURRENCE_SCREEN_TEST_IDS.${key}`);
    }

    for (const key of ['list', 'row', 'empty', 'noSchedule']) {
      expect(page, key).toContain(`CALENDAR_SCREEN_TEST_IDS.${key}`);
    }
  });

  it('ставит действия срезами, а решения — чистыми функциями', () => {
    const page = read(join(PAGE, 'ui', 'NoteSchedulePage.tsx'));

    for (const needle of [
      'SkipOccurrenceButton',
      'ChecklistItemRow',
      'skipOccurrenceState',
      'toggleChecklistItemState',
    ]) {
      expect(page, needle).toContain(needle);
    }

    // JSX не ветвится по `problem`: решение о тексте и доступности принимают
    // модели, а не разметка (AC5).
    expect(page).not.toMatch(/\bproblemCode\b/);
    expect(page).not.toContain('problem.code');
  });
});

describe('overlay не пишет в Yjs (E7-S7, AC3, AC4; AD-20, AD-49)', () => {
  it('не содержит записи в документ ни в одном срезе', () => {
    const forbidden = [
      'transact(',
      'applyUpdate',
      'insertUpdate',
      'yjs_updates',
      'commitLocalUpdate',
      'getArray<',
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

  it('срезы действий не импортируют Yjs и контентный движок целиком', () => {
    const offenders: string[] = [];

    for (const directory of [SKIP_FEATURE, TOGGLE_FEATURE]) {
      for (const file of sources(directory)) {
        for (const specifier of importsOf(read(file))) {
          if (specifier === 'yjs' || specifier.startsWith('yjs/')) {
            offenders.push(`${projectPath(file)}: ${specifier}`);
          }
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('сущность читает checked документа только парным ридером контентного слоя', () => {
    const view = read(join(ENTITY, 'model', 'occurrenceChecklistView.ts'));

    expect(view).toContain('readChecklistItems');
    expect(view).toContain('readChecklistItemsWithChecked');
    // Оба ридера живут в контентном слое: второй обход `items` в сущности
    // разошёлся бы с проверками схемы.
    expect(read(CHECKLIST_READ)).toContain('export function readChecklistItemsWithChecked');
  });
});

describe('слои срезов действий (E7-S7, AC5; AD-50)', () => {
  it('срезы не импортируют друг друга и верхние слои', () => {
    const offenders: string[] = [];

    for (const directory of [SKIP_FEATURE, TOGGLE_FEATURE]) {
      for (const file of sources(directory)) {
        for (const specifier of importsOf(read(file))) {
          if (/^@\/(pages|widgets|features|app)\//.test(specifier)) {
            offenders.push(`${projectPath(file)}: ${specifier}`);
          }
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('не тянут внутренности entity-срезов в обход публичного API', () => {
    const offenders: string[] = [];

    for (const directory of [SKIP_FEATURE, TOGGLE_FEATURE]) {
      for (const file of sources(directory)) {
        for (const specifier of importsOf(read(file))) {
          if (/^@\/entities\/[^/]+\//.test(specifier)) {
            offenders.push(`${projectPath(file)}: ${specifier}`);
          }
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('страница не импортирует движки и кит, даже с действиями occurrence', () => {
    const offenders: string[] = [];

    for (const file of sources(PAGE)) {
      for (const specifier of importsOf(read(file))) {
        if (specifier.includes('shared/lib')) offenders.push(`${projectPath(file)}: ${specifier}`);
        if (specifier.includes('heroui-native')) {
          offenders.push(`${projectPath(file)}: ${specifier}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('кит, hex и StyleSheet.create не выходят за shared/ui в новых срезах', () => {
    const forbidden = ['heroui-native', 'StyleSheet.create'];
    const hex = /#[0-9a-fA-F]{3,8}\b/;
    const offenders: string[] = [];

    for (const directory of [SKIP_FEATURE, TOGGLE_FEATURE]) {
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
});

/*
 * Календарь — лента из локальной проекции (CAP-1, CAP-2, CAP-3).
 *
 * Экран календаря не имеет права на сеть: ни окна
 * `GET /notes/{id}/occurrences`, ни `pull`/`push`, ни `NetInfo`. Доказывается
 * сканом, потому что рендерера в стеке нет и «сеть не вызывается» иначе осталось
 * бы обещанием: появившийся `createApiClient` или `fetch(` в срезе или на
 * странице роняет тест. Здесь же — контракт навбара: пункт «назад» уходит,
 * пункт «календарь» приходит, а остальные пункты не меняются.
 */
describe('календарь читает только проекцию (CAP-1, CAP-2; AD-24, AD-51)', () => {
  /** Файлы ленты: модель окна, модель ленты, страница и её маршрут. */
  const FEED_FILES = [
    join(ENTITY, 'model', 'calendarWindow.ts'),
    join(ENTITY, 'model', 'calendarDayFeed.ts'),
    join(CALENDAR_PAGE, 'model', 'calendarScreenState.ts'),
    join(CALENDAR_PAGE, 'ui', 'CalendarPage.tsx'),
    CALENDAR_ROUTE,
  ];

  it('файлы ленты существуют и читаются, а не вакуумны', () => {
    for (const file of FEED_FILES) {
      expect(read(file), projectPath(file)).not.toBe('');
    }

    expect(read(join(ENTITY, 'model', 'calendarDayFeed.ts'))).toContain('listCalendarRange');
    expect(read(CALENDAR_PAGE + '/ui/CalendarPage.tsx')).toContain('useCalendarFeed');
  });

  it('loading и error рисуют прежние состояния, а не пустое окно (LOADING_ERROR)', () => {
    const page = read(join(CALENDAR_PAGE, 'ui', 'CalendarPage.tsx'));

    // Скелетоны первой загрузки и отказ с повтором остаются на месте, а пустое
    // состояние приходит только готовым текстом окна: отказ и загрузка не должны
    // маскироваться под «заметок нет».
    expect(page).toContain("view.kind === 'loading'");
    expect(page).toContain('<Skeleton');
    expect(page).toContain('testID={IDS.error}');
    expect(page).toContain('testID={IDS.errorRetry}');
    expect(page).toContain('view.emptyText === null ? null :');
    expect(page).toContain('<EmptyState title={view.emptyText} testID={IDS.emptyState} />');
  });

  it('не делает ни одного сетевого вызова', () => {
    const forbidden = [
      'createApiClient',
      'createFetchTransport',
      'fetch(',
      'XMLHttpRequest',
      'NetInfo',
      'apiOrigin',
      'listNoteOccurrences',
      'createAppOccurrenceWindow',
    ];
    const offenders: string[] = [];

    for (const file of FEED_FILES) {
      const source = read(file);

      for (const needle of forbidden) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('держит догрузку в сущности: сеть есть только там (CAP-5; AD-50)', () => {
    const autoload = join(ENTITY, 'model', 'calendarAutoload.ts');
    const source = read(autoload);

    // Догрузка идёт существующим окном, а параллельность берётся существующая:
    // своего числа и второго запроса не появляется.
    expect(source).toContain('createAppOccurrenceWindow');
    expect(source).toContain('resolveConcurrency');
    expect(source).toContain('createFetchTransport');
    // Список целей — читатель хранилища, а не SQL по месту (AD-24).
    expect(source).not.toMatch(/\b(SELECT|INSERT\s+INTO|DELETE\s+FROM)\b/);

    // Страница сети не касается: проводка догрузки живёт в сущности, а страница
    // только передаёт ей доступ к сессии. Иначе «догрузка в сущности» держалась
    // бы только обещанием.
    expect(read(join(ENTITY, 'model', 'calendarDayFeed.ts'))).toContain(
      'createAppCalendarAutoload',
    );

    for (const file of [
      join(CALENDAR_PAGE, 'ui', 'CalendarPage.tsx'),
      join(CALENDAR_PAGE, 'model', 'calendarScreenState.ts'),
    ]) {
      expect(read(file), projectPath(file)).not.toContain('createAppCalendarAutoload');
    }
  });

  it('растит окно в модели, а страница не считает даты (CAP-3)', () => {
    const page = read(join(CALENDAR_PAGE, 'ui', 'CalendarPage.tsx'));
    const feed = read(join(ENTITY, 'model', 'calendarDayFeed.ts'));
    const window = read(join(ENTITY, 'model', 'calendarWindow.ts'));

    // Рост объявлен в модели окна и в модели ленты: страница только зовёт готовый
    // вызов. Иначе вторая арифметика дат и второй путь загрузки жили бы в разметке.
    expect(page).toContain('IDS.growEarlier');
    expect(page).toContain('IDS.growLater');
    expect(page).toContain('feed.growEarlier');
    expect(page).toContain('feed.growLater');
    expect(page).not.toContain('addDays(');
    expect(page).not.toContain('growCalendarWindow');
    expect(page).not.toContain('calendarSpanDays');

    expect(window).toContain('CALENDAR_WINDOW_GROWTH_DAYS');
    expect(window).toContain('growCalendarWindow');
    expect(window).toContain('calendarSpanDays');
    expect(feed).toContain('growCalendarWindow');
    expect(feed).toContain('calendarSpanDays');

    // Одна догрузка на всю ленту: у открытия, перечитывания и роста общий вызов.
    expect(feed.match(/await runner\.run\(/g)).toHaveLength(1);
  });

  it('не двигает курсор синхронизации и не ставит второй pull/push', () => {
    const forbidden = [
      'pullPages',
      'createPullRunner',
      'runPush',
      'createPushRunner',
      'pushSyncCommands',
      'pullSyncChanges',
      'writeSyncStateInTransaction',
    ];
    const offenders: string[] = [];

    for (const file of FEED_FILES) {
      const source = read(file);

      for (const needle of forbidden) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('не пишет в проекцию: лента только читает', () => {
    const sql = /\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/;
    const writers = [
      'applyOccurrenceUpsertsInTransaction',
      'upsertOccurrence',
      'applyTombstone',
      'withExclusiveTransaction',
    ];
    const offenders: string[] = [];

    for (const file of FEED_FILES) {
      const source = read(file);

      if (sql.test(source)) offenders.push(`${projectPath(file)}: SQL`);

      for (const needle of writers) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('держит «сегодня» и арифметику дат на строках, без `Date`', () => {
    const source = read(join(ENTITY, 'model', 'calendarWindow.ts'));

    // «Сегодня» устройства — один `Intl` **без** опции `timeZone`: зона серии у
    // глобального календаря не спрашивается.
    expect(source.match(/new Intl\.DateTimeFormat\(/g)).toHaveLength(1);
    expect(source).toContain('formatToParts');
    expect(source).not.toContain('timeZone:');
    expect(source).toContain('deviceToday');
  });

  it('тап по строке ведёт на существующий маршрут заметки', () => {
    const page = read(join(CALENDAR_PAGE, 'ui', 'CalendarPage.tsx'));

    // Нового маршрута «заметка на дату» нет: строка открывает `NOTE_ROUTE` с
    // идентификатором заметки из модели ленты.
    expect(page).toContain('NOTE_ROUTE');
    expect(page).toMatch(/router\.push\(\{\s*pathname: NOTE_ROUTE, params: \{ noteId: note\.noteId \}/);
    expect(page).not.toContain('CALENDAR_NOTE_ROUTE');
  });

  it('красит выходной акцентом, а будний день — surface', () => {
    const page = read(join(CALENDAR_PAGE, 'ui', 'CalendarPage.tsx'));

    // Фон полосы: выходной — accent, будни — surface. Подпись дня и «Today»
    // меняют тон вместе с фоном; иначе контраст на акценте не сохранить.
    expect(page).toMatch(/background=\{day\.isWeekend \? 'accent' : 'surface'\}/);
    expect(page).toMatch(
      /variant="hint"\s+tone=\{day\.isWeekend \? 'on-accent' : 'default'\}\s+testID=\{day\.dateTestID\}/,
    );
    expect(page).toMatch(
      /tone=\{day\.isWeekend \? 'on-accent' : 'accent'\}\s+testID=\{IDS\.dayToday\}/,
    );
  });
});

/*
 * Навбар: «назад» уходит, «календарь» приходит (CAP-1).
 *
 * Пункт объявлен один раз в виджете и один раз в хосте — оба места проверяются по
 * исходникам: без этого «кнопка ведёт на календарь» держалось бы только
 * обещанием, а забытый `onBack` оставил бы вторую кнопку выхода.
 */
describe('пункт «календарь» в нижнем навбаре (CAP-1)', () => {
  it('бар объявляет пункт календаря и не объявляет «назад»', () => {
    const bar = read(APP_TAB_BAR);

    expect(bar).toContain('COPY.calendar.tab');
    expect(bar).toContain('calendar-outline');
    expect(bar).toContain('testIDs?.calendar');
    expect(bar).not.toContain('arrow-back');
    expect(bar).not.toContain('canGoBack');
    expect(bar).not.toContain('onBack');
    expect(bar).not.toContain('testIDs?.back');
  });

  it('остальные пункты бара не изменились', () => {
    const bar = read(APP_TAB_BAR);

    for (const needle of [
      'COPY.workspaces.title',
      'COPY.notes.trashTitle',
      'COPY.common.menu',
      'COPY.common.create',
      'testIDs?.workspaces',
      'testIDs?.trash',
      'testIDs?.create',
    ]) {
      expect(bar, needle).toContain(needle);
    }
  });

  it('хост бара ведёт на календарь и больше не умеет «назад»', () => {
    const host = read(APP_TAB_BAR_HOST);

    expect(host).toContain('notes-calendar-open');
    // Пункт ведёт на календарь, а на своём экране — назад к заметкам: как у
    // корзины, иначе повторные нажатия строили бы стек одинаковых экранов.
    expect(host).toContain('inCalendar ? ROUTES.notes : ROUTES.calendar');
    expect(host).toContain('calendarActive');
    expect(host).not.toContain('canGoBack');
    expect(host).not.toContain('router.back');
    expect(host).not.toContain('onBack');
  });

  it('маршрут календаря объявлен в защищённой группе', () => {
    expect(read(CALENDAR_ROUTE)).toContain('CalendarPage');

    const layout = read(APP_LAYOUT);
    const protectedStart = layout.indexOf('<Stack.Protected guard={!needsSignIn}>');
    const protectedEnd = layout.indexOf('</Stack.Protected>', protectedStart);

    expect(protectedStart).toBeGreaterThan(-1);

    const block = layout.slice(protectedStart, protectedEnd);
    expect(block).toContain('name="calendar"');
  });
});

/*
 * Верх календаря и расписания — общая шапка (CAP-1, CAP-2).
 *
 * До этой стори календарь рисовал заголовок внутри прокрутки и не имел своей
 * стрелки, а расписание — ряд «back + Schedule» с отдельным `testID`. Второй верх
 * и второй «назад» после перевода не должны вернуться молча.
 */
describe('общая шапка календаря и расписания (CAP-1, CAP-2)', () => {
  it('календарь: шапка вне прокрутки и «назад» с fallback в области', () => {
    const page = read(join(CALENDAR_PAGE, 'ui', 'CalendarPage.tsx'));

    expect(page).toContain('<PageHeader');
    expect(page).toContain('title={view.title}');
    expect(page).toContain('onBack={goBack}');
    expect(page).toContain('usePageBack({ fallback: ROUTES.workspaces })');

    // Прежний заголовок жил внутри `ScrollView`, а «назад» не было вовсе:
    // ни того, ни другого после перевода нет.
    expect(page).not.toMatch(/<Text variant="title">\{view\.title\}/);
    expect(page).not.toContain('router.back()');
  });

  it('расписание: шапка вместо ряда «back + Schedule», «назад» ведёт в заметку', () => {
    const page = read(join(PAGE, 'ui', 'NoteSchedulePage.tsx'));
    const dictionary = read(join(PAGE, 'model', 'scheduleScreenState.ts'));

    expect(page).toContain('<PageHeader');
    expect(page).toContain('title={COPY.schedule.screen.title}');
    expect(page).toContain('onBack={goBack}');
    expect(page).toContain('usePageBack({ fallback: noteFallback })');
    expect(page).toContain('pathname: NOTE_ROUTE');

    // Прежний `note-schedule-back` заменён `page-header-back` явно: ни в
    // странице, ни в словаре его больше нет.
    expect(page).not.toContain('SCHEDULE_SCREEN_TEST_IDS.back');
    expect(dictionary).not.toContain("'note-schedule-back'");
    expect(page).not.toContain('router.back()');
  });
});

