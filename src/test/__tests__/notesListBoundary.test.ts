/**
 * Границы экрана списка и корзины (E6-S8, AC6; AD-46, AD-50, AD-52).
 *
 * Рендерера в закреплённом стеке нет, поэтому разметка проверяется статически —
 * так же, как лист конфликта в E6-S6. Что доказывается сканом, а не обещанием:
 * - `testID`-контракт существует в разметке страницы: `notes-trash-open`,
 *   `notes-trash-list`, `note-restore`, `notes-trash-empty`;
 * - страница не импортирует `shared/lib` и не создаёт команды сама: создание и
 *   удаление идут только через публичные API `features/*`;
 * - в срезах действий нет таймеров и `NetInfo`, а контент не логируется;
 * - `pages`/`widgets` не импортируют движки (AD-50), правило Steiger не ослаблено.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];
const NOTES_LIST_PAGE = join(PROJECT_ROOT, 'src', 'pages', 'notes-list', 'ui', 'NotesListPage.tsx');
const PAGE_HEADER = join(PROJECT_ROOT, 'src', 'shared', 'ui', 'page-header', 'PageHeader.tsx');
const NOTE_CARD = join(PROJECT_ROOT, 'src', 'entities', 'note', 'ui', 'NoteCard.tsx');
const NOTE_CARD_SKELETON = join(
  PROJECT_ROOT,
  'src',
  'entities',
  'note',
  'ui',
  'NoteCardSkeleton.tsx',
);
const NOTE_TYPE_CHIP = join(PROJECT_ROOT, 'src', 'entities', 'note', 'ui', 'NoteTypeChip.tsx');
const NOTE_LIST_ROW = join(PROJECT_ROOT, 'src', 'entities', 'note', 'ui', 'NoteListRow.tsx');
const NOTE_SLICE_BARREL = join(PROJECT_ROOT, 'src', 'entities', 'note', 'index.ts');
const APP_TAB_BAR_HOST = join(PROJECT_ROOT, 'app', 'providers', 'AppTabBarHost.tsx');
const SYNC_NOTES = join(PROJECT_ROOT, 'src', 'shared', 'lib', 'sync', 'notes.ts');
const CREATE_NOTE = join(PROJECT_ROOT, 'src', 'features', 'create-note');
const DELETE_NOTE = join(PROJECT_ROOT, 'src', 'features', 'delete-note');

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

describe('разметка корзины и шапки папки (AC6; E8-S7, AC2)', () => {
  it('объявляет контрактные testID в странице', () => {
    const page = read(NOTES_LIST_PAGE);
    const host = read(APP_TAB_BAR_HOST);

    // Корзина теперь маршрут и пункт нижнего бара: её кнопка объявлена в
    // layout-хосте, а список, восстановление и пустое состояние — на странице.
    for (const testID of ['notes-trash-list', 'note-restore', 'notes-trash-empty']) {
      expect(page).toContain(testID);
    }

    // Бейдж папки стал подзаголовком общей шапки (header-contract.md): прежние
    // `notes-folder`/`notes-folder-label` заменены `page-header-subtitle` — сам
    // `testID` объявлен в срезе шапки, а страница передаёт в него имя папки и
    // подпись для скринридера. Это явная замена, а не потеря контракта.
    expect(page).toContain('<PageHeader');
    expect(page).toContain('subtitle={headerSubtitle}');
    expect(page).toContain('subtitleAccessibilityLabel={headerSubtitleAccessibilityLabel}');
    expect(read(PAGE_HEADER)).toContain("subtitle: 'page-header-subtitle'");

    // Старые идентификаторы бейджа не возвращаются: папка больше не отдельный
    // бейдж, и второй способ её подписать разошёлся бы с шапкой.
    for (const oldTestID of ['notes-folder', 'notes-folder-label']) {
      expect(page).not.toContain(`'${oldTestID}'`);
    }

    // Старых идентификаторов «активной области» нет: их возврат не должен
    // проходить молча мимо стража (E8-S7).
    for (const oldTestID of ['notes-active-workspace', 'notes-active-workspace-label']) {
      expect(page).not.toContain(oldTestID);
    }

    expect(host).toContain('notes-trash-open');
  });

  it('решает состояние чистой функцией, а не JSX', () => {
    const page = read(NOTES_LIST_PAGE);

    // Страница не сравнивает lifecycle и не считает «пусто ли»: решение приходит
    // из `resolveNotesListScreen`, а `trash-empty` — его вид.
    expect(page).toContain('resolveNotesListScreen');
    expect(page).toContain('trash-empty');
    expect(page).not.toContain("lifecycle === 'TOMBSTONED'");
  });

  it('не импортирует движок и берёт действия из публичных API срезов', () => {
    const page = read(NOTES_LIST_PAGE);
    const specifiers = importsOf(page);

    expect(specifiers.filter((specifier) => specifier.includes('shared/lib'))).toEqual([]);
    // Создание переехало в общий нижний бар (layout): страница больше не
    // инициирует его сама, но удаление остаётся её действием.
    expect(specifiers).not.toContain('@/features/create-note');
    expect(importsOf(read(APP_TAB_BAR_HOST))).toContain('@/features/create-note');
    expect(specifiers).toContain('@/features/delete-note');
    expect(
      specifiers.filter(
        (specifier) =>
          specifier.includes('features/') && !/^@\/features\/[^/]+$/.test(specifier),
      ),
    ).toEqual([]);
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

  it('не тянет heroui-native вне shared/ui (AD-52)', () => {
    const offenders: string[] = [];

    for (const directory of [
      join('src', 'pages'),
      join('src', 'widgets'),
      join('src', 'features'),
      join('src', 'entities'),
    ]) {
      for (const file of walk(join(PROJECT_ROOT, directory))) {
        if (!SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension))) continue;
        if (importsOf(read(file)).some((specifier) => specifier.includes('heroui-native'))) {
          offenders.push(projectPath(file));
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});

describe('действия и движок без таймеров и логирования контента (AC5, AC8; AD-39)', () => {
  it('не заводят своего retention-таймера и не тянут NetInfo', () => {
    const files = [SYNC_NOTES, ...sources(CREATE_NOTE), ...sources(DELETE_NOTE)];
    const forbidden = ['setTimeout', 'setInterval', 'NetInfo', 'netinfo'];
    const offenders: string[] = [];

    for (const file of files) {
      const source = read(file);

      for (const needle of forbidden) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('не логируют payload, контент и base64', () => {
    const files = [SYNC_NOTES, ...sources(CREATE_NOTE), ...sources(DELETE_NOTE)];
    const offenders = files.filter((file) => read(file).includes('console.'));

    expect(offenders.map(projectPath)).toEqual([]);
  });

  it('не импортируют репозиторий снапшота в обход контентного слоя', () => {
    const source = read(SYNC_NOTES);

    expect(source).not.toContain('snapshot/snapshotRepository');
    expect(source).not.toContain('from \'../content/snapshot');
  });
});

/*
 * Сетка карточек (CAP-3; `page-layouts.md`, «Список заметок»).
 *
 * Рендерера в стеке нет, поэтому контракт раскладки проверяется по исходникам:
 * сетка всегда двухколоночная в обычном списке, карточка несёт заголовок,
 * превью, чип и дату, меню стоит в слоте 40×40, а корзина остаётся построчной.
 * Комментарии не вырезаются намеренно: образцы классов и чисел — это и есть
 * проверяемый контракт, и они живут в коде, а не в прозе.
 */
