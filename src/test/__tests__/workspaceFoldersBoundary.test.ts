/**
 * Границы справочника папок (миграция v8; AD-24, AD-38, AD-50).
 *
 * Два обещания, которые нельзя удержать поведенческим тестом без рендерера, и
 * оба проверяются по исходникам — **без комментариев**: строка в комментарии не
 * доказывает вызов, и именно на такой ловушке прежний страж проходил вхолостую.
 *
 * 1. **Перевод один.** «Контрактная папка → вход справочника» объявлен ровно в
 *    одном месте — в хранилище (`toDirectoryInputs`), и модули вне хранилища его
 *    не импортируют. Проверяется весь `src`, а не один файл: обещание «ни в одном
 *    файле» обязано падать на любом файле. Импорт не сверяется по формату строки
 *    (`from '../storage'` против `from '@/shared/lib/storage'`) — сверяется, что
 *    имя приходит из хранилища и что своей копии перевода нет.
 * 2. **Экран областей действительно пишет справочник.** Строки эффекта
 *    проверяются на настоящем коде страницы: `rememberRows(rowsToRemember)`,
 *    где `rowsToRemember` собран из `workspaceDirectoryRows(list.phase,
 *    list.items)`. Удаление вызова из эффекта роняет этот тест, а не только
 *    комментарий рядом.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_ROOT = join(PROJECT_ROOT, 'src');
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

const STORAGE_REPOSITORY = 'src/shared/lib/storage/repositories/workspacesRepository.ts';
const WORKSPACES_PAGE = 'src/pages/workspaces/ui/WorkspacesPage.tsx';
const NOTES_LIST_PAGE = 'src/pages/notes-list/ui/NotesListPage.tsx';
const APP_TAB_BAR_HOST = 'app/providers/AppTabBarHost.tsx';

/** Все продовые исходники: тесты и тестовая инфраструктура исключены. */
function collectSources(directory: string): string[] {
  const files: string[] = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) {
      if (entry.name === '__tests__') {
        continue;
      }

      files.push(...collectSources(path));
      continue;
    }

    if (SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) {
      files.push(path);
    }
  }

  return files;
}

/**
 * Исходник без комментариев: страж смотрит на код, а не на прозу.
 *
 * Комментарии в этом репозитории объясняют решения и часто называют функции по
 * имени, поэтому поиск подстроки по сырому файлу доказывает только то, что автор
 * умеет писать комментарии.
 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

interface ImportStatement {
  readonly names: readonly string[];
  readonly from: string;
}

/** Импортные утверждения файла: имя → откуда, без сверки оформления строки. */
function importsOf(source: string): readonly ImportStatement[] {
  const statements: ImportStatement[] = [];
  const pattern = /import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"]([^'"]+)['"]/g;

  for (const match of source.matchAll(pattern)) {
    const names = (match[1] ?? '')
      .split(',')
      .map((name) => name.replace(/^\s*type\s+/, '').split(/\s+as\s+/)[0]?.trim() ?? '')
      .filter((name) => name !== '');

    statements.push({ names, from: match[2] ?? '' });
  }

  return statements;
}

function relativeToRoot(path: string): string {
  return relative(PROJECT_ROOT, path).split('\\').join('/');
}

describe('перевод папок в справочник один', () => {
  it('объявлен только в хранилище и нигде больше', () => {
    const offenders = collectSources(SOURCE_ROOT)
      .filter((path) => stripComments(readFileSync(path, 'utf8')).includes('function toDirectoryInputs'))
      .map(relativeToRoot);

    expect(offenders).toEqual([STORAGE_REPOSITORY]);
  });

  it('модули вне хранилища импортируют его из хранилища, а не объявляют заново', () => {
    const users = collectSources(SOURCE_ROOT).filter((path) => {
      const code = stripComments(readFileSync(path, 'utf8'));

      return code.includes('toDirectoryInputs(') && relativeToRoot(path) !== STORAGE_REPOSITORY;
    });

    expect(users.map(relativeToRoot)).toEqual(
      expect.arrayContaining(['src/shared/lib/sync/projection.ts']),
    );

    for (const path of users) {
      const statement = importsOf(stripComments(readFileSync(path, 'utf8'))).find(
        (entry) => entry.names.includes('toDirectoryInputs') && /(^|\/)storage$/.test(entry.from),
      );

      expect(statement, relativeToRoot(path)).toBeDefined();
    }
  });

  it('своей копии перевода нет ни в одном файле', () => {
    const offenders = collectSources(SOURCE_ROOT)
      .filter((path) => stripComments(readFileSync(path, 'utf8')).includes('toWorkspaceDirectoryInputs'))
      .map(relativeToRoot);

    expect(offenders).toEqual([]);
  });
});

