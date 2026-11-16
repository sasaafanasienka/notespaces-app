/**
 * Границы экрана чек-листа (E9-S2, AC6; AD-38, AD-39, AD-43, AD-50, AD-52, AD-53).
 *
 * Рендерера в закреплённом стеке нет (`react-test-renderer` и
 * `@testing-library/react-native` отсутствуют), поэтому разметка и слои
 * проверяются статически — так же, как экран расписания (E7-S5), лист конфликта
 * (E6-S6) и экран списка (E6-S8). Что доказывается сканом, а не обещанием:
 *
 * - все шесть `testID` AC6 объявлены словарями, а разметка берёт их оттуда;
 * - `pages`/`widgets` не импортируют `@/shared/lib`, а `heroui-native`,
 *   `StyleSheet.create` и hex не появляются вне `src/shared/ui` и токенов;
 * - `features/edit-checklist` не импортирует движки, другие `features/*`,
 *   `pages`/`widgets` и не пишет в Yjs;
 * - ни в срезе действий, ни в разметке нет второго пути записи
 *   (`Y.applyUpdate`, `new Y.Doc`, `appendUpdate`, SQL `INSERT INTO`);
 * - `editor-web` в срезе чек-листа не упоминается: чек-лист нативный (AD-27);
 * - контент не логируется (`console.*` в срезе нет, AD-39);
 * - Steiger ослаблен точечно — `features/edit-checklist`, а
 *   `local/pages-no-shared-lib` остаётся ошибкой.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

const ENTITY_UI = join(PROJECT_ROOT, 'src', 'entities', 'note', 'ui');
const ENTITY_MODEL = join(PROJECT_ROOT, 'src', 'entities', 'note', 'model');
const FEATURE = join(PROJECT_ROOT, 'src', 'features', 'edit-checklist');
const PAGE_MODEL = join(PROJECT_ROOT, 'src', 'pages', 'note-view', 'model');
const PAGE_UI = join(PROJECT_ROOT, 'src', 'pages', 'note-view', 'ui');
const CHECKLIST_EDITOR = join(ENTITY_UI, 'ChecklistEditor.tsx');
const CHECKLIST_ROW = join(ENTITY_UI, 'ChecklistItemRow.tsx');
const NOTE_VIEW_PAGE = join(PAGE_UI, 'NoteViewPage.tsx');
const NOTE_VIEW_STATE = join(PAGE_MODEL, 'noteViewState.ts');
const CHECKLIST_EDITOR_STATE = join(ENTITY_MODEL, 'checklistEditorState.ts');
const STEIGER_CONFIG = join(PROJECT_ROOT, 'steiger.config.ts');
const PACKAGE_JSON = join(PROJECT_ROOT, 'package.json');

/** Шесть `testID` AC6: разметка списка, строка и действия. */
const REQUIRED_TEST_IDS = [
  'note-checklist-editor',
  'note-checklist-item',
  'note-checklist-item-text',
  'note-checklist-item-add',
  'note-checklist-item-remove',
  'note-checklist-empty',
] as const;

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

/** Продуктовые файлы: тесты не разметка и не считаются границей. */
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


