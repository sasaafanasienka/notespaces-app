/**
 * Страж снятия peer/awareness-политики (E11-S8; AD-30, AD-33, AD-50, AD-57).
 *
 * Заменяет E10-страж политики перестановки. После S8 число клиентов и awareness
 * не являются ни правом, ни запретом: продуктовый код не содержит peer-guard и
 * не читает присутствие; awareness остаётся только протоколом/кодеком.
 *
 * Здесь доказывается статически (рендерера в стеке нет):
 * - `moveItem` по-прежнему зовётся только из единственного построителя, а
 *   `reorderChecklistItem` — единственная дверь перестановки; общего
 *   `applyChecklistMutation`-обхода нет;
 * - в продукте нет `resolveReorderPolicy`/`REORDER_BLOCKED_PEER`/`peerCount`/
 *   `checklistPeers`/`getAwareness`/`subscribeAwareness`;
 * - файла `content/checklist/policy.ts` и продуктового `realtime/awareness.ts` нет;
 * - структурная проверка входящего документа и коллизия как защита данных остаются
 *   (коллизия снимается чистым апдейтом/закрытием, не presence-сигналом);
 * - UI присутствия нет; изменённые файлы не логируют контент.
 *
 * Переписанные/удалённые ожидания E10 (причина — решение Epic 11):
 * - проверки «код отказа рождается только в политике и двери» удалены вместе с
 *   политикой; вместо них — запрет самих токенов;
 * - проверки `peerCount`/`checklistPeers` как входов доступности заменены на их
 *   отсутствие в продукте;
 * - `policy.test.ts` удалён (проверял удалённую политику).
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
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
const REALTIME_AWARENESS = join(SRC, 'shared', 'lib', 'realtime', 'awareness.ts');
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

/** Код без комментариев: страж обязан мерить код, а не прозу. */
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

function matching(files: readonly string[], pattern: RegExp): string[] {
  return files
    .filter((file) => pattern.test(codeOf(read(file))))
    .map(projectPath)
    .sort();
}

const MOVE_WRITER_CALL = /\bmoveItem\(\s*items\b/;
const MOVE_MUTATION_NAME = /\bmoveChecklistItemMutation\b/;

describe('один путь перестановки (AD-4, AD-43; E11-S8)', () => {
  it('`moveItem` зовётся только из построителя и определения писателя', () => {
    expect(matching(sources(SRC), MOVE_WRITER_CALL)).toEqual([
      'src/entities/note/model/checklistMutations.ts',
      'src/shared/lib/content/checklist/write.ts',
    ]);
  });

  it('`moveChecklistItemMutation` упоминается только в построителе и порту', () => {
    expect(matching(sources(SRC), MOVE_MUTATION_NAME)).toEqual([
      'src/entities/note/model/checklistMutations.ts',
      'src/entities/note/model/noteSession.ts',
    ]);
  });

  it('общий порт правок перестановку не принимает', () => {
    const session = codeOf(read(SESSION));

    expect(session).toContain('applyChecklistMutation(mutation: ChecklistMutation)');
    expect(session).toContain('reorderChecklistItem(itemId: string, toIndex: number)');
  });

  it('срез, хук и страница не зовут построитель перестановки напрямую', () => {
    for (const file of [USE_EDITOR, ACTION_STATE, PAGE]) {
      const code = codeOf(read(file));

      expect(MOVE_MUTATION_NAME.test(code), projectPath(file)).toBe(false);
      expect(MOVE_WRITER_CALL.test(code), projectPath(file)).toBe(false);
    }
  });
});

describe('peer/awareness-политика снята из продукта (E11-S8, AC1/AC2)', () => {
  const product = sources(SRC);

  it('файлов политики перестановки и продуктового awareness больше нет', () => {
    expect(existsSync(POLICY)).toBe(false);
    expect(existsSync(REALTIME_AWARENESS)).toBe(false);
  });

  it('в продукте нет токенов peer/awareness-политики', () => {
    for (const forbidden of [
      'resolveReorderPolicy',
      'REORDER_BLOCKED_PEER',
      'peerCount',
      'checklistPeers',
      'getAwareness',
      'subscribeAwareness',
    ]) {
      expect(filesWith(product, forbidden), forbidden).toEqual([]);
    }
  });

  it('дверь записи не принимает peer-политику и не зависит от числа клиентов', () => {
    const edit = codeOf(read(EDIT));

    expect(edit).not.toContain('reorder');
    expect(edit).not.toContain('peerCount');
    expect(edit).toContain('readDocumentShape');
  });

  it('модель перестановки решает режим/схема/коллизия, а не presence', () => {
    const state = codeOf(read(EDITOR_STATE));

    expect(state).toContain('canReorder');
    expect(state).toContain('canMoveUp: editable && position > 0');
    expect(state).not.toContain('noPeers');
    expect(codeOf(read(ACTION_STATE))).toContain('editor.canReorder');
    // Страница не содержит литерала причины присутствия/политики.
    expect(codeOf(read(PAGE))).not.toContain('checklistReorderReason');
  });
});

describe('структурная проверка и коллизия как защита данных (AD-43; E11-S8)', () => {
  it('`testID` полосы коллизии объявлен в словаре, а не литералом в разметке', () => {
    const code = codeOf(read(PAGE));

    expect(code.split("'note-view-checklist-collision'").length - 1).toBe(1);
    expect(code).toContain('collision: ');
    expect(code).toContain('CHECKLIST_ACTION_TEST_IDS.collision');
    expect(code).toContain('view.checklistCollisionText');
  });

  it('поле коллизии эфемерно: в хранилище и миграциях его нет', () => {
    expect(
      filesWith(sources(join(SRC, 'shared', 'lib', 'storage')), 'checklistCollision'),
    ).toEqual([]);
    expect(
      filesWith(sources(join(SRC, 'shared', 'lib', 'storage')), 'checklistCollisionCode'),
    ).toEqual([]);
  });

  it('код причины на экране совпадает со словарём читателя (AD-38)', () => {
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
    const form = code.indexOf('readDocumentSchemaRefusal(');
    const append = code.indexOf('appendUpdate(db.driver');
    const apply = code.indexOf('Y.applyUpdate(input.doc');

    expect(form).toBeGreaterThan(-1);
    expect(append).toBeGreaterThan(-1);
    expect(apply).toBeGreaterThan(-1);
    expect(form).toBeLessThan(append);
    expect(form).toBeLessThan(apply);
    expect(code).not.toContain('console.');
  });
});

describe('присутствие не появилось и контент не логируется (AD-39, AD-57)', () => {
  it('в `src` нет `testID` и текстов присутствия', () => {
    const all = sources(SRC).map((file) => codeOf(read(file))).join('\n');

    for (const forbidden of ['note-presence-', 'кто здесь', 'Аватар', 'avatar']) {
      expect(all, forbidden).not.toContain(forbidden);
    }
  });

  it('продуктовые файлы не логируют контент и состояние', () => {
    for (const file of [
      EDIT,
      SESSION,
      MUTATIONS,
      EDITOR_STATE,
      USE_EDITOR,
      ACTION_STATE,
      PAGE,
    ]) {
      expect(codeOf(read(file)), projectPath(file)).not.toContain('console.');
    }
  });
});
