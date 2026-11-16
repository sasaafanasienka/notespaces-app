/**
 * Страж одного авторитета `checked` (E9-S3, AC4, AC6; AD-20, AD-38, AD-49, AD-50).
 *
 * Зачем статический страж. Правило AD-49 («у `checked` ровно один авторитет»)
 * нарушается не исключением, а тихой привычкой: «допишу отметку и в документ, и в
 * overlay, чтобы точно». Рендерера в стеке нет, поэтому граница проверяется сканом
 * исходников — так же, как `occurrenceBoundary` (E7-S4) и `checklistBoundary`
 * (E9-S2). Что доказывается:
 *
 * - overlay-путь (`features/toggle-checklist-item`, `entities/occurrence/model`)
 *   не знает Yjs вовсе: ни `transact(`, ни `applyUpdate`, ни строки `yjs_updates`;
 * - решение режима (`features/edit-checklist`) не собирает карту overlay: ни
 *   `checklistState`, ни `PATCH_OCCURRENCE`, ни `baseVersion`;
 * - срез правки пунктов не работает с документом напрямую (`yjs`, `Y.Doc`,
 *   `applyUpdate`): только через `@/entities/note`;
 * - резолвер авторитета ровно один (`resolveChecklistAuthority` в
 *   `entities/occurrence`), и его не переписывают;
 * - документный путь (`entities/note`) не ставит `PATCH_OCCURRENCE`, а note-view
 *   называет три `testID` перестановки и переключателя.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

const SRC = join(PROJECT_ROOT, 'src');
const TOGGLE_FEATURE = join(SRC, 'features', 'toggle-checklist-item');
const OCCURRENCE_MODEL = join(SRC, 'entities', 'occurrence', 'model');
const OCCURRENCE_CHECKLIST = join(OCCURRENCE_MODEL, 'occurrenceChecklist.ts');
const OCCURRENCE_VIEW = join(OCCURRENCE_MODEL, 'occurrenceChecklistView.ts');
const EDIT_FEATURE = join(SRC, 'features', 'edit-checklist');
const EDIT_ACTION_STATE = join(EDIT_FEATURE, 'model', 'checklistActionState.ts');
const NOTE_MODEL = join(SRC, 'entities', 'note', 'model');
const NOTE_SESSION = join(NOTE_MODEL, 'noteSession.ts');
const CHECKLIST_MUTATIONS = join(NOTE_MODEL, 'checklistMutations.ts');
const SCHEDULE_KIND = join(NOTE_MODEL, 'checklistScheduleKind.ts');
const NOTE_VIEW_PAGE = join(SRC, 'pages', 'note-view', 'ui', 'NoteViewPage.tsx');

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

/** Продуктовые файлы: тесты не граница и не считаются. */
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

function projectPath(file: string): string {
  return relative(PROJECT_ROOT, file).replaceAll('\\', '/');
}

/**
 * Код без комментариев.
 *
 * Пояснения в срезе прямо говорят «здесь нет `Y.Doc`» — и это правда. Страж обязан
 * мерить код, а не прозу: иначе он либо запрещает объяснять границу, либо зелёный
 * на файле, который её нарушает. Комментарии вырезаются, и скан видит только то,
 * что исполняется.
 */
