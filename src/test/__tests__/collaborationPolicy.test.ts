/**
 * Страж политики перестановки и одного пути записи (E10-S3, AC5; AD-4, AD-38,
 * AD-43, AD-49, AD-50).
 *
 * Зачем статический страж. Правило «перестановка идёт одной дверью и гейтится
 * политикой» нарушается не исключением, а тихой привычкой: «переставлю прямо
 * здесь, кнопка же есть» или «проверю клиентов ещё раз в разметке, на всякий
 * случай». Рендерера в стеке нет, поэтому граница проверяется сканом исходников —
 * так же, как `checklistBoundary` (E9-S2) и `checklistAuthorityBoundary` (E9-S3).
 *
 * Что доказывается:
 *
 * - `moveItem` вызывается только из единственного построителя перестановки,
 *   который передаётся в дверь записи; в `entities`/`features`/`pages` прямого
 *   вызова нет;
 * - `moveChecklistItemMutation` упоминается только в построителе и в порту
 *   перестановки — то есть второго места, откуда её можно позвать, нет;
 * - `applyChecklistMutation` перестановку не принимает: общий порт правок остался
 *   прежним, а политику нельзя обойти, передав мутацию «как обычную»;
 * - `REORDER_BLOCKED_PEER` рождается только в политике и в двери;
 * - выше `entities` нет снимка движка (`getAwareness`): число клиентов приходит
 *   пропсом; `checklistPeers` упоминается ровно в одном месте — на странице, как
 *   передача факта из снимка сессии;
 * - UI присутствия нет: ни `note-presence-*`, ни «кто здесь», ни аватаров;
 * - изменённые файлы не логируют контент (AD-39).
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { CHECKLIST_ERROR_CODES } from '@/shared/lib/content';
import {
  CHECKLIST_COLLISION_TEXTS,
  describeChecklistCollision,
} from '@/pages/note-view/model/noteViewState';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

const SRC = join(PROJECT_ROOT, 'src');
const CHECKLIST = join(SRC, 'shared', 'lib', 'content', 'checklist');
const POLICY = join(CHECKLIST, 'policy.ts');
const EDIT = join(CHECKLIST, 'edit.ts');
const NOTE_MODEL = join(SRC, 'entities', 'note', 'model');
const SESSION = join(NOTE_MODEL, 'noteSession.ts');
const MUTATIONS = join(NOTE_MODEL, 'checklistMutations.ts');
const EDITOR_STATE = join(NOTE_MODEL, 'checklistEditorState.ts');
const USE_EDITOR = join(NOTE_MODEL, 'useChecklistEditor.ts');
const ACTION_STATE = join(SRC, 'features', 'edit-checklist', 'model', 'checklistActionState.ts');
const PAGE = join(SRC, 'pages', 'note-view', 'ui', 'NoteViewPage.tsx');
const INCOMING = join(SRC, 'shared', 'lib', 'content', 'tail', 'incoming.ts');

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

/** Продуктовые исходники: тесты — не граница продукта и не считаются. */
function sources(directory: string): string[] {
  return walk(directory).filter(
    (file) =>
      SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension)) &&
      !file.includes('__tests__') &&
      !file.startsWith(join(SRC, 'test')) &&
      !file.endsWith('.test.ts') &&
      !file.endsWith('.test.tsx'),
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
 * Объяснения в шапках прямо говорят «здесь нет `moveItem`» и «политика не
 * импортирует yjs» — и это правда. Страж обязан мерить код, а не прозу: иначе он
 * либо запрещает объяснять границу, либо зелёный на файле, который её нарушает.
 */
