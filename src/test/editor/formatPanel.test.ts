/**
 * Место панели на экране, её рамка и восьмая кнопка (CAP-1…CAP-5).
 *
 * Рендерера в закреплённом стеке нет (NFR2), поэтому страница проверяется тем,
 * что видно в разметке и в собранном ассете: порядок узлов шаблона (заголовок →
 * текст → плака), отсутствие кнопок форматирования между заголовком и текстом,
 * наличие восьмой кнопки (дата) в ассете и геометрия панели из
 * `page-layouts.md` (высота 56, `surface`, верхняя граница `border`, радиус 16,
 * внешние отступы 12, иконка 20, высота кнопки 40, одна строка без переноса).
 * Поведение самой панели (включая сброс и дату) проверяет
 * `src/test/editor/toolbar.test.ts`.
 *
 * Тест живёт в `src/test`, потому что читает файлы страницы и ассет, а не срез.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { EDITOR_WEB_BUNDLE_HTML } from '../../../assets/editor/editor-web.bundle';
import { EDITOR_FORMAT_TEST_IDS } from '../../../editor-web/src/toolbar';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

function read(file: string): string {
  return readFileSync(join(PROJECT_ROOT, file), 'utf8');
}

/** Комментарии не считаются разметкой: пояснения не должны проходить за код. */
function withoutComments(source: string): string {
  return source.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

const TEMPLATE = withoutComments(read('editor-web/index.html'));
const PAGE = withoutComments(read('src/pages/note-view/ui/NoteViewPage.tsx'));
const PADDED = withoutComments(read('src/shared/ui/bottom-inset/EditorBottomPadded.tsx'));

describe('порядок страницы редактора (CAP-1)', () => {
  it('заголовок, текст, и только потом панель', () => {
    const title = TEMPLATE.indexOf('id="title-input"');
    const editor = TEMPLATE.indexOf('id="editor"');
    const toolbar = TEMPLATE.indexOf('id="toolbar-host"');

    expect(title).toBeGreaterThanOrEqual(0);
    expect(editor).toBeGreaterThan(title);
    expect(toolbar).toBeGreaterThan(editor);
  });

  it('между заголовком и текстом нет ни одной кнопки форматирования', () => {
    const title = TEMPLATE.indexOf('id="title-input"');
    const editor = TEMPLATE.indexOf('<main id="editor"');
    const between = TEMPLATE.slice(title, editor);

    expect(between).not.toContain('editor-toolbar');
    expect(between).not.toContain('data-testid');
  });

  it('панель стоит вне области прокрутки текста (CAP-2)', () => {
    const editorOpen = TEMPLATE.indexOf('<main id="editor"');
    const editorClose = TEMPLATE.indexOf('</main>');
    const toolbar = TEMPLATE.indexOf('id="toolbar-host"');

    expect(editorClose).toBeGreaterThan(editorOpen);
    // Сосед после `</main>` — значит панель не участвует в прокрутке `#editor`
    // и не может оказаться поверх текста: `#editor` остаётся единственным
    // скроллером страницы.
    expect(toolbar).toBeGreaterThan(editorClose);
    expect(TEMPLATE).toContain('#editor');
    expect(TEMPLATE).toMatch(/#editor\s*\{[\s\S]*?overflow:\s*auto;/);
  });

  it('текст больше не оставляет запас под лежащую поверх панель', () => {
    const prose = /\.ProseMirror\s*\{[\s\S]*?\}/.exec(TEMPLATE)?.[0] ?? '';

    expect(prose).not.toBe('');
    expect(prose).not.toMatch(/padding:[^;]*4rem/);
    expect(prose).toContain('padding: 0.75rem 1rem');
  });
});

describe('панель в собранном ассете (CAP-4)', () => {
  it('содержит все восемь testID, включая сброс и дату', () => {
    for (const testId of Object.values(EDITOR_FORMAT_TEST_IDS)) {
      expect(EDITOR_WEB_BUNDLE_HTML).toContain(testId);
    }

    expect(EDITOR_FORMAT_TEST_IDS.reset).toBe('editor-format-reset');
    expect(EDITOR_FORMAT_TEST_IDS.date).toBe('editor-format-date');
  });

  it('плака в ассете — тот же шаблон: порядок узлов сохранён', () => {
    const editor = EDITOR_WEB_BUNDLE_HTML.indexOf('id="editor"');
    const toolbar = EDITOR_WEB_BUNDLE_HTML.indexOf('id="toolbar-host"');

    expect(editor).toBeGreaterThanOrEqual(0);
    expect(toolbar).toBeGreaterThan(editor);
  });

  it('сброс собран в бандл: снимает mark\'и, а не меняет блок', () => {
    // Кнопки создаются из словаря (`createElement`), поэтому в ассете нет
    // литерала `data-testid="…"`; проверяется то, что действительно уехало в
    // страницу — команда сброса и её работа со «сохранёнными» стилями.
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('removeMark');
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('storedMarks');
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('editor-format-reset');
  });

  it('кнопка даты собрана: иконка, подпись и отдельное действие', () => {
    // Ветка даты в панели — не команда документа: в бандле есть разметка
    // календаря и подпись для скринридера из словаря панели.
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('editor-toolbar__button--icon');
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('Привязка даты');
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('editor-format-date');
  });
});

describe('рамка панели из page-layouts.md (CAP-4, CAP-5)', () => {
  const HOST = /\.editor-toolbar-host\s*\{[\s\S]*?\}/.exec(TEMPLATE)?.[0] ?? '';
  const TOOLBAR = /\.editor-toolbar\s*\{[\s\S]*?\}/.exec(TEMPLATE)?.[0] ?? '';
  const BUTTON = /\.editor-toolbar__button\s*\{[\s\S]*?\}/.exec(TEMPLATE)?.[0] ?? '';
  const ICON =
    /\.editor-toolbar__button--icon\s*\{[\s\S]*?\}/.exec(TEMPLATE)?.[0] ?? '';
  const ICON_SVG =
    /\.editor-toolbar__button--icon svg\s*\{[\s\S]*?\}/.exec(TEMPLATE)?.[0] ?? '';

  it('панель: высота 56, фон surface, верхняя граница border, радиус 16, отступы 12', () => {
    expect(HOST).not.toBe('');
    expect(HOST).toContain('height: 3.5rem');
    expect(HOST).toContain('background: var(--editor-surface)');
    expect(HOST).toContain('border-top: 1px solid var(--editor-border)');
    expect(HOST).toContain('border-radius: 1rem');
    expect(HOST).toContain('margin: 0.75rem');
  });

  it('панель не переносится и не даёт горизонтального скролла', () => {
    expect(TOOLBAR).not.toBe('');
    expect(TOOLBAR).toContain('flex-wrap: nowrap');
    expect(TOOLBAR).toContain('gap: 0.25rem');
  });

  it('область нажатия не ниже 40, а иконка — 20', () => {
    expect(BUTTON).not.toBe('');
    // Высота — единственный размер, который держит площадь нажатия при
    // компактной ширине: 8×40 не помещаются в 264 dp ширины панели (см. Design
    // Notes спеки), поэтому ширина делится, а высота остаётся 40.
    expect(BUTTON).toContain('min-height: 2.5rem');
    // `border-box` обязателен: иначе паддинги и граница добавляются к 40 и
    // ширина кнопки-иконки уезжает с контрактных 40 на 46 (и съедает место
    // текстовых кнопок на минимальной ширине).
    expect(BUTTON).toContain('box-sizing: border-box');
    expect(BUTTON).toContain('flex: 1 1 0');
    expect(BUTTON).toContain('min-width: 0');
    expect(ICON).toContain('flex: 0 0 2.5rem');
    expect(ICON_SVG).toContain('width: 1.25rem');
    expect(ICON_SVG).toContain('height: 1.25rem');
    // Сама иконка — inline-SVG в бандле: она уехала в страницу, а цвет у неё
    // `currentColor`, то есть палитра панели, а не свой оттенок (AD-53).
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('viewBox');
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('currentColor');
  });

  it('заголовок заметки в редакторе — ранг display, а не мелкий текст', () => {
    const title = /\.editor-title\s*\{[\s\S]*?\}/.exec(TEMPLATE)?.[0] ?? '';

    expect(title).toContain('font-size: 2.25rem');
    // Ранг `display` — тот же шаг шкалы, что у `h1` кита: заголовок крупнее
    // заголовков тела редактора (1.5rem / 1.25rem).
    expect(title).not.toContain('font-size: 1.375rem');
  });
});

describe('нативная обвязка плаки (CAP-2, CAP-3)', () => {
  it('страница оборачивает редактор контейнером с запасом под навигацию', () => {
    const wrapper = PAGE.indexOf('<EditorBottomPadded');
    const editor = PAGE.indexOf('<EditorHost');

    expect(wrapper).toBeGreaterThanOrEqual(0);
    expect(editor).toBeGreaterThan(wrapper);
    // Fallback-ветка без WebView остаётся без плаки: панель живёт только в
    // странице редактора (READ_ONLY_FALLBACK).
    expect(PAGE).toContain('fallback=');
  });

  it('отступ считает `shared/ui`, а не страница', () => {
    expect(PADDED).toContain('resolveEditorBottomClearance');
    expect(PADDED).toContain('useAppBottomInset');
    expect(PADDED).toContain('useKeyboardVisible');
    expect(PADDED).toContain('style={{ paddingBottom }}');
    // Числовой отступ — единственное, что этот контейнер добавляет: ни цвета,
    // ни второго скроллера в нём нет.
    expect(PADDED).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('ни одна кнопка панели не нарисована нативной разметкой (READ_ONLY_FALLBACK)', () => {
    const offenders: string[] = [];

    for (const file of walk(join(PROJECT_ROOT, 'src'))) {
      if (!file.endsWith('.tsx')) continue;

      const source = readFileSync(file, 'utf8');
      // Панель живёт только в собранной странице: в ветке read-only fallback
      // WebView нет, значит нет и плаки — форматировать нечего.
      if (source.includes('editor-format-') || source.includes('editor-toolbar')) {
        offenders.push(relative(PROJECT_ROOT, file));
      }
    }

    expect(offenders).toEqual([]);
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('editor-toolbar__button');
  });
});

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