describe('разметка чек-листа (AC6)', () => {
  it('находит срез действий, разметку списка и строку', () => {
    // Скан не вакуумный: без файлов проверки ниже прошли бы на пустоте.
    expect(sources(FEATURE).length).toBeGreaterThanOrEqual(4);
    expect(read(CHECKLIST_EDITOR).length).toBeGreaterThan(0);
    expect(read(CHECKLIST_ROW).length).toBeGreaterThan(0);
  });

  it('объявляет все шесть testID AC6 в словарях', () => {
    const dictionaries = [
      read(CHECKLIST_EDITOR),
      read(CHECKLIST_ROW),
      read(NOTE_VIEW_PAGE),
      read(FEATURE + '/ui/AddItemButton.tsx'),
      read(FEATURE + '/ui/ChecklistItemDeleteButton.tsx'),
      read(FEATURE + '/ui/ChecklistItemTextInput.tsx'),
    ].join('\n');

    for (const testID of REQUIRED_TEST_IDS) {
      expect(dictionaries, testID).toContain(`'${testID}'`);
    }
  });

  it('не пишет литералы `note-checklist-*` в JSX: только значения словарей', () => {
    const literal = /testID=["'{](?:note-checklist-)/;
    const offenders: string[] = [];

    for (const directory of [ENTITY_UI, FEATURE, PAGE_UI]) {
      for (const file of sources(directory)) {
        if (literal.test(read(file))) offenders.push(projectPath(file));
      }
    }

    expect(offenders).toEqual([]);
  });

  it('словарь разметки списка живёт в entities/note, а не в тесте', () => {
    expect(read(CHECKLIST_EDITOR)).toContain('CHECKLIST_EDITOR_TEST_IDS');
    expect(read(CHECKLIST_EDITOR)).toContain('note-checklist-editor');
    expect(read(NOTE_VIEW_PAGE)).toContain('CHECKLIST_ACTION_TEST_IDS');
  });

  it('решения принимают чистые функции, а не JSX', () => {
    const model = read(CHECKLIST_EDITOR_STATE);

    for (const needle of ['resolveChecklistEditorState', 'empty', 'refusalCode', 'canAdd']) {
      expect(model, needle).toContain(needle);
    }

    expect(read(NOTE_VIEW_STATE)).toContain("'checklist'");
    expect(read(NOTE_VIEW_PAGE)).toContain('resolveNoteView');
  });
});

describe('слои и токены (AC6; AD-50, AD-52, AD-53)', () => {
  it('pages и widgets не импортируют движок напрямую', () => {
    const offenders: string[] = [];

    for (const directory of [join('src', 'pages'), join('src', 'widgets')]) {
      for (const file of sources(join(PROJECT_ROOT, directory))) {
        if (importsOf(read(file)).some((specifier) => specifier.includes('shared/lib'))) {
          offenders.push(projectPath(file));
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('срез действий не импортирует движки, другие features и чужие слои', () => {
    const offenders: string[] = [];

    for (const file of sources(FEATURE)) {
      for (const specifier of importsOf(read(file))) {
        if (specifier.includes('shared/lib/content')) offenders.push(`${projectPath(file)}: ${specifier}`);
        if (specifier.includes('@/protocol')) offenders.push(`${projectPath(file)}: ${specifier}`);
        if (/^@\/features\/[^/]+/.test(specifier)) offenders.push(`${projectPath(file)}: ${specifier}`);
        if (specifier.includes('@/pages/') || specifier.includes('@/widgets/')) {
          offenders.push(`${projectPath(file)}: ${specifier}`);
        }
        if (specifier.includes('heroui-native')) offenders.push(`${projectPath(file)}: ${specifier}`);
        if (specifier.includes('editor-web')) offenders.push(`${projectPath(file)}: ${specifier}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('срез действий берёт порт через публичный API среза', () => {
    const specifiers = sources(FEATURE).flatMap((file) => importsOf(read(file)));
    const entityImports = specifiers.filter((specifier) => specifier.startsWith('@/entities/'));

    for (const specifier of entityImports) {
      expect(specifier).toBe('@/entities/note');
    }
  });

  it('кит, hex и StyleSheet.create не появляются вне shared/ui', () => {
    const forbidden = ['heroui-native', 'StyleSheet.create'];
    const hex = /#[0-9a-fA-F]{3,8}\b/;
    const offenders: string[] = [];

    for (const directory of [ENTITY_UI, FEATURE, PAGE_UI]) {
      for (const file of sources(directory)) {
        const source = read(file);

        for (const needle of forbidden) {
          if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
        }

        if (hex.test(source)) offenders.push(`${projectPath(file)}: hex`);
      }
    }

    // Разметка чек-листа живёт на обёртках `shared/ui`, поэтому запрет проверяется
    // по всем файлам среза и страницы, а не только по `shared/ui` включительно.
    expect(offenders).toEqual([]);
  });

  it('editor-web в срезе чек-листа не упоминается (AD-27)', () => {
    const offenders = [ENTITY_UI, FEATURE]
      .flatMap((directory) => sources(directory))
      .filter((file) => read(file).includes('editor-web'))
      .map(projectPath);

    expect(offenders).toEqual([]);
  });
});

describe('второго пути записи нет (AC2–AC5; AD-5, AD-27)', () => {
  it('разметка не зовёт дверь записи, `Y.Doc` и `applyUpdate`', () => {
    const forbidden = ['applyChecklistMutation', 'commitChecklistMutation', 'Y.Doc', 'applyUpdate'];
    const offenders: string[] = [];

    for (const directory of [PAGE_UI, ENTITY_UI]) {
      for (const file of walk(directory)) {
        if (!file.endsWith('.tsx')) continue;

        const source = read(file);

        for (const needle of forbidden) {
          if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('срез действий и модель не применяют Yjs и не пишут SQL', () => {
    const forbidden = ['Y.applyUpdate', 'new Y.Doc', 'appendUpdate', 'INSERT INTO', 'withExclusiveTransaction'];
    const checklistModules = [
      CHECKLIST_EDITOR_STATE,
      join(ENTITY_MODEL, 'checklistMutations.ts'),
      join(ENTITY_MODEL, 'useChecklistEditor.ts'),
      ...sources(FEATURE),
    ];
    const offenders: string[] = [];

    for (const file of checklistModules) {
      const source = read(file);

      for (const needle of forbidden) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('порт чек-листа зовёт ровно одну дверь записи', () => {
    const session = read(join(ENTITY_MODEL, 'noteSession.ts'));

    expect(session).toContain('readChecklistDocument');
    expect(session).toContain('commitChecklistMutation');
    // Порт не применяет апдейты сам: единственная дверь — контентный слой.
    expect(session).toContain('applyChecklistMutation');
  });

  it('срез не логирует контент (AD-39)', () => {
    const offenders = [...sources(FEATURE), CHECKLIST_EDITOR, CHECKLIST_ROW, CHECKLIST_EDITOR_STATE]
      .filter((file) => read(file).includes('console.'))
      .map(projectPath);

    expect(offenders).toEqual([]);
  });
});

describe('Steiger: исключение точечное (AC6)', () => {
  it('снимает `insignificant-slice` только на срез действий и с причиной', () => {
    const config = read(STEIGER_CONFIG);

    expect(config).toContain("'src/features/edit-checklist/**'");
    expect(config).not.toContain("files: ['src/features/**']");
    expect(config).not.toContain("files: ['src/features/edit-checklist/**', 'src/features/**']");
  });

  it('не ослабляет «pages не импортируют shared/lib»', () => {
    const config = read(STEIGER_CONFIG);

    expect(config).toContain("'local/pages-no-shared-lib': 'error'");
  });
});

describe('стек без новых зависимостей (AC7)', () => {
  it('в package.json нет тест-рендереров и drag-and-drop', () => {
    const manifest = read(PACKAGE_JSON);

    for (const dependency of [
      'react-test-renderer',
      '@testing-library/react-native',
      'react-native-gesture-handler/reanimated',
      'react-native-draggable-flatlist',
      'react-beautiful-dnd',
    ]) {
      expect(manifest, dependency).not.toContain(dependency);
    }
  });
});