describe('сетка карточек в списке заметок (CAP-3)', () => {
  it('страница включает сетку из двух колонок без masonry и с прежним низом', () => {
    const page = read(NOTES_LIST_PAGE);

    for (const needle of [
      'const NOTES_GRID_COLUMNS = 2;',
      'const NOTES_GRID_GAP = 12;',
      'const NOTES_GRID_TOP_PADDING = 12;',
      'const NOTES_GRID_CONTENT_PADDING_X = 16 - NOTES_GRID_GAP / 2;',
      'numColumns={inTrash ? 1 : NOTES_GRID_COLUMNS}',
      'masonry={false}',
      'contentContainerStyle={listContentStyle}',
      'paddingTop: NOTES_GRID_TOP_PADDING',
      'paddingHorizontal: NOTES_GRID_CONTENT_PADDING_X',
      'paddingBottom: scrollBottomPad',
    ]) {
      expect(page, needle).toContain(needle);
    }

    // Промежуток 12 собран отступами: 6 у обёртки элемента и 10 у контента дают
    // на экране 12 между колонками и 16 по краям.
    expect(page.split('className="flex-auto px-1.5 pb-3"')).toHaveLength(3);
  });

  it('список берёт карточку и карточный скелетон только из публичного API среза', () => {
    const page = read(NOTES_LIST_PAGE);
    const specifiers = importsOf(page);

    expect(specifiers).toContain('@/entities/note');
    expect(
      specifiers.filter((specifier) => specifier.startsWith('@/entities/note/')),
    ).toEqual([]);

    for (const needle of ['<NoteCard', '<NoteCardSkeleton', '<NoteListRow']) {
      expect(page, needle).toContain(needle);
    }

    // Сетка и карточка — только обычный список: строка корзины остаётся прежней.
    expect(page).toContain('if (mode === \'list\')');
    expect(page).toContain('<NoteListRowSkeleton bordered={bordered} />');
  });

  it('срез отдаёт карточку, скелетон и чип наружу', () => {
    const barrel = read(NOTE_SLICE_BARREL);

    for (const needle of [
      "export { NoteCard } from './ui/NoteCard';",
      "export { NoteCardSkeleton } from './ui/NoteCardSkeleton';",
      "export { NoteTypeChip } from './ui/NoteTypeChip';",
      "export { NoteListRow } from './ui/NoteListRow';",
    ]) {
      expect(barrel, needle).toContain(needle);
    }
  });

  it('карточка держит форму из page-layouts.md и контракт testID', () => {
    const card = read(NOTE_CARD);

    for (const needle of [
      'rounded-2xl border border-border bg-surface p-3 min-h-[148px]',
      'variant="subtitle" numberOfLines={2}',
      'variant="caption" tone="muted" numberOfLines={3}',
      'variant="hint" tone="muted"',
      'NoteTypeChip',
      'formatNoteCard',
      'note-row-type',
      'note-card',
      'note-row-menu-',
    ]) {
      expect(card, needle).toContain(needle);
    }

    // Меню — иконка 20 в слоте 40 с резервом 40 справа под заголовок.
    expect(card).toContain('h-10 w-10');
    expect(card).toContain('iconSize={20}');
    expect(card).toContain('pr-10');

    // Поток оптимистичного удаления сохранён: карточка принимает `exiting` и
    // зовёт `onExitComplete` после анимации.
    expect(card).toContain('exiting');
    expect(card).toContain('onExitComplete');
    expect(card).toContain('runOnJS(finishExit)');

    // Пометки строки переехали в карточку вместе со своими `testID`: без этих
    // проверок удаление двух `<Text>` оставило бы все стражи зелёными.
    expect(card).toContain('testID={view.notice.testID}');
    expect(card).toContain('testID={view.syncNotice.testID}');

    // Карточка целиком нажимается: без обработчика разметка статична, и тап
    // перестал бы открывать заметку.
    expect(card).toContain('onPress === undefined ? undefined : () => onPress(note.id)');
    expect(card).toContain('accessibilityRole="button"');
    expect(read(NOTES_LIST_PAGE)).toContain('onPress={openNote}');
  });

  it('чип рисует тип семантическими токенами и не выходит за половину карточки', () => {
    const chip = read(NOTE_TYPE_CHIP);

    for (const needle of [
      'max-w-[50%]',
      'numberOfLines={1}',
      'bg-accent',
      "accent: 'on-accent'",
      'border border-success bg-surface',
      'border border-border bg-surface',
      'formatNoteType(type)',
    ]) {
      expect(chip, needle).toContain(needle);
    }

    // Зелёный — контур, а не буквы: пара success/surface не проходит 4.5:1.
    expect(chip).not.toContain("'success-outline': 'on-accent'");
    expect(chip).toContain("'success-outline': 'default'");
  });

  it('скелетон повторяет размер карточки и остаётся в той же сетке', () => {
    const skeleton = read(NOTE_CARD_SKELETON);

    expect(skeleton).toContain('rounded-2xl border border-border bg-surface p-3 min-h-[148px]');
    expect(skeleton).toContain('note-card-skeleton');
  });

  it('страница сохраняет прежние testID и прежний поток удаления', () => {
    const page = read(NOTES_LIST_PAGE);

    for (const testID of [
      'notes-list',
      'notes-trash-list',
      'note-delete',
      'note-restore',
      'note-purge',
    ]) {
      expect(page, testID).toContain(testID);
    }

    for (const needle of [
      'beginDeleteExit(noteId)',
      "finalizeDeleteExit(noteId, 'anim')",
      "finalizeDeleteExit(noteId, 'delete')",
      'cancelDeleteExit(noteId)',
      'resolveRowPress',
      'onEndReached={hasMore ? handleEndReached : null}',
      'onViewableItemsChanged={handleViewableItemsChanged}',
      'useNoteContentPrefetch',
      'useNoteSyncStates',
      // Хвост догрузки: без этой передачи `loadMore` показал бы пустоту вместо
      // скелетонов, а модельный тест хвоста остался бы зелёным.
      'loadMoreSkeletonCount: LOAD_MORE_SKELETON_COUNT',
    ]) {
      expect(page, needle).toContain(needle);
    }
  });

  it('строка корзины не переделана: её бейдж и срок удаления на месте', () => {
    const row = read(NOTE_LIST_ROW);

    for (const needle of [
      'note-row-type',
      'workspaceBadge',
      'metaCaption',
      'onExitComplete',
      'EXIT_COLLAPSE_MS',
    ]) {
      expect(row, needle).toContain(needle);
    }
  });

  it('карточка стоит только в ветке обычного списка, а не в корзине', () => {
    const page = read(NOTES_LIST_PAGE);
    const start = page.indexOf("if (mode === 'list')");
    const end = page.indexOf('const trashView', start);

    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);

    const listBranch = page.slice(start, end);
    const trashBranch = page.slice(end);

    expect(listBranch).toContain('<NoteCard');
    expect(listBranch).not.toContain('<NoteListRow');
    expect(trashBranch).toContain('<NoteListRow');
    expect(trashBranch).not.toContain('<NoteCard');

    // Пустое состояние и ошибка рисуются без карточек и меню: у них своя ветка
    // и свой `testID`, а карточка живёт только в списке с данными.
    expect(page).toContain('<NotesListEmpty />');
    expect(page).toContain('notes-list-error');
  });

  it('слот меню не рисуется без меню и исчезает вместе с карточкой', () => {
    const card = read(NOTE_CARD);
    const page = read(NOTES_LIST_PAGE);

    expect(card).toContain('menuWithDismiss === undefined || exiting ? null :');
    expect(card).toContain('menuWithDismiss === undefined ? null :');
    // Черновик меню не получает: удаляемого у него ещё нет.
    expect(page).toContain('item.draft ? undefined :');
  });
});
