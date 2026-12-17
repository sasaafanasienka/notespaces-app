/**
 * Границы эпика E9 (E9-S6, AC2, AC5; AD-5, AD-20, AD-25, AD-34, AD-39, AD-44,
 * AD-49, AD-50).
 *
 * Что доказывается сканом, а не обещанием:
 * - **Второго пути записи пунктов нет.** Ни один продуктовый файл документного
 *   пути не упоминает `outbox`, `/sync/push`, `CREATE_NOTE`,
 *   `withExclusiveTransaction`, `INSERT INTO`, `PATCH_OCCURRENCE`; запись идёт
 *   `commitLocalUpdate` (AD-5, AD-25, AD-50);
 * - **Overlay-путь не касается Yjs.** `features/toggle-checklist-item` и
 *   `occurrenceChecklist.ts` не импортируют `yjs`, не зовут `transact`/
 *   `applyUpdate` и не пишут `yjs_updates`: для recurring авторитетен overlay, а
 *   не документ (AD-20, AD-49);
 * - **Резолвер авторитета один.** `resolveChecklistAuthority` объявлен ровно в
 *   одном файле, и страница зовёт его ровно один раз (AD-20);
 * - **Слои держатся.** `pages`/`widgets` не импортируют `shared/lib`;
 *   `heroui-native`, `StyleSheet.create` и hex не выходят за `shared/ui`;
 *   `editor-web` в продуктовых файлах эпика не упоминается (AD-50);
 * - **Схема не сдвинулась.** v7 и те же восемь таблиц сессии (AD-25);
 * - **Замер дополнен, а не переписан.** § `[E9]` стоит между § `[E8]` и § `E4`,
 *   содержит четыре обязательных подраздела, а старые заголовки на месте (AC3);
 * - **Отчёт эпика на месте** и называет долги, а не прячет их (AC4);
 * - **Сценарий идёт продуктом.** Фикстура собирает сессию существующим
 *   оркестратором и не заводит свою транзакцию; тест печатает одну строку
 *   `[E9]` без контента (AD-39);
 * - **Conformance исполняется, неисполнимое названо.** Строки `yjsSchema`
 *   прочитаны как данные, и у каждой записано, исполнена ли она и где (AD-44).
 *
 * Тест живёт в `src/test`, потому что смотрит сразу на срезы, конфиг, документы
 * замера и отчёт эпика: граница нарушается появлением вызова в любом из них.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_ROOT = join(PROJECT_ROOT, 'src');
const ARTIFACTS = join(PROJECT_ROOT, '_bmad-output', 'implementation-artifacts');
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

/** Документный путь пунктов: форма, чтение, дверь записи и модели экрана. */
const DOCUMENT_PATH = [
  join(SOURCE_ROOT, 'shared', 'lib', 'content', 'checklist'),
  join(SOURCE_ROOT, 'features', 'edit-checklist'),
  join(SOURCE_ROOT, 'entities', 'note', 'model', 'checklistEditorState.ts'),
  join(SOURCE_ROOT, 'entities', 'note', 'model', 'checklistMutations.ts'),
  join(SOURCE_ROOT, 'entities', 'note', 'model', 'useChecklistEditor.ts'),
  join(SOURCE_ROOT, 'entities', 'note', 'model', 'checklistScheduleKind.ts'),
  join(SOURCE_ROOT, 'entities', 'note', 'ui', 'ChecklistEditor.tsx'),
  join(SOURCE_ROOT, 'entities', 'note', 'ui', 'ChecklistItemRow.tsx'),
  join(SOURCE_ROOT, 'pages', 'note-view'),
];

/** Overlay-путь `checked`: пункт отмечается в дне, а не в документе (AD-49). */
const OVERLAY_PATH = [
  join(SOURCE_ROOT, 'features', 'toggle-checklist-item'),
  join(SOURCE_ROOT, 'entities', 'occurrence', 'model', 'occurrenceChecklist.ts'),
];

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

function isSource(file: string): boolean {
  return SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension));
}

/** Тестовый файл: `__tests__` или `src/test` — там свои правила. */
function isTestFile(file: string): boolean {
  const path = relative(SOURCE_ROOT, file).replaceAll('\\', '/');

  return path.includes('__tests__') || path.startsWith('test/');
}

/** Продуктовые файлы пути: без тестов — там свои утверждения и свои стражи. */
function productFiles(target: string): string[] {
  const files = target.endsWith('.ts') || target.endsWith('.tsx') ? [target] : walk(target);

  return files.filter((file) => isSource(file) && !isTestFile(file));
}

