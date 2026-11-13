/**
 * Полоска read-only по схеме: `testID`, один текст и выключенный ввод
 * (E4-S4, AC1; UX-DR3, AD-41).
 *
 * Рендерера в закреплённом стеке нет (отклонение E3H § 8.2), а «полоска видна»
 * — часть AC1. Поэтому проверяется то, что видно в разметке: `testID`
 * `note-view-editor-read-only` существует ровно один раз, текст приходит из
 * решения (`view.readOnlyText`), а не из литерала в JSX, и редактор монтируется
 * только тогда, когда контентный слой разрешил правку. Наличие и вид полоски на
 * устройстве — приёмка S6.
 *
 * Тест живёт в `src/test`, потому что он читает файл страницы, а не срез: это
 * статический страж разметки, а не тест чистой функции (NFR2).
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

function readProjectFile(path: string): string {
  return readFileSync(`${PROJECT_ROOT}${path}`, 'utf8');
}

const PAGE = 'src/pages/note-view/ui/NoteViewPage.tsx';

describe('полоска read-only по схеме (E4-S4, AC1; UX-DR3)', () => {
  it('`testID` объявлен ровно один раз: второй полоски нет', () => {
    const occurrences = readProjectFile(PAGE).split('"note-view-editor-read-only"').length - 1;

    expect(occurrences).toBe(1);
  });

  it('текст полоски — из решения, а не литерал в JSX', () => {
    const page = readProjectFile(PAGE);

    // Тот же словарь причин, что у `unavailable`: в разметке только подстановка.
    expect(page).toContain('{view.readOnlyText}');
    expect(page).not.toContain('схема документа не поддерживается этой сборкой');
  });

  it('редактор монтируется только при разрешённой правке', () => {
    const page = readProjectFile(PAGE);
    const gate = page.indexOf('note.editor === null || !note.editable');
    const editor = page.indexOf('<EditorHost');

    // Гейт существует и стоит до монтирования редактора: `editable === false`
    // уводит в нативный read-only, где и показывается причина.
    expect(gate).toBeGreaterThanOrEqual(0);
    expect(editor).toBeGreaterThan(gate);
  });

  it('полоска стоит внутри контента и не тянет за собой второй экран', () => {
    const page = readProjectFile(PAGE);
    const content = page.indexOf('testID="note-view-content"');
    const bar = page.indexOf('"note-view-editor-read-only"');
    const errorScreen = page.indexOf('<NoteViewError');
    const contentBranch = page.indexOf("view.kind === 'content' ?");

    expect(content).toBeGreaterThanOrEqual(0);
    expect(bar).toBeGreaterThan(content);
    // Экран с повтором живёт в своей ветке `error`, а не внутри контента:
    // у read-only кнопки повтора нет, причина не «попробуйте ещё раз».
    expect(errorScreen).toBeGreaterThanOrEqual(0);
    expect(errorScreen).toBeLessThan(contentBranch);
  });
});
