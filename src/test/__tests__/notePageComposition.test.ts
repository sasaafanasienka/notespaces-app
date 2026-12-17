/**
 * Композиция открытой заметки и единственный вход в расписание (CAP-4, CAP-5;
 * `page-layouts.md`, `header-contract.md`).
 *
 * Рендерера в закреплённом стеке нет, поэтому композиция проверяется по
 * исходникам — **без комментариев**: строка в прозе не доказывает ни элемента,
 * ни порядка. Что доказывается сканом:
 * - роль `display` существует на существующем масштабе (`h1`), а прежние роли
 *   текста не переписаны;
 * - заголовок заметки — `display` в 2–3 строки, тело — `body` с промежутком 12;
 * - мета-строка «чип + дата» стоит над заголовком, а в правке — нативно над
 *   `EditorBottomPadded`, то есть вне WebView;
 * - вход в расписание ровно один на состояние: в шапке, пока панели нет, и
 *   восьмой кнопкой панели, когда редактор смонтирован;
 * - кнопки AI Edit нет ни на одном экране;
 * - UI-сообщение даты разбирается до контентного моста;
 * - полоски и состояния CAP-6 остаются на месте.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { EDITOR_WEB_BUNDLE_HTML } from '../../../assets/editor/editor-web.bundle';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

const NOTE_VIEW_PAGE = join(PROJECT_ROOT, 'src', 'pages', 'note-view', 'ui', 'NoteViewPage.tsx');
const TEXT = join(PROJECT_ROOT, 'src', 'shared', 'ui', 'text', 'Text.tsx');
const NOTE_TITLE = join(PROJECT_ROOT, 'src', 'entities', 'note', 'ui', 'NoteTitle.tsx');
const NOTE_BODY = join(PROJECT_ROOT, 'src', 'entities', 'note', 'ui', 'NoteBody.tsx');
const EDITOR_HOST = join(PROJECT_ROOT, 'src', 'widgets', 'editor-host', 'ui', 'EditorHost.tsx');
const EDITOR_CONFIG = join(PROJECT_ROOT, 'src', 'shared', 'config', 'editor.ts');
const TEMPLATE = join(PROJECT_ROOT, 'editor-web', 'index.html');
const TOOLBAR = join(PROJECT_ROOT, 'editor-web', 'src', 'toolbar.ts');

function read(file: string): string {
  return readFileSync(file, 'utf8');
}

/** Исходник без комментариев: страж смотрит на код, а не на прозу. */
function codeOf(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function code(file: string): string {
  return codeOf(read(file));
}

const PAGE = code(NOTE_VIEW_PAGE);

describe('роль display на существующем масштабе (CAP-4)', () => {
  it('Text объявляет display как h1 кита и не трогает прежние роли', () => {
    const text = code(TEXT);

    // `h1` кита — `--text-4xl`: существующий шаг шкалы, новых размеров нет.
    expect(text).toMatch(/display:\s*"h1"/);
    expect(text).toMatch(/variant:\s*\{[\s\S]*?display:/);
    // Закоммиченные права чужие: tracking и font-medium у title/subtitle
    // сохраняются дословно (KEEP из спеки).
    expect(text).toContain('title: "tracking-[0.5px] font-medium"');
    expect(text).toContain('subtitle: "tracking-[0.3px]"');
    expect(text).toContain('title: "h2"');
    // Ни одного пиксельного размера шрифта: масштаб задаёт кит.
    expect(text).not.toMatch(/text-\[[0-9]+px\]/);
  });

  it('заголовок заметки — display в 2–3 строки, тело — body с промежутком 12', () => {
    const title = code(NOTE_TITLE);
    const body = code(NOTE_BODY);

    expect(title).toContain('variant="display"');
    expect(title).toContain('numberOfLines={3}');
    expect(title).toContain('testID="note-title"');
    // Пустой заголовок по-прежнему не рисуется: мета-строка и тело остаются.
    expect(title).toContain("title.trim() === ''");
    expect(body).toContain('gap="md"');
    expect(body).toContain("variant={block.kind === 'heading' ? 'title' : 'body'}");
  });
});

describe('шапка во всех состояниях (CAP-1, CAP-6)', () => {
  it('шапка стоит до ветвлений состояния и не прячется ими', () => {
    const header = PAGE.indexOf('<PageHeader');
    const loading = PAGE.indexOf("view.kind === 'loading' ?");
    const unavailable = PAGE.indexOf("view.kind === 'unavailable' ?");
    const error = PAGE.indexOf("view.kind === 'error' ?");
    const checklist = PAGE.indexOf("view.kind === 'checklist' ?");
    const content = PAGE.indexOf("view.kind === 'content' ?");

    expect(header).toBeGreaterThanOrEqual(0);
    for (const branch of [loading, unavailable, error, checklist, content]) {
      expect(header).toBeLessThan(branch);
    }
  });
});

describe('мета-строка «чип + дата» (CAP-4)', () => {
  it('чип и дата собираются из существующих данных', () => {
    // Чип — тот же компонент, что в сетке списка (стори 2); подпись типа он
    // берёт из `formatNoteType`, страница подпись не сочиняет.
    expect(PAGE).toContain('<NoteTypeChip');
    expect(PAGE).toContain('formatNoteDate(updatedAt)');
    // Дата — из уже прочитанной строки `notes`, второго источника нет.
    expect(PAGE).toContain('updatedAt={note.updatedAt}');
    expect(PAGE).toContain('type={noteTypeValue}');
    // Тип приводится существующим маппингом движка, а не вторым списком
    // `TEXT`/`CHECKLIST` в разметке (AD-38).
    expect(PAGE).toContain('toNoteTypeValue(note.noteType)');
    expect(PAGE).not.toContain("note.noteType === 'TEXT'");
  });

  it('стоит над заголовком во всех трёх видах контента', () => {
    const metaUsages = PAGE.split('<NoteMetaRow').length - 1;
    const titles = PAGE.split('<NoteTitle').length - 1;
    const stripes = PAGE.split('<NoteViewStripes').length - 1;

    // Одно объявление компонента и три потребителя: чек-лист, read-only, правка.
    expect(metaUsages).toBe(3);
    expect(titles).toBe(3);
    expect(stripes).toBe(3);
    // Предупреждения состояния остаются первыми (CAP-6), мета-строка идёт
    // следом и непосредственно перед заголовком.
    expect(PAGE.indexOf('<NoteViewStripes')).toBeLessThan(PAGE.indexOf('<NoteMetaRow'));
    expect(PAGE.indexOf('<NoteMetaRow')).toBeLessThan(PAGE.indexOf('<NoteTitle'));
  });

  it('в режиме правки стоит нативно над WebView, а не внутри него', () => {
    const metaBeforeEditor = PAGE.lastIndexOf('<NoteMetaRow');
    const padded = PAGE.indexOf('<EditorBottomPadded');
    const editorHost = PAGE.indexOf('<EditorHost');

    // Мета-строка — часть страницы: она стоит до контейнера, в котором живёт
    // WebView, значит не может быть нарисована бандлом редактора.
    expect(metaBeforeEditor).toBeGreaterThanOrEqual(0);
    expect(padded).toBeGreaterThan(metaBeforeEditor);
    expect(editorHost).toBeGreaterThan(padded);
    expect(EDITOR_WEB_BUNDLE_HTML).not.toContain('note-view-meta');
    expect(EDITOR_WEB_BUNDLE_HTML).not.toContain('note-view-type');
  });

  it('у черновика дата отсутствует, а чип остаётся', () => {
    // `updatedAt === null` — строки `notes` ещё нет: пустая дата была бы дырой.
    expect(PAGE).toContain('updatedAt === null ? null :');
  });
});

describe('ровно один вход в расписание на состояние (CAP-5)', () => {
  it('кнопка шапки существует ровно одна и скрыта при панели', () => {
    expect(PAGE.split('testID="note-schedule-open"').length - 1).toBe(1);
    expect(PAGE).toContain('{hasEditor ? null : (');
    // Условие панели — то же, что у ветки редактора: два входа одновременно
    // невозможны, и ни одно состояние не остаётся без входа.
    expect(PAGE).toContain("view.kind === 'content' && view.showEditor && note.editor !== null");
    expect(PAGE).toContain('note.editor === null || !view.showEditor');
  });

  it('маршрут открывает только существующий экран расписания', () => {
    // Адрес — из реестра маршрутов, а не литерал; пуш один.
    expect(PAGE).toContain('pathname: NOTE_SCHEDULE_ROUTE');
    // E11-S7 adds exactly one navigation: «Open copy» opens the ordinary copy
    // note via the existing NOTE_ROUTE; the schedule entry stays single.
    expect(PAGE.split('pathname: NOTE_SCHEDULE_ROUTE').length - 1).toBe(1);
    expect(PAGE.split('pathname: NOTE_ROUTE').length - 1).toBe(1);
    expect(PAGE.split('router.push(').length - 1).toBe(2);
    expect(PAGE).not.toContain("'/note/");
  });

  it('панель получает жест пропсом, а не пишет в документ', () => {
    expect(PAGE).toContain('onOpenSchedule={openSchedule}');
    const toolbar = code(TOOLBAR);

    expect(toolbar).toContain("item.key === 'date'");
    expect(toolbar).toContain('openSchedule');
    // Дата не переключатель: список переключателей остаётся из шести форматов,
    // поэтому `toolbarCommand` (тип `EditorFormatKey`) её не принимает.
    expect(toolbar).toMatch(
      /EDITOR_TOGGLE_KEYS = \['h1', 'h2', 'bold', 'italic', 'underline', 'strike'\] as const/,
    );
  });

  it('кнопки AI Edit нет ни на одном экране', () => {
    for (const source of [PAGE, code(TEMPLATE), code(TOOLBAR), EDITOR_WEB_BUNDLE_HTML]) {
      expect(source.toLowerCase()).not.toContain('ai edit');
      expect(source.toLowerCase()).not.toContain('ai-edit');
    }
  });
});

describe('UI-сообщение даты и граница моста (CAP-5)', () => {
  it('разбирается до контентного моста', () => {
    const host = code(EDITOR_HOST);

    expect(host).toContain('parseEditorUiMessage');
    expect(host).toContain('onOpenSchedule');
    expect(host.indexOf('parseEditorUiMessage')).toBeLessThan(host.indexOf('controller.handleMessage('));
    // Незнакомое действие не уходит в контентный разбор.
    expect(host).toContain("if (action === 'open-schedule')");
  });

  it('контентный конверт не расширен', () => {
    const config = code(EDITOR_CONFIG);

    expect(config).toContain("export const EDITOR_BRIDGE_MESSAGE_TYPES = ['ready', 'document', 'update', 'end'] as const;");
    expect(config).toContain('EDITOR_UI_MESSAGE_TYPE');
    expect(config).toContain('EDITOR_UI_ACTIONS');
  });
});

describe('view-first композиция 2.0.0 (E11-S2)', () => {
  it('mounts the TEXT editor only through the edit mode, never through note.editable', () => {
    expect(PAGE).not.toContain('note.editor !== null && note.editable');
    expect(PAGE).not.toContain('!note.editable');
    expect(PAGE.split('<EditorHost').length - 1).toBe(1);
    expect(PAGE).toContain('view.showEditor');
    expect(PAGE).toContain('<EditorBottomPadded');
    // Редакторская ветка — только после решения модели о режиме.
    expect(PAGE.indexOf('view.showEditor')).toBeLessThan(PAGE.indexOf('<EditorHost'));
  });

  it('renders checklist controls only in interactive editing mode', () => {
    expect(PAGE).toContain('view.showChecklistControls ?');
    expect(PAGE).toContain('interactive={false}');

    const readOnlyBranch = PAGE.slice(PAGE.indexOf('interactive={false}'));
    for (const control of [
      'ChecklistItemTextInput',
      'AddItemButton',
      'MoveItemButton',
      'ToggleItemButton',
      'ChecklistItemDeleteButton',
    ]) {
      expect(readOnlyBranch, `${control} must not be mounted in the view branch`).not.toContain(
        control,
      );
    }
  });

  it('renders mode statuses under the header with live-region text and no second action', () => {
    expect(PAGE).toContain('NoteEditNotices');
    expect(PAGE).toContain('accessibilityLiveRegion="polite"');
    for (const testID of [
      'note-view-edit-pending',
      'note-view-edit-busy',
      'note-view-edit-race-lost',
    ]) {
      expect(PAGE).toContain(testID);
    }
    // Одно действие режима: модель отдаёт ровно один testID за состояние.
    expect(PAGE).toContain('view.editAction.testId');
    expect(PAGE.split('EditModeAction').length - 1).toBeGreaterThanOrEqual(2);
  });

  it('shows the busy/pending/race texts from COPY, not literals in JSX', () => {
    expect(PAGE).not.toContain('Requesting edit access');
    expect(PAGE).not.toContain('Edited by');
    expect(PAGE).not.toContain('Open on another device');
    expect(PAGE).not.toContain('Someone else started editing');
  });
});

describe('состояния CAP-6 остаются на месте', () => {
  it('полоски предела, read-only и коллизии не спрятаны', () => {
    expect(PAGE).toContain('"note-view-document-too-large"');
    expect(PAGE).toContain('"note-view-editor-read-only"');
    expect(PAGE).toContain('CHECKLIST_ACTION_TEST_IDS.collision');
    expect(PAGE).toContain('{view.readOnlyText}');
    expect(PAGE).toContain('testID="note-view-empty"');
    // Второй полоски и второго заголовка состояния не появилось.
    expect(PAGE.split('note-view-editor-read-only').length - 1).toBe(1);
  });

  it('панель и шапка не заменяют состояние баннером', () => {
    expect(PAGE).not.toContain('SessionNotice');
    expect(PAGE).not.toContain('refreshBanner');
  });
});
