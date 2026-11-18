import { readFileSync } from 'node:fs';

import fsd from '@feature-sliced/steiger-plugin';
import { defineConfig, type Plugin, type Rule } from 'steiger';

interface FsFile {
  type: 'file';
  path: string;
}

interface FsFolder {
  type: 'folder';
  path: string;
  children: Array<FsFile | FsFolder>;
}

const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
const BOUNDED_LAYER = /[\\/]src[\\/](pages|widgets)[\\/]/;
const SHARED_LIB_IMPORT = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]([^'"]*shared\/lib[^'"]*)['"]/;

function collectSourceFiles(folder: FsFolder): string[] {
  const files: string[] = [];
  for (const child of folder.children) {
    if (child.type === 'file') {
      if (SOURCE_FILE.test(child.path)) files.push(child.path);
      continue;
    }
    files.push(...collectSourceFiles(child));
  }
  return files;
}

/**
 * AD-50: `pages` и `widgets` не импортируют движки `shared/lib` напрямую —
 * только публичные API `entities/*` и `features/*`.
 */
const pagesNoSharedLib: Rule = {
  name: 'local/pages-no-shared-lib',
  check(root: FsFolder) {
    const diagnostics: Array<{ message: string; location: { path: string; start: { line: number } } }> = [];
    for (const file of collectSourceFiles(root)) {
      if (!BOUNDED_LAYER.test(file)) continue;

      let content: string;
      try {
        content = readFileSync(file, 'utf8');
      } catch {
        continue;
      }

      content.split(/\r?\n/).forEach((line, index) => {
        const match = SHARED_LIB_IMPORT.exec(line);
        if (match === null) return;
        diagnostics.push({
          message: `Импорт движка "${match[1]}" из shared/lib запрещён в pages и widgets (AD-50): используйте публичные API entities/* и features/*.`,
          location: { path: file, start: { line: index + 1 } },
        });
      });
    }
    return { diagnostics };
  },
};

const localBoundaries: Plugin = {
  meta: { name: 'notespaces/local-boundaries', version: '1.0.0' },
  ruleDefinitions: [pagesNoSharedLib],
};

export default defineConfig([
  ...fsd.configs.recommended,
  localBoundaries,
  {
    rules: {
      'local/pages-no-shared-lib': 'error',
    },
  },
  {
    /*
     * AD-50: срез `entities/note` создан под первого реального потребителя —
     * экран списка, — и в этом эпике потребитель у него ровно один. Правило
     * `fsd/insignificant-slice` предлагает за такой срез «слить его со
     * страницей», но слияние как раз запрещено: страница не имеет права
     * импортировать движок `shared/lib/storage` (AD-50, AD-41). Поэтому шум
     * правила снят точечно — на уровне этого среза, а не всего слоя.
     */
    files: ['src/entities/note/**'],
    rules: {
      'fsd/insignificant-slice': 'off',
    },
  },
  {
    /*
     * AD-50, E2-S3: то же самое для `entities/workspace`. Срез читает активный
     * workspace пользователя и владеет обновлением проекции; его единственный
     * потребитель — тот же экран списка. Слить его со страницей нельзя:
     * страница не импортирует движок `shared/lib/sync` и не создаёт
     * HTTP-клиент — это ровно та композиция, которую AD-50 держит на слое
     * сущностей. Исключение снова точечное, на срез, а не на слой.
     */
    files: ['src/entities/workspace/**'],
    rules: {
      'fsd/insignificant-slice': 'off',
    },
  },
  {
    /*
     * AD-50, E4-S2: `widgets/editor-host` — первый срез слоя `widgets`, и его
     * потребитель ровно один: экран открытой заметки. Правило
     * `fsd/insignificant-slice` предлагает «слить срез со страницей», но это
     * прямо запрещено AC7 и NFR6: `react-native-webview` импортируется только
     * внутри `widgets/editor-host`, а страница обязана остаться без WebView и без
     * `shared/lib`. Поэтому шум снят точечно — на уровне этого среза, а не слоя
     * `widgets`: второй виджет, у которого будет свой второй потребитель,
     * получит правило как обычно. Правило `local/pages-no-shared-lib` (AD-50)
     * этим исключением не затрагивается.
     */
    files: ['src/widgets/editor-host/**'],
    rules: {
      'fsd/insignificant-slice': 'off',
    },
  },
  {
    /*
     * AD-50, E7-S4: `entities/occurrence` — модель авторитета checklist overlay.
     * Её потребитель появляется в E7-S7 (экран occurrence), поэтому до него у
     * среза нет ни одной ссылки, и правило `fsd/insignificant-slice` предлагает
     * «удалить срез». Это прямая противоположность AD-20/AD-50: правило «для
     * recurring `checked` в Yjs не читается, авторитетен overlay» обязано жить на
     * слое сущности, а не в движке `shared/lib` и не в странице (страница не
     * импортирует движки). Риск назван в `epics.md` E7 (№8) вместе с этим
     * смягчением: исключение точечное, на срез, а не на слой.
     */
    files: ['src/entities/occurrence/**'],
    rules: {
      'fsd/insignificant-slice': 'off',
    },
  },
  {
    /*
     * AD-50, E6-S6: `widgets/conflict-sheet` — второй срез слоя `widgets`, и его
     * потребитель ровно один: экран списка заметок. Правило
     * `fsd/insignificant-slice` предлагает «слить срез со страницей», но это
     * запрещено AC6 E6-S6: лист обязан иметь собственный `testID`-контракт и
     * статический страж, а `pages` не импортируют движки (AD-50). Поэтому шум
     * снят точечно — на срез, а не на слой: второй виджет с двумя потребителями
     * получит правило как обычно. `local/pages-no-shared-lib` не затрагивается.
     */
    files: ['src/widgets/conflict-sheet/**'],
    rules: {
      'fsd/insignificant-slice': 'off',
    },
  },
  {
    /*
     * AD-50, E7-S5: три среза экрана расписания — `entities/schedule` (модель и
     * UI подтверждённого расписания), `features/edit-schedule` (жест сохранения и
     * удаления) и `pages/note-schedule` (сам экран). У каждого ровно один
     * потребитель — страница, поэтому `fsd/insignificant-slice` предлагает
     * «слить срез со страницей». Слить нельзя: страница не имеет права
     * импортировать движки `shared/lib` (правило `local/pages-no-shared-lib`
     * ниже), а `entities/schedule` обязан читать `schedules` и outbox, то есть
     * именно то, что странице запрещено. Исключение — на три среза, а не на
     * слои `entities`/`features`/`pages`: у второго потребителя правило
     * вернётся как обычно.
     */
    files: [
      'src/entities/schedule/**',
      'src/features/edit-schedule/**',
      'src/pages/note-schedule/**',
    ],
    rules: {
      'fsd/insignificant-slice': 'off',
    },
  },
  {
    /*
     * AD-50, E7-S7: `features/skip-occurrence` и `features/toggle-checklist-item` —
     * действия пользователя над датой, и их потребитель ровно один: экран
     * расписания. `fsd/insignificant-slice` предлагает слить их со страницей, но
     * это прямо запрещено AD-50 и AD-41: страница не инициирует команды и не
     * импортирует движок, а `PATCH_OCCURRENCE` ставится именно срезом действия —
     * с той же дверью, что и в E7-S4, и с `baseVersion` из проекции, которую
     * странице читать нельзя (`local/pages-no-shared-lib`). Исключение точечное,
     * на два среза, а не на слой `features`: у второго потребителя правило
     * вернётся как обычно. `local/pages-no-shared-lib` не затрагивается — он и
     * есть причина, по которой срезы нельзя слить со страницей.
     */
    files: ['src/features/skip-occurrence/**', 'src/features/toggle-checklist-item/**'],
    rules: {
      'fsd/insignificant-slice': 'off',
    },
  },
  {
    /*
     * AD-50, E9-S2: `features/edit-checklist` — действия пользователя над
     * пунктами чек-листа, и потребитель у них ровно один: экран открытой заметки.
     * `fsd/insignificant-slice` предлагает слить срез со страницей, но это прямо
     * запрещено AD-50 и AD-41: страница не импортирует движок и не пишет в
     * документ, а действие обязано пройти порт сессии и единственную дверь записи
     * (`commitChecklistMutation`). Исключение точечное — на срез, а не на слой
     * `features`: у второго потребителя правило вернётся как обычно.
     * `local/pages-no-shared-lib` этим исключением не затрагивается: он и есть
     * причина, по которой срез нельзя слить со страницей.
     */
    files: ['src/features/edit-checklist/**'],
    rules: {
      'fsd/insignificant-slice': 'off',
    },
  },
  {
    /*
     * AD-50: `widgets/app-tab-bar` — раскладка навигации над списком, а не часть
     * страницы. Потребитель сегодня один (`pages/notes-list`), и
     * `fsd/insignificant-slice` предлагает слить срез со страницей; но бар — это
     * виджет по определению слоя: он не знает ни про SQLite, ни про сессию, и
     * обязан пережить переезд на другие экраны. Слияние протащило бы меню и
     * раскладку в `pages` и нарушило бы `local/pages-no-shared-lib`-разделение.
     * Исключение точечное — на срез, а не на слой `widgets`.
     */
    files: ['src/widgets/app-tab-bar/**'],
    rules: {
      'fsd/insignificant-slice': 'off',
    },
  },
  {
    /*
     * AD-50: `features/auth` — вход и выход. Потребители: страница входа
     * (`pages/sign-in`) и общий нижний бар в `app/providers` (бургер-меню).
     * Steiger считает только срезы и видит один ссылочный срез, но `app` — не
     * срез, а композиция; слияние с страницей входа протащило бы выход в экран,
     * который к нему не относится.
     */
    files: ['src/features/auth/**'],
    rules: {
      'fsd/insignificant-slice': 'off',
    },
  },
  {
    /*
     * AD-50, E6-S8 AC6: `features/create-note` и `features/delete-note` —
     * действия пользователя, и их потребитель ровно один: экран списка. Правило
     * `fsd/insignificant-slice` предлагает слить их со страницей, но это прямо
     * запрещено AC6 и AD-50: страница не инициирует создание/удаление и не
     * импортирует движок, а команды строят именно срезы действий. Поэтому шум
     * снят точечно — на два среза, а не на слой `features`: второй потребитель у
     * действия вернёт правило как обычно. `local/pages-no-shared-lib` (AD-50)
     * этим исключением не затрагивается — он и есть причина, по которой срезы
     * нельзя слить со страницей.
     */
    files: ['src/features/create-note/**', 'src/features/delete-note/**'],
    rules: {
      'fsd/insignificant-slice': 'off',
    },
  },
]);