describe('экран областей пишет справочник папок', () => {
  const page = stripComments(readFileSync(join(PROJECT_ROOT, WORKSPACES_PAGE), 'utf8'));

  it('строки пишутся из полного ответа списка, а не из строк экрана', () => {
    // Решение о фазе — в модели, а не в разметке: эффект получает его готовым.
    expect(page).toContain('workspaceDirectoryRows(list.phase, list.items)');
    expect(page).not.toContain('workspaceDirectoryRows(list.phase, list.rows)');
  });

  it('эффект зовёт запись справочника настоящим вызовом', () => {
    expect(page).toMatch(/rememberRows\s*\(\s*rowsToRemember\s*\)/);
    expect(page).toMatch(/useEffect\(\s*\(\)\s*=>\s*\{\s*rememberRows\(rowsToRemember\)/);
  });

  it('страж не вакуумен: страница и комментарии действительно есть', () => {
    const raw = readFileSync(join(PROJECT_ROOT, WORKSPACES_PAGE), 'utf8');

    // Анти-вакуум: если файл переехал или переименовался, проверки выше ничего
    // не доказывали бы.
    expect(raw).toContain('useWorkspaceDirectory');
    expect(raw).not.toBe(stripComments(raw));
  });
});

/*
 * Недоступная папка и подпись для незрячих (AC1–AC5).
 *
 * Рендерера нет, поэтому доказывается то, что видно по исходникам: решение о
 * состоянии принимает модель (`resolveScreenFolderState` /
 * `resolveCreateFolderAvailability`), страница объявляет контрактные `testID` и
 * берёт тексты из `COPY`, бар отменяет создание по `canCreate`. Файлы читаются
 * внутри каждого теста: снимок на сборке модуля показывал бы старый код.
 * Комментарии вырезаются — строка в прозе не доказывает ни вызов, ни литерал.
 */
describe('недоступная папка и подпись для незрячих', () => {
  function pageCode(): string {
    return stripComments(readFileSync(join(PROJECT_ROOT, NOTES_LIST_PAGE), 'utf8'));
  }

  function hostCode(): string {
    return stripComments(readFileSync(join(PROJECT_ROOT, APP_TAB_BAR_HOST), 'utf8'));
  }

  it('страница объявляет testID недоступной папки и обоих действий', () => {
    const page = pageCode();

    for (const testID of [
      'notes-list-folder-unavailable',
      'notes-list-folder-unavailable-back',
      'notes-list-folder-unavailable-trash',
    ]) {
      expect(page, testID).toContain(`'${testID}'`);
    }
  });

  it('тексты состояния берутся из COPY, а не собираются в разметке', () => {
    const page = pageCode();

    for (const key of [
      'folderUnavailableTitle',
      'folderUnavailableMessage',
      'folderUnavailableBack',
      'folderUnavailableTrash',
    ]) {
      expect(page, key).toContain(`COPY.notes.${key}`);
    }
  });

  it('действия уходят через replace: системный «назад» не возвращает на мёртвый экран', () => {
    const page = pageCode();

    expect(page).toContain('router.replace(ROUTES.workspaces)');
    expect(page).toContain('router.replace(ROUTES.trash)');
    // Действия идут пропсом действия, а не слотом повтора: у состояния
    // `canRetry: false` кнопка «Повторить» обещала бы несуществующий повтор.
    expect(page).toContain('actions={[');
  });

  it('состояние приходит из модели, а не считается в разметке', () => {
    const page = pageCode();

    expect(page).toContain('resolveScreenFolderState(');
    // Страница не перебирает жизненный цикл и не объявляет папку удалённой сама.
    expect(page).not.toContain('lifecycle');
    // И не заводит второго вида экрана: только флаг поверх workspace-missing.
    expect(page).toContain('folderGone');
  });

  it('подзаголовок шапки получает подпись для скринридера', () => {
    // Папка стала подзаголовком общей шапки (header-contract.md): подпись
    // для незрячих по-прежнему берётся из модели (`folderBadge`), а не
    // собирается в разметке, и уходит в шапку отдельным пропсом.
    const page = pageCode();

    expect(page).toContain('folderHeader?.accessibilityLabel');
    expect(page).toContain('subtitleAccessibilityLabel={headerSubtitleAccessibilityLabel}');
  });

  it('бар решает создание моделью, а не своей копией правила', () => {
    const host = hostCode();

    expect(host).toContain('resolveCreateFolderAvailability(');
    expect(host).toContain('isNotesFolderPath(pathname)');
    // «Какие пункты создания доступны» решает модель виджета, а не хост: в
    // разметке остаётся передача данных, и правило проверяется без рендера.
    expect(host).toContain('resolveCreateOptions({');
    // Видимость «+» — производное от пунктов, а не второе поле ответа.
    expect(host).toContain('showsCreateButton(createOptions)');
    expect(host).not.toContain('createOptions.visible');
    // Обработчик объявлен по каждому ключу модели: третий пункт не появится
    // молча, потому что `Record<CreateOptionKey, …>` не даст его пропустить.
    expect(host).toContain('Record<CreateOptionKey, () => void>');
    expect(host).toContain('createCommands[key]()');
    // Справочник импортируется из публичного API страницы, а не из её модели:
    // второе разбирание маршрута в `app` дало бы второй словарь путей (AD-50).
    const statement = importsOf(host).find((entry) =>
      entry.names.includes('resolveCreateFolderAvailability'),
    );

    expect(statement?.from).toBe('@/pages/notes-list');
  });
});

/*
 * Бейдж папки строки (AC3): решение модели, а не разметки.
 *
 * Рендерера нет, поэтому доказывается тем, что видно по исходникам: страница
 * зовёт `resolveNoteRowBadge`, строка рисует готовые пропсы и не собирает
 * подпись сама. Реверт к прежней форме (строка сама обрезает имя) роняет тест.
 */
describe('бейдж папки строки собирается моделью', () => {
  const ROW = 'src/entities/note/ui/NoteListRow.tsx';

  function pageCode(): string {
    return stripComments(readFileSync(join(PROJECT_ROOT, NOTES_LIST_PAGE), 'utf8'));
  }

  it('страница передаёт строке готовые пропсы бейджа', () => {
    expect(pageCode()).toContain('workspaceBadge={resolveNoteRowBadge({');
  });

  it('строка рисует пропсы и не решает про имя, иконку или подпись', () => {
    const row = stripComments(readFileSync(join(PROJECT_ROOT, ROW), 'utf8'));

    for (const reference of [
      'workspaceBadge.visible',
      'workspaceBadge.label',
      'workspaceBadge.icon',
      'workspaceBadge.accessibilityLabel',
    ]) {
      expect(row, reference).toContain(reference);
    }

    // Ни обрезки, ни сборки подписи, ни литерала иконки: это дело модели.
    expect(row).not.toContain('workspaceLabel');
    expect(row).not.toContain("folder-outline");
    expect(row).not.toContain('folderA11y');
    expect(row).not.toContain('slice(');
  });

  it('страж не вакуумен: строка существует и действительно читается', () => {
    const raw = readFileSync(join(PROJECT_ROOT, ROW), 'utf8');

    expect(raw).toContain('NoteListRow');
    expect(raw).not.toBe(stripComments(raw));
  });
});