function codeOf(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

/** Файлы, в коде которых есть хотя бы одна из подстрок. */
function containing(files: readonly string[], needles: readonly string[]): string[] {
  const offenders: string[] = [];

  for (const file of files) {
    const code = codeOf(read(file));

    for (const needle of needles) {
      if (code.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
    }
  }

  return offenders;
}

describe('overlay-путь не касается Yjs (AC4; AD-20, AD-49)', () => {
  it('переключатель overlay и модель occurrence не знают транзакций и хвоста', () => {
    const files = [...sources(TOGGLE_FEATURE), OCCURRENCE_CHECKLIST, OCCURRENCE_VIEW];

    expect(containing(files, ['transact(', 'applyUpdate', 'insertUpdate', 'yjs_updates'])).toEqual(
      [],
    );
  });

  it('срез overlay не импортирует Yjs и не зовёт контентный слой', () => {
    // Модель occurrence читает пункты через контентный слой — это чтение, а не
    // запись (AD-20, AD-43). А срез действия не импортирует ни того, ни другого:
    // он ставит команду overlay и о документе не знает вовсе.
    const offenders: string[] = [];

    for (const file of sources(TOGGLE_FEATURE)) {
      const code = codeOf(read(file));

      if (code.includes("from 'yjs'") || code.includes('shared/lib/content')) {
        offenders.push(projectPath(file));
      }
    }

    expect(offenders).toEqual([]);
  });
});

describe('решение режима не собирает overlay (AC4; AD-29, AD-49)', () => {
  it('checklistActionState не знает карты, PATCH_OCCURRENCE и baseVersion', () => {
    expect(
      containing([EDIT_ACTION_STATE], ['PATCH_OCCURRENCE', 'checklistState', 'baseVersion']),
    ).toEqual([]);
  });

  it('весь срез правки пунктов не работает с документом напрямую', () => {
    expect(containing(sources(EDIT_FEATURE), ['yjs', 'Y.Doc', 'applyUpdate'])).toEqual([]);
  });
});

describe('документный путь не ставит команду occurrence (AC3; AD-20, AD-49)', () => {
  it('порт сессии и построители мутаций пишут только документ', () => {
    const files = [NOTE_SESSION, CHECKLIST_MUTATIONS, SCHEDULE_KIND];

    expect(containing(files, ['PATCH_OCCURRENCE', 'toggleOccurrenceItem', 'checklist_state'])).toEqual(
      [],
    );
  });
});

describe('резолвер авторитета ровно один (AC4; AD-49)', () => {
  it('`resolveChecklistAuthority` объявлен в одном файле', () => {
    const declarations = sources(SRC).filter((file) =>
      read(file).includes('function resolveChecklistAuthority'),
    );

    expect(declarations.map(projectPath)).toEqual([
      'src/entities/occurrence/model/occurrenceChecklist.ts',
    ]);
  });

  it('новые файлы S3 не вводят второго правила авторитета', () => {
    // Правило AD-49 выражается парой сравнений «тип заметки + вид расписания».
    // В файлах, которые появились или изменились в S3, такого второго места быть
    // не должно: они получают авторитет готовым ответом резолвера.
    const s3Files = [
      EDIT_ACTION_STATE,
      ...sources(EDIT_FEATURE),
      SCHEDULE_KIND,
      CHECKLIST_MUTATIONS,
      join(NOTE_MODEL, 'checklistEditorState.ts'),
      join(NOTE_MODEL, 'useChecklistEditor.ts'),
      NOTE_VIEW_PAGE,
    ].filter((file) => !file.includes('__tests__'));

    const duplicates = s3Files.filter((file) => {
      const code = codeOf(read(file));

      return code.includes("'RECURRING'") && code.includes("'CHECKLIST'");
    });

    expect(duplicates.map(projectPath)).toEqual([]);
  });

  it('`checklistCheckAction` в срезе не импортирует сущность расписаний напрямую', () => {
    const source = read(EDIT_ACTION_STATE);

    expect(source).toContain('checklistCheckAction');
    expect(source).not.toContain("@/entities/occurrence");
  });

  it('страница зовёт резолвер и перевод по одному разу', () => {
    const page = read(NOTE_VIEW_PAGE);

    expect(page).toContain('resolveChecklistAuthority');
    expect(page).toContain('checklistCheckAction');
    // Один вызов резолвера: правило не дублируется второй веткой.
    expect(page.split('resolveChecklistAuthority(').length - 1).toBe(1);
  });
});

describe('разметка перестановки и переключателя (AC5)', () => {
  it('страница называет три `testID` словарём', () => {
    const page = read(NOTE_VIEW_PAGE);

    for (const testID of [
      'note-checklist-item-move-up',
      'note-checklist-item-move-down',
      'note-checklist-item-toggle',
    ]) {
      expect(page, testID).toContain(`'${testID}'`);
    }
  });

  it('доступность действий решена моделью, а не разметкой', () => {
    const state = read(join(NOTE_MODEL, 'checklistEditorState.ts'));

    for (const field of ['canMoveUp', 'canMoveDown', 'canToggle', 'nextChecked']) {
      expect(state, field).toContain(field);
    }
  });
});