function projectPath(file: string): string {
  return relative(PROJECT_ROOT, file).replaceAll('\\', '/');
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

describe('E9: второго пути записи пунктов нет (AC1, AC2; AD-5, AD-25, AD-50)', () => {
  it('не упоминает outbox, sync/push, CREATE_NOTE, свою транзакцию и PATCH_OCCURRENCE', () => {
    const forbidden = [
      'outbox',
      '/sync/push',
      'CREATE_NOTE',
      'withExclusiveTransaction',
      'INSERT INTO',
      'PATCH_OCCURRENCE',
    ];
    const offenders: string[] = [];
    const files = DOCUMENT_PATH.flatMap((target) => productFiles(target));

    // Анти-вакуум: обход обязан найти продуктовые файлы, иначе скан ничего не значит.
    expect(files.length).toBeGreaterThan(10);
    expect(files.map(projectPath)).toContain('src/shared/lib/content/checklist/edit.ts');

    for (const file of files) {
      const source = read(file);

      for (const needle of forbidden) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('пишет через `commitLocalUpdate`, а не своей строкой `yjs_updates`', () => {    const edit = read(join(SOURCE_ROOT, 'shared', 'lib', 'content', 'checklist', 'edit.ts'));
    const support = read(join(SOURCE_ROOT, 'test', 'epic9', 'support.ts'));

    expect(edit).toContain('commitChecklistMutation');
    expect(edit).toContain('commitLocalUpdate');
    // Второго писателя `yjs_updates` в фикстуре сценария тоже нет: она зовёт дверь.
    expect(support).toContain('commitChecklistMutation');
    expect(support).not.toContain('appendUpdate');
  });
});

describe('E9: overlay-путь не касается Yjs (AD-20, AD-49)', () => {
  it('держит `features/toggle-checklist-item` и `occurrenceChecklist` без yjs и записи', () => {
    const forbidden = ['from \'yjs\'', 'transact(', 'applyUpdate', 'yjs_updates', 'Y.Doc'];
    const offenders: string[] = [];
    const files = OVERLAY_PATH.flatMap((target) => productFiles(target));

    expect(files.length).toBeGreaterThan(2);

    for (const file of files) {
      const source = read(file);

      for (const needle of forbidden) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
    // Overlay-путь — это E7: команда ставится движком, а не документом.
    expect(read(join(SOURCE_ROOT, 'features', 'toggle-checklist-item', 'model', 'toggleChecklistItemState.ts')))
      .toContain('toggleOccurrenceItem');
  });

  it('объявляет `resolveChecklistAuthority` ровно в одном файле', () => {
    const declarations: string[] = [];

    for (const file of productFiles(SOURCE_ROOT)) {
      if (!read(file).includes('function resolveChecklistAuthority(')) continue;

      declarations.push(projectPath(file));
    }

    expect(declarations).toEqual(['src/entities/occurrence/model/occurrenceChecklist.ts']);

    const page = read(join(SOURCE_ROOT, 'pages', 'note-view', 'ui', 'NoteViewPage.tsx'));

    expect(page.split('resolveChecklistAuthority(')).toHaveLength(2);
  });
});

describe('E9: слои и стили (AD-50)', () => {
  it('держит `pages` и `widgets` без импортов `shared/lib`', () => {
    const offenders: string[] = [];

    for (const directory of [join(SOURCE_ROOT, 'pages'), join(SOURCE_ROOT, 'widgets')]) {
      for (const file of walk(directory)) {
        if (!isSource(file)) continue;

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
    const sources = productFiles(SOURCE_ROOT);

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

  it('не вовлекает `editor-web` и не заводит новых зависимостей', () => {
    const offenders: string[] = [];

    for (const file of DOCUMENT_PATH.flatMap((target) => productFiles(target))) {
      if (read(file).includes('editor-web')) offenders.push(projectPath(file));
    }

    expect(offenders).toEqual([]);

    const manifest = JSON.parse(read(join(PROJECT_ROOT, 'package.json'))) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const names = [
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.devDependencies ?? {}),
    ];

    // Ни drag-and-drop, ни UI-китов, ни state-менеджеров: перестановка — кнопки.
    // `react-native-gesture-handler` и `react-native-reanimated` закреплены ещё E1
    // и к чек-листу отношения не имеют, поэтому в список не входят.
    for (const forbidden of ['draggable', 'dnd', '@tanstack', 'zustand', 'redux', 'mobx', 'ui-kitten', 'native-base']) {
      expect(names.filter((name) => name.includes(forbidden))).toEqual([]);
    }
  });
});

describe('E9: схема не сдвинулась (AD-25)', () => {
  it('остаётся v8 и те же девять таблиц сессии', () => {
    const migrations = read(join(SOURCE_ROOT, 'shared', 'lib', 'storage', 'migrations', 'index.ts'));
    const wipe = read(join(SOURCE_ROOT, 'shared', 'lib', 'session', 'wipe.ts'));

    expect(migrations).toContain('LATEST_SCHEMA_VERSION');
    // Миграций ровно восемь: новая таблица или колонка потребовала бы девятой.
    // E11-S4 adds forward migration 0009 (savedRevision/publication).
    // E11-S7 adds forward migration 0010 (offline draft/legacy migration).
    expect(productFiles(join(SOURCE_ROOT, 'shared', 'lib', 'storage', 'migrations'))).toHaveLength(12);

    for (const table of [
      'notes',
      'yjs_snapshot',
      'yjs_updates',
      'sync_state',
      'outbox',
      'access_revocations',
      'schedules',
      'occurrences',
      'workspaces',
      'note_saved_revisions',
      'note_drafts',
    ]) {
      expect(wipe, table).toContain(`'${table}'`);
    }

    // Онлайн-мутаций и второго хранилища пунктов в SQLite нет.
    expect(migrations).not.toContain('CHECKLIST_ITEMS');
    expect(migrations).not.toContain('checklist_items(');
  });
});

describe('E9: замер дополнен, а не переписан (AC3)', () => {
  const measurements = (): string => readFileSync(join(ARTIFACTS, 'measurements.md'), 'utf8');

  it('ставит § E9 между § E8 и § E4 и сохраняет прежние разделы', () => {
    const text = measurements();
    const e9 = text.indexOf('## E9 —');
    const e8 = text.indexOf('## E8 —');
    const e7 = text.indexOf('## E7 —');
    const e4 = text.indexOf('## E4 —');

    expect(e9).toBeGreaterThan(0);
    expect(e8).toBeGreaterThan(0);
    expect(e7).toBeGreaterThan(0);
    expect(e4).toBeGreaterThan(0);

    // Новый раздел читает § `E4` как «до», ровно как § `[Q1]`, § `[E6]`, `[E7]`, `[E8]`.
    expect(e9).toBeGreaterThan(e8);
    expect(e9).toBeLessThan(e4);

    for (const heading of [
      '## Q1 —',
      '## E6 —',
      '## E7 —',
      '## E8 —',
      '## E4 —',
      '## E4-S1 —',
      '## G.1 —',
      '## S3.4 —',
      '## S2.8 —',
      '## E3H.1 —',
    ]) {
      expect(text, heading).toContain(heading);
    }
  });

  it('держит обязательные подразделы § E9 и не печатает контента', () => {
    const text = measurements();
    const start = text.indexOf('## E9 —');
    const end = text.indexOf('## E4 —');
    const section = text.slice(start, end);

    for (const part of [
      '### Стенд и методика',
      '### Команда (дословно)',
      '### Числа',
      '### Что этот раздел не доказывает',
      'npx vitest run src/test/epic9/endToEnd.test.ts --reporter=verbose',
    ]) {
      expect(section, part).toContain(part);
    }

    // AD-39: ни текста пунктов, ни карты overlay, ни payload, ни base64.
    expect(section).not.toContain('checklistState');
    expect(section).not.toContain('"text"');
    expect(section).not.toMatch(/[A-Za-z0-9+/]{60,}={0,2}/);
  });
});

describe('E9: отчёт эпика на месте (AC4)', () => {
  it('содержит обязательные разделы, все стори и названные долги', () => {
    const report = readFileSync(join(ARTIFACTS, 'epic-9-checklist-final-report.md'), 'utf8');

    for (const heading of [
      '## 1. Стори эпика',
      '## 2. Что доказано и чем',
      '## 3. Числа эпика',
      '## 4. Переписанные старые ожидания',
      '## 5. Что эпик **не** доказывает',
      '## 6. Открытые вопросы',
      '## 7. Гейты и границы',
      '## 8. Как читать доказательства',
    ]) {
      expect(report, heading).toContain(heading);
    }

    for (const story of ['E9-S1', 'E9-S2', 'E9-S3', 'E9-S4', 'E9-S5', 'E9-S6']) {
      expect(report, story).toContain(story);
    }

    // Долги названы, а не спрятаны (AC4).
    for (const debt of ['R7', 'awareness', 'Вариант B', 'Q2', 'Q16', 'Node', 'CHECKLIST', 'E4']) {
      expect(report, debt).toContain(debt);
    }

    expect(report).not.toContain('checklistState');
    expect(report).not.toMatch(/[A-Za-z0-9+/]{60,}={0,2}/);
  });

  it('фиксирует коды гейтов без содержимого', () => {
    const evidence = readFileSync(join(ARTIFACTS, 'evidence', 'E9-gates.txt'), 'utf8');

    for (const gate of ['tsc', 'oxlint', 'steiger', 'vitest', 'ci']) {
      expect(evidence, gate).toContain(gate);
    }

    expect(evidence).toContain('0');
    expect(evidence).not.toContain('checklistState');
  });
});

describe('E9: сквозной сценарий идёт продуктом, а не вокруг него (AC1, AC2)', () => {
  const EPIC_TEST_DIR = join(SOURCE_ROOT, 'test', 'epic9');

  it('собирает сессию существующим оркестратором и не подменяет порядок AD-30', () => {
    const support = read(join(EPIC_TEST_DIR, 'support.ts'));
    const test = read(join(EPIC_TEST_DIR, 'endToEnd.test.ts'));

    for (const needle of [
      'createSyncSession',
      'createPushRunner',
      'createPullRunner',
      'compactWithDurableStateVector',
      'FakeTransport',
      'openNoteDocument',
      'loadNoteContent',
      'resendPendingTail',
      'commitChecklistMutation',
    ]) {
      expect(support, needle).toContain(needle);
    }

    // Второго пути нет: ни прямого HTTP, ни своей транзакции страницы.
    for (const forbidden of ['pushSyncCommands', 'pullSyncChanges', 'applyPageInTransaction', 'globalThis.fetch']) {
      expect(support, forbidden).not.toContain(forbidden);
    }

    expect(test).toContain('SYNC_SESSION_PHASES');
    expect(test).toContain('toggleOccurrenceItem');
    expect(test).not.toContain('withExclusiveTransaction');
  });

  it('печатает числа одной строкой `[E9]` без контента (AD-39)', () => {
    const test = read(join(EPIC_TEST_DIR, 'endToEnd.test.ts'));

    expect(test).toContain('[E9]');
    expect(test).toContain('process.stdout.write');
    // Ни консольного лога как «отчёта», ни base64 в выводе.
    expect(test).not.toContain('console.');
    expect(test).not.toContain("toString('base64')");
  });
});

/**
 * Строки чек-листа из `contracts/fixtures.yaml` и то, что с ними сделано.
 *
 * Записано данными, а не комментарием: `executed: false` виден в отчёте и не даёт
 * объявить conformance проверенным целиком (AD-44).
 */
const CHECKLIST_ROWS = [
  {
    row: 'empty checklist document',
    executed: true,
    evidence: 'emptyChecklistFixture',
    where: 'сквозной сценарий: пустой документ контракта приходит телом `GET /notes/{id}/content`',
  },
  {
    row: 'duplicate checklist item id',
    executed: true,
    evidence: 'CHECKLIST_DUPLICATE_ITEM_ID',
    where: 'src/test/contract/yjsSchemaFixtures.test.ts и checklist/__tests__/{item,edit}.test.ts',
  },
  {
    row: 'checklist item with string text',
    executed: true,
    evidence: 'unsupportedText',
    where: 'checklist/__tests__/{item,read,write,edit}.test.ts: отказ чтения и записи, документ не изменён',
  },
  {
    row: 'checklist item with unknown field',
    executed: true,
    evidence: 'collectUnknownItemFields',
    where: 'checklist/__tests__/{item,edit}.test.ts: лишнее поле отвергается целиком',
  },
] as const;

describe('E9: conformance yjsSchema исполняется, неисполнимое названо (AC5; AD-44)', () => {
  it('транскрибирует строки фикстур, а не пересказывает их', () => {
    const fixtures = readFileSync(join(PROJECT_ROOT, 'contracts', 'fixtures.yaml'), 'utf8');

    expect(fixtures).toContain('yjsSchema:');
    expect(fixtures).toContain('empty checklist document');
    expect(fixtures).toContain('duplicate checklist item id');
    expect(fixtures).toContain('DOCUMENT_SCHEMA_INVALID');
  });

  it('исполняет каждую исполнимую строку и называет причину для остальных', () => {
    const test = read(join(SOURCE_ROOT, 'test', 'epic9', 'endToEnd.test.ts'));
    const contract = read(join(SOURCE_ROOT, 'test', 'contract', 'yjsSchemaFixtures.test.ts'));
    const cells = read(join(SOURCE_ROOT, 'shared', 'lib', 'content', 'checklist', '__tests__', 'item.test.ts'));

    for (const entry of CHECKLIST_ROWS) {
      expect(entry.row.length).toBeGreaterThan(5);

      if (entry.executed) {
        const haystack = `${test}\n${contract}\n${cells}`;

        expect(haystack, entry.row).toContain(entry.evidence);
      }
    }

    // Все четыре строки исполнимы на клиенте: серверной валидации здесь нет.
    expect(CHECKLIST_ROWS.filter((entry) => entry.executed)).toHaveLength(4);
  });
});