function codeOf(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

/** Файлы, в коде которых встречается подстрока. */
function filesWith(files: readonly string[], needle: string): string[] {
  return files
    .filter((file) => codeOf(read(file)).includes(needle))
    .map(projectPath)
    .sort();
}

/**
 * Файлы, в коде которых срабатывает регулярное выражение.
 *
 * Границы слова обязательны: `removeItem(` и `removeChecklistItemMutation`
 * содержат `moveItem(` и `moveChecklistItemMutation` как подстроки, и страж на
 * подстроке находил бы удаление пункта вместо перестановки.
 */
function matching(files: readonly string[], pattern: RegExp): string[] {
  return files
    .filter((file) => pattern.test(codeOf(read(file))))
    .map(projectPath)
    .sort();
}

const MOVE_WRITER_CALL = /\bmoveItem\(\s*items\b/;
const MOVE_MUTATION_NAME = /\bmoveChecklistItemMutation\b/;

describe('один путь перестановки (AC5; AD-4, AD-43)', () => {
  it('`moveItem` зовётся только из построителя, который идёт в дверь записи', () => {
    // `write.ts` — определение, `checklistMutations.ts` — единственный построитель.
    // Мутация исполняется дверью на клоне документа, поэтому прямой вызов из
    // `entities`/`features`/`pages` означал бы второй путь записи.
    expect(matching(sources(SRC), MOVE_WRITER_CALL)).toEqual([
      'src/entities/note/model/checklistMutations.ts',
      'src/shared/lib/content/checklist/write.ts',
    ]);
  });

  it('`moveChecklistItemMutation` упоминается только в построителе и в порту', () => {
    expect(matching(sources(SRC), MOVE_MUTATION_NAME)).toEqual([
      'src/entities/note/model/checklistMutations.ts',
      'src/entities/note/model/noteSession.ts',
    ]);
  });

  it('общий порт правок перестановку не принимает', () => {
    const session = codeOf(read(SESSION));

    // Подпись порта прежняя: только мутация. Второго параметра (политики) нет.
    expect(session).toContain('applyChecklistMutation(mutation: ChecklistMutation)');
    // Порт перестановки — отдельный метод с двумя аргументами.
    expect(session).toContain('reorderChecklistItem(itemId: string, toIndex: number)');
  });

  it('срез и хук не зовут построитель перестановки напрямую', () => {
    for (const file of [USE_EDITOR, ACTION_STATE, PAGE]) {
      const code = codeOf(read(file));

      expect(MOVE_MUTATION_NAME.test(code), projectPath(file)).toBe(false);
      expect(MOVE_WRITER_CALL.test(code), projectPath(file)).toBe(false);
    }
  });
});

describe('политика варианта A — одна функция (AC1, AC3; AD-38, AD-43)', () => {
  it('код отказа рождается только в политике и в двери', () => {
    expect(filesWith(sources(SRC), 'REORDER_BLOCKED_PEER')).toEqual([
      'src/shared/lib/content/checklist/edit.ts',
      'src/shared/lib/content/checklist/policy.ts',
    ]);
  });

  it('политика не импортирует движок, realtime и сущности', () => {
    const code = codeOf(read(POLICY));

    for (const forbidden of ["from 'yjs'", 'realtime', '@/entities', 'Y.Doc', 'applyUpdate']) {
      expect(code, forbidden).not.toContain(forbidden);
    }
  });

  it('дверь проверяет политику до мутации', () => {
    const code = codeOf(read(EDIT));
    const policyAt = code.indexOf('resolveReorderPolicy(');
    const applyAt = code.indexOf('Y.applyUpdate(input.doc');

    expect(policyAt).toBeGreaterThan(-1);
    expect(applyAt).toBeGreaterThan(-1);
    // Политика стоит раньше применения апдейта: отказ не меняет документ.
    expect(policyAt).toBeLessThan(applyAt);
  });
});

describe('модель и экран: число клиентов — пропс, а не снимок движка (AC2; AD-50)', () => {
  it('выше `entities` нет `getAwareness`', () => {
    const above = [
      ...sources(join(SRC, 'pages')),
      ...sources(join(SRC, 'widgets')),
      ...sources(join(SRC, 'features')),
    ];

    expect(filesWith(above, 'getAwareness')).toEqual([]);
  });

  it('`checklistPeers` упоминается выше `entities` ровно один раз — передачей пропса', () => {
    const above = [
      ...sources(join(SRC, 'pages')),
      ...sources(join(SRC, 'widgets')),
      ...sources(join(SRC, 'features')),
    ];
    const mentions = above.filter((file) => codeOf(read(file)).includes('checklistPeers'));

    expect(mentions.map(projectPath)).toEqual(['src/pages/note-view/ui/NoteViewPage.tsx']);
    expect(codeOf(read(PAGE))).toContain('peerCount: note.checklistPeers');
  });

  it('модель решает доступность перестановки, а не разметка', () => {
    expect(codeOf(read(EDITOR_STATE))).toContain('canReorder');
    // E10-S4: доступность строки теперь умножается и на отсутствие коллизии,
    // поэтому выражение читает локальное `editable` (схема ∧ нет коллизии), а не
    // `editability.editable` напрямую. Ожидание переписано вместе с кодом.
    expect(codeOf(read(EDITOR_STATE))).toContain('canMoveUp: editable && noPeers');
    expect(codeOf(read(ACTION_STATE))).toContain('editor.canReorder');
  });

  it('страница не содержит литерала причины', () => {
    const code = codeOf(read(PAGE));

    expect(code).toContain('checklistReorderReason');
    expect(code).not.toContain('другой участник');
  });
});

/*
 * Коллизия входящего апдейта (E10-S4, AC4, AC5; AD-39, AD-43, AD-44).
 *
 * Страж тот же по природе: правило «причина показывается существующей полосой,
 * `testID` объявлен в словаре, поле эфемерно» нарушается не исключением, а тихой
 * привычкой — «впишу строку прямо в разметку» или «сохраню код в базу, чтобы не
 * терять». Рендерера нет, поэтому проверяется разметка, а хранилище — сканом.
 */
describe('коллизия входящего апдейта: словарь, поле и границы (E10-S4, AC4, AC5)', () => {
  it('`testID` полосы объявлен в словаре страницы, а не литералом в разметке', () => {
    const code = codeOf(read(PAGE));

    // Ровно одно объявление — в словаре `CHECKLIST_ACTION_TEST_IDS`.
    expect(code.split("'note-view-checklist-collision'").length - 1).toBe(1);
    expect(code).toContain('collision: ');
    // Разметка получает значение из словаря и текст из решения, а не литерал.
    expect(code).toContain('CHECKLIST_ACTION_TEST_IDS.collision');
    expect(code).toContain('view.checklistCollisionText');
    expect(code).not.toContain('документе повторяется идентификатор');
  });

  it('поле коллизии эфемерно: в хранилище и миграциях его нет', () => {
    expect(filesWith(sources(join(SRC, 'shared', 'lib', 'storage')), 'checklistCollision')).toEqual([]);
    expect(
      filesWith(sources(join(SRC, 'shared', 'lib', 'storage')), 'checklistCollisionCode'),
    ).toEqual([]);
  });

  it('код причины на экране совпадает со словарём читателя (AD-38)', () => {
    // Экран не импортирует `shared/lib` (AD-50), поэтому код продублирован
    // литералом. Этот тест и есть связка: переименование кода в контентном слое
    // обязано сломать его, а не тихо отправить пользователя в общий текст.
    expect(describeChecklistCollision(CHECKLIST_ERROR_CODES.duplicateItemId)).toBe(
      CHECKLIST_COLLISION_TEXTS.duplicate,
    );
    for (const code of [
      CHECKLIST_ERROR_CODES.unsupportedItem,
      CHECKLIST_ERROR_CODES.unsupportedText,
      'DOCUMENT_SCHEMA_INVALID',
    ]) {
      expect(describeChecklistCollision(code)).toBe(CHECKLIST_COLLISION_TEXTS.fallback);
    }
  });

  it('форма читается на входящем пути до записи в tail, а не после', () => {
    const code = codeOf(read(INCOMING));

    expect(code).toContain('readChecklistItems');
    // Отказ по форме стоит до первого `appendUpdate` и до `Y.applyUpdate`.
    const form = code.indexOf('readDocumentSchemaRefusal(');
    const append = code.indexOf('appendUpdate(db.driver');
    const apply = code.indexOf('Y.applyUpdate(input.doc');

    expect(form).toBeGreaterThan(-1);
    expect(append).toBeGreaterThan(-1);
    expect(apply).toBeGreaterThan(-1);
    expect(form).toBeLessThan(append);
    expect(form).toBeLessThan(apply);
    // Входящий путь не логирует контент (AD-39).
    expect(code).not.toContain('console.');
  });
});

describe('присутствие не появилось (R7: сходимость, а не присутствие)', () => {
  it('в `src` нет `testID` и текстов присутствия', () => {
    const all = sources(SRC).map((file) => codeOf(read(file))).join('\n');

    for (const forbidden of ['note-presence-', 'кто здесь', 'Аватар', 'avatar']) {
      expect(all, forbidden).not.toContain(forbidden);
    }
  });

  it('изменённые файлы не логируют контент и состояние (AD-39)', () => {
    const changed = [
      POLICY,
      EDIT,
      SESSION,
      MUTATIONS,
      EDITOR_STATE,
      USE_EDITOR,
      ACTION_STATE,
      PAGE,
    ];

    for (const file of changed) {
      expect(codeOf(read(file)), projectPath(file)).not.toContain('console.');
    }
  });
});
