/**
 * Границы эпика E10 (E10-S5, AC2, AC3, AC4, AC5; AD-33, AD-39, AD-44, AD-50,
 * AD-52, AD-53).
 *
 * Что доказывается здесь, а не обещанием. S1–S4 добавили поведение; этот файл
 * утверждает **отсутствие** того, чего быть не должно, и делает это двумя
 * способами: сканом исходников (там, где правило нарушается тихой привычкой) и
 * поведением (там, где скан вакуумен).
 *
 * - **Awareness не персистится.** Ни таблицы, ни колонки, ни миграции, ни строки:
 *   в `src/shared/lib/storage` и в SQL нет слова `awareness`, а слово в продовом
 *   `src` живёт ровно в девяти файлах (протокол, realtime, сессия) — второго
 *   источника нет. Поведенчески: настоящий движок с настоящими awareness-кадрами
 *   не меняет счётчики всех восьми таблиц и не создаёт таблицу awareness.
 * - **Нет UI присутствия.** R7 — про сходимость, не про присутствие (спина
 *   `:515`): ни `note-presence-*`, ни аватаров, ни списка «кто здесь»; `cursor`
 *   встречается только как курсор пагинации, а не как курсор соавтора.
 * - **Слои и стиль.** `pages`/`widgets` не импортируют `shared/lib`;
 *   `getAwareness` не поднимается выше `entities`; число клиентов — поле снимка
 *   (`checklistPeers`) и один пропс на странице; политика перестановки объявлена
 *   один раз; `heroui-native` и `StyleSheet.create` — только `shared/ui`, hex —
 *   только там же (AD-50, AD-52, AD-53).
 * - **Steiger не ослаблен.** `local/pages-no-shared-lib` объявлен ошибкой;
 *   `fsd/insignificant-slice` выключается только точечно, файлами.
 * - **Тесты эпика без сети и без рендерера.** `fetch`/`WebSocket` бросают (проверено
 *   вызовом, а не чтением setup), в `package.json` нет рендерера, а тесты эпика не
 *   заводят второго транспорта: сеть и сокеты в продукте создаются ровно в двух
 *   файлах, в тестах — только `FakeWebSocket`/`FakeSyncServer`/`LoopbackTransport`.
 * - **Conformance исполняется, неисполнимое названо (AD-44).** Строки `yjsSchema`
 *   и `realtimeFrames` исполняются на путях эпика; серверная половина названа с
 *   причиной, а не выдана за проверенную.
 *
 * Тест живёт в `src/test`, потому что смотрит сразу на движок, слои, конфиг,
 * зависимости и контракт: граница нарушается появлением вызова в любом из них.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { encodeFrame } from '@/protocol/frames';
import { createHarness, remoteAwarenessUpdate } from '@/shared/lib/realtime/__tests__/harness';
import { SESSION_SCOPED_TABLES } from '@/shared/lib/session/wipe';
import { insertMany, type Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_ROOT = join(PROJECT_ROOT, 'src');
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

/** Идентификаторы стенда. Строки намеренно не зависят от данных теста. */
const NOTE_ID = 'note-e10-s5-boundaries';
const WORKSPACE_ID = 'workspace-e10-s5-boundaries';

const MANIFEST = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf8')) as {
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
};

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

function read(file: string): string {
  return readFileSync(file, 'utf8');
}

/** Тестовый файл: `__tests__` или `src/test` — там свои правила и свои литералы. */
function isTestFile(file: string): boolean {
  const path = relative(SOURCE_ROOT, file).replaceAll('\\', '/');

  return (
    path.includes('__tests__') ||
    path.startsWith('test/') ||
    file.endsWith('.test.ts') ||
    file.endsWith('.test.tsx')
  );
}

/** Продовые файлы: без тестов — они не граница продукта. */
function productFiles(target: string = SOURCE_ROOT): string[] {
  const files = target.endsWith('.ts') || target.endsWith('.tsx') ? [target] : walk(target);

  return files.filter(
    (file) => SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension)) && !isTestFile(file),
  );
}

function projectPath(file: string): string {
  return relative(PROJECT_ROOT, file).replaceAll('\\', '/');
}

/**
 * Код без комментариев.
 *
 * Объяснения прямо пишут «аватаров и курсоров здесь нет» и «awareness не в
 * SQLite» — и это правда. Страж обязан мерить код, а не прозу: иначе он либо
 * запрещает объяснять границу, либо зелёный на файле, который её нарушает.
 */
function codeOf(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

/** Файлы, в коде которых срабатывает регулярное выражение. */
function matchingFiles(files: readonly string[], pattern: RegExp): string[] {
  return files
    .filter((file) => pattern.test(codeOf(read(file))))
    .map(projectPath)
    .sort();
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

/**
 * Девять продовых файлов, где слово `awareness` законно.
 *
 * Это протокол (`src/protocol/`), сигнал (`shared/lib/realtime`) и поле снимка
 * сессии (`entities/note/model/noteSession.ts`). Список закрыт намеренно: новый
 * файл со словом `awareness` означал бы второй источник присутствия — кэш,
 * колонку, «историю» — и обязан появиться в диффе стража, а не в тишине.
 */
const AWARENESS_FILES = [
  'src/entities/note/model/noteSession.ts',
  'src/protocol/awareness.ts',
  'src/protocol/frames.ts',
  'src/protocol/golden/vectors.ts',
  'src/protocol/index.ts',
  'src/protocol/limits.ts',
  'src/shared/lib/realtime/awareness.ts',
  'src/shared/lib/realtime/engine.ts',
  'src/shared/lib/realtime/index.ts',
];

/** Продуктовый `src` без тестов — база почти каждого скана ниже. */
const PRODUCT = productFiles();

describe('E10: awareness не персистится (AC2; AD-33, AD-41)', () => {
  it('не встречается ни в хранилище, ни в миграциях', () => {
    const storage = productFiles(join(SOURCE_ROOT, 'shared', 'lib', 'storage'));
    const offenders: string[] = [];

    expect(storage.length).toBeGreaterThan(20);

    for (const file of storage) {
      // Здесь читается весь файл, а не только код: `awareness` в комментарии
      // миграции — уже заявка на схему, а не объяснение границы.
      if (read(file).toLowerCase().includes('awareness')) offenders.push(projectPath(file));
    }

    expect(offenders).toEqual([]);
  });

  it('не попадает ни в один SQL в `src`', () => {
    const sqlWithAwareness = /(?:INSERT\s+INTO|CREATE\s+TABLE|CREATE\s+INDEX|ALTER\s+TABLE|SELECT\b)[^;'"`\n]{0,120}awareness/i;

    expect(matchingFiles(PRODUCT, sqlWithAwareness)).toEqual([]);
  });

  it('живёт ровно в девяти продовых файлах — второго источника нет', () => {
    // Анти-вакуум: обход обязан найти продуктовые файлы, иначе скан ничего не значит.
    expect(PRODUCT.length).toBeGreaterThan(150);

    expect(matchingFiles(PRODUCT, /awareness/i)).toEqual(AWARENESS_FILES);
  });

  it('не меняет ни одной строки в настоящей SQLite и не создаёт таблицу awareness', async () => {
    const database = await openTestDatabase();
    const harness = createHarness();

    try {
      // Засеянная заметка делает проверку «не изменилось» непустой: сравнивать
      // нули с нулями значило бы не проверять ничего.
      await insertMany(database.driver, [
        {
          id: NOTE_ID,
          workspaceId: WORKSPACE_ID,
          type: 'CHECKLIST',
          lifecycle: 'READY',
          noteGeneration: 1,
          version: 1,
          updatedAt: '2026-11-17T00:00:00.000Z',
        },
      ]);

      expect(database.schemaVersion).toBe(8);

      const before = await tableCounts(database);

      const handle = await harness.openAndConnect();
      expect(handle.getStatus().status).toBe('connected');

      const socket = harness.sockets[0];
      if (socket === undefined) throw new Error('harness: no socket has been created');

      // Входящее присутствие чужого клиента и продление собственного: оба кадра
      // проходят через настоящий движок, но не через контентный путь.
      socket.receive(
        encodeFrame(
          { frameType: 'AWARENESS', payload: remoteAwarenessUpdate(4242, {}) },
          { direction: 'server-to-client' },
        ),
      );
      await harness.flush();
      expect(handle.getAwareness().size).toBe(1);

      harness.timers.runDelay(25_000);
      await harness.flush();
      expect(harness.server.receivedAwareness.length).toBeGreaterThanOrEqual(2);

      const after = await tableCounts(database);

      expect(after).toEqual(before);
      expect(after.notes).toBe(1);

      const schema = await database.driver.getAll<{
        name: string;
        type: string;
        sql: string | null;
      }>('SELECT name, type, sql FROM sqlite_master');

      // Таблица, колонка и индекс искались бы здесь: схема — единственное место,
      // где осело бы «присутствие для истории».
      expect(schema.filter((row) => `${row.name} ${row.sql ?? ''}`.toLowerCase().includes('awareness'))).toEqual(
        [],
      );
      expect(schema.some((row) => row.type === 'table' && row.name === 'awareness')).toBe(false);
    } finally {
      harness.destroy();
      await database.close();
    }
  });

  it('держит схему v8 и те же девять таблиц положительно, а не отсутствием падений', () => {
    const migrations = productFiles(join(SOURCE_ROOT, 'shared', 'lib', 'storage', 'migrations'));

    // Десять файлов: `0001…0008` + `index.ts` + `migrate.ts`. Девятая таблица
    // потребовала бы девятой миграции.
    expect(migrations.map((file) => relative(PROJECT_ROOT, file).replaceAll('\\', '/')).sort()).toEqual([
      'src/shared/lib/storage/migrations/0001_init.ts',
      'src/shared/lib/storage/migrations/0002_yjs_snapshot.ts',
      'src/shared/lib/storage/migrations/0003_yjs_updates.ts',
      'src/shared/lib/storage/migrations/0004_outbox.ts',
      'src/shared/lib/storage/migrations/0005_access_revocations.ts',
      'src/shared/lib/storage/migrations/0006_schedules.ts',
      'src/shared/lib/storage/migrations/0007_occurrences.ts',
      'src/shared/lib/storage/migrations/0008_workspaces.ts',
      'src/shared/lib/storage/migrations/index.ts',
      'src/shared/lib/storage/migrations/migrate.ts',
    ]);

    expect([...SESSION_SCOPED_TABLES]).toEqual([
      'notes',
      'yjs_snapshot',
      'yjs_updates',
      'sync_state',
      'outbox',
      'access_revocations',
      'schedules',
      'occurrences',
      'workspaces',
    ]);

    // Положительные проверки, на которые AC ссылается, стоят на месте и
    // действительно утверждают v8 и список таблиц (а не «не упало»).
    const infrastructure = read(join(SOURCE_ROOT, 'test', '__tests__', 'testInfrastructure.test.ts'));

    expect(infrastructure).toContain('expect(db.schemaVersion).toBe(8)');
    expect(infrastructure).toContain("SELECT name FROM sqlite_master WHERE type = 'table'");
    expect(read(join(SOURCE_ROOT, 'shared', 'lib', 'storage', 'migrations', '__tests__', 'migrations.test.ts')))
      .toContain('LATEST_SCHEMA_VERSION');
  });
});

describe('E10: UI присутствия не появился (AC3; R7 — сходимость, не присутствие)', () => {
  it('не заводит ни одного `testID` присутствия и ни одного аватара', () => {
    const all = PRODUCT.map((file) => codeOf(read(file))).join('\n');

    for (const forbidden of [
      'note-presence-',
      'presence-avatar',
      'presence-cursor',
      'avatar',
      'кто здесь',
      'who is here',
    ]) {
      expect(all.toLowerCase(), forbidden).not.toContain(forbidden.toLowerCase());
    }
  });

  it('держит `cursor` курсором пагинации, а не курсором соавтора', () => {
    // `cursor` — легальное слово контракта (`sync_state.cursor`, страницы pull).
    // Запрещён только контекст присутствия рядом с ним.
    const presenceCursor = /(?:awareness|presence)[^\n]{0,60}cursor|cursor[^\n]{0,60}(?:awareness|presence)/i;

    expect(matchingFiles(PRODUCT, presenceCursor)).toEqual([]);
  });

  it('не заводит нового экрана или маршрута под совместную правку', () => {
    const routes = readdirSync(join(PROJECT_ROOT, 'app'), { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.tsx'))
      .map((name) => name.replaceAll('\\', '/'))
      .sort();

    // Набор маршрутов расширен не под совместную правку: появились `trash`
    // (корзина стала маршрутом нижнего бара), layout-хост бара и маршрут папки
    // `workspace/[workspaceId]/notes` (E8-S7: скоуп из пути). Маршрута
    // `workspaces` в списке нет: корень показывает список областей, и второй
    // адрес того же экрана снят (единственная точка входа). Совместная правка
    // по-прежнему живёт внутри существующего экрана заметки. `calendar` добавлен
    // стори 1 календаря: пункт нижнего бара ведёт на отдельный экран дат, и это
    // снова не повод заводить новую поверхность совместной правки.
    expect(routes).toEqual([
      '_layout.tsx',
      'calendar.tsx',
      'dev-content.tsx',
      'dev-seed.tsx',
      'index.tsx',
      'invite.tsx',
      'note/[noteId].tsx',
      'note/[noteId]/schedule.tsx',
      'providers/AppTabBarHost.tsx',
      'providers/index.tsx',
      'sign-in.tsx',
      'trash.tsx',
      'workspace/[workspaceId].tsx',
      'workspace/[workspaceId]/notes.tsx',
    ]);
  });
});

describe('E10: слои и один источник числа клиентов (AC3; AD-50)', () => {
  it('держит `pages` и `widgets` без импортов `shared/lib`', () => {
    const offenders: string[] = [];

    for (const directory of [join(SOURCE_ROOT, 'pages'), join(SOURCE_ROOT, 'widgets')]) {
      for (const file of productFiles(directory)) {
        for (const specifier of importsOf(read(file))) {
          if (specifier.includes('shared/lib')) offenders.push(`${projectPath(file)}: ${specifier}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('не логирует присутствие: файлы со словом awareness не зовут console', () => {
    const consoleCall = /console\.(?:log|info|warn|error|debug|trace)\s*\(/;
    const offenders = productFiles().filter((file) => {
      const code = codeOf(read(file));

      return /awareness/i.test(code) && consoleCall.test(code);
    });

    // AD-39: состояние awareness, как и контент, в лог не уходит. Ни одного
    // `console.*` рядом с сигналом присутствия нет.
    expect(offenders.map(projectPath)).toEqual([]);
  });

  it('держит сигнальный и контентный путь эпика без `console.*` вообще', () => {
    // Файлы, которые эпик меняет: сигнал, порт сессии, контентный путь чек-листа.
    const epicPath = [
      ...productFiles(join(SOURCE_ROOT, 'shared', 'lib', 'realtime')),
      ...productFiles(join(SOURCE_ROOT, 'shared', 'lib', 'content', 'checklist')),
      ...productFiles(join(SOURCE_ROOT, 'shared', 'lib', 'content', 'tail')),
      join(SOURCE_ROOT, 'entities', 'note', 'model', 'noteSession.ts'),
      join(SOURCE_ROOT, 'entities', 'note', 'model', 'checklistMutations.ts'),
    ];

    expect(epicPath.length).toBeGreaterThan(10);
    expect(matchingFiles(epicPath, /console\./)).toEqual([]);
  });

  it('не пускает `getAwareness` выше `entities`', () => {
    // Снимок движка читается ровно в двух файлах: сигнал публикует число клиентов
    // (`engine.ts`), сессия кладёт его в снимок (`noteSession.ts`). Выше приходит
    // число, а не карта состояний.
    expect(matchingFiles(PRODUCT, /\bgetAwareness\b/)).toEqual([
      'src/entities/note/model/noteSession.ts',
      'src/shared/lib/realtime/engine.ts',
    ]);

    expect(
      matchingFiles(
        [
          ...productFiles(join(SOURCE_ROOT, 'pages')),
          ...productFiles(join(SOURCE_ROOT, 'widgets')),
          ...productFiles(join(SOURCE_ROOT, 'features')),
        ],
        /\bgetAwareness\b|\bAwarenessSnapshot\b|\bsubscribeAwareness\b/,
      ),
    ).toEqual([]);
  });

  it('объявляет `checklistPeers` в `entities` и передаёт одним пропсом', () => {
    expect(matchingFiles(PRODUCT, /\bchecklistPeers\b/)).toEqual([
      'src/entities/note/model/noteSession.ts',
      'src/pages/note-view/ui/NoteViewPage.tsx',
    ]);

    const page = codeOf(read(join(SOURCE_ROOT, 'pages', 'note-view', 'ui', 'NoteViewPage.tsx')));

    expect(page).toContain('peerCount: note.checklistPeers');
  });

  it('объявляет `testID` полосы коллизии словарём, а не литералом в разметке', () => {
    const page = codeOf(read(join(SOURCE_ROOT, 'pages', 'note-view', 'ui', 'NoteViewPage.tsx')));

    // Ровно одно объявление — в словаре `CHECKLIST_ACTION_TEST_IDS`; разметка
    // читает значение из словаря, а не повторяет строку (E10-S4, AC4).
    expect(page.split("'note-view-checklist-collision'").length - 1).toBe(1);
    expect(page).toContain('CHECKLIST_ACTION_TEST_IDS.collision');
    expect(page).toContain('view.checklistCollisionText');
  });

  it('объявляет политику перестановки ровно один раз', () => {
    expect(matchingFiles(PRODUCT, /function\s+resolveReorderPolicy\s*\(/)).toEqual([
      'src/shared/lib/content/checklist/policy.ts',
    ]);
    // Код отказа рождается только в политике и в двери записи: третьего места нет.
    expect(matchingFiles(PRODUCT, /REORDER_BLOCKED_PEER/)).toEqual([
      'src/shared/lib/content/checklist/edit.ts',
      'src/shared/lib/content/checklist/policy.ts',
    ]);
  });
});

describe('E10: кит, стили и токены (AC3; AD-50, AD-52, AD-53)', () => {
  it('импортирует `heroui-native` только внутри `shared/ui`', () => {
    const offenders = matchingFiles(PRODUCT, /heroui-native/).filter(
      (path) => !path.startsWith('src/shared/ui/'),
    );

    expect(offenders).toEqual([]);
    expect(matchingFiles(PRODUCT, /heroui-native/).length).toBeGreaterThan(0);
  });

  it('держит `StyleSheet.create` только в `shared/ui`', () => {
    const offenders = matchingFiles(PRODUCT, /StyleSheet\.create/).filter(
      (path) => !path.startsWith('src/shared/ui/'),
    );

    expect(offenders).toEqual([]);
  });

  it('держит hex только в `shared/ui` и токенах', () => {
    const hex = /#[0-9a-fA-F]{3,8}\b/;
    const offenders = matchingFiles(PRODUCT, hex).filter(
      (path) => !path.startsWith('src/shared/ui/'),
    );

    expect(offenders).toEqual([]);
  });
});

describe('E10: Steiger не ослаблен (AC3; AD-50)', () => {
  it('держит `local/pages-no-shared-lib` ошибкой', () => {
    const config = read(join(PROJECT_ROOT, 'steiger.config.ts'));

    expect(config).toContain("name: 'local/pages-no-shared-lib'");
    expect(config).toContain("'local/pages-no-shared-lib': 'error'");
    expect(config).not.toContain("'local/pages-no-shared-lib': 'off'");
    expect(config).not.toContain("'local/pages-no-shared-lib': 0");
  });

  it('выключает `fsd/insignificant-slice` только точечно, файлами', () => {
    const config = read(join(PROJECT_ROOT, 'steiger.config.ts'));
    const disabled = [...config.matchAll(/'\s?fsd\/insignificant-slice': 'off'/g)];

    expect(disabled.length).toBeGreaterThan(0);

    for (const match of disabled) {
      // Каждое исключение — на срез(ы), а не на слой: рядом обязан стоять
      // список `files`, иначе правило выключено шире, чем названо.
      const before = config.slice(Math.max(0, (match.index ?? 0) - 1500), match.index ?? 0);

      expect(before, 'insignificant-slice off without files').toContain('files:');
    }
  });
});

describe('E10: тесты без сети, без рендерера и без второго транспорта (AC5)', () => {
  it('бросает `fetch` и `WebSocket` в каждом тесте', () => {
    // Не чтение setup, а вызов: запрет обязан быть живым в этом файле тоже.
    const ForbiddenWebSocket = globalThis.WebSocket;

    expect(() => new ForbiddenWebSocket('wss://realtime.test/notes/01JN')).toThrow(
      /Network access is disabled in tests/,
    );
    expect(() => {
      void fetch('https://api.test/v1/me');
    }).toThrow(/Network access is disabled in tests/);
  });

  it('не содержит рендерера и presence-зависимостей', () => {
    const names = [
      ...Object.keys(MANIFEST.dependencies),
      ...Object.keys(MANIFEST.devDependencies),
    ];

    // Точные имена: подстрочный поиск поймал бы `expo-web-browser` на `ws`.
    for (const forbidden of [
      'react-test-renderer',
      'react-dom/test-utils',
      'presence',
      'awareness',
      'socket.io',
      'ws',
    ]) {
      expect(names, forbidden).not.toContain(forbidden);
    }

    // Семейства — по префиксу/вхождению, но без ложных срабатываний.
    expect(names.filter((name) => name.startsWith('@testing-library/'))).toEqual([]);
    expect(names.filter((name) => name.includes('presence-kit'))).toEqual([]);
  });

  it('создаёт сеть и сокет в продукте ровно в двух файлах', () => {
    // Один HTTP-клиент и одна фабрика сокета — «единственные транспорты» в
    // продукте; тестам достаются их фейки, а не вторая реализация.
    expect(matchingFiles(PRODUCT, /new WebSocket\(/)).toEqual([
      'src/shared/lib/realtime/socket.ts',
    ]);
    expect(matchingFiles(PRODUCT, /globalThis\.fetch/)).toEqual([
      'src/shared/api/transport.ts',
    ]);
  });

  it('не заводит второго транспорта в тестах эпика', () => {
    const epicTests = [
      ...walk(join(SOURCE_ROOT, 'test', 'convergence')),
      ...walk(join(SOURCE_ROOT, 'shared', 'lib', 'realtime', '__tests__')),
      join(SOURCE_ROOT, 'test', 'contract', 'awarenessFixtures.test.ts'),
      join(SOURCE_ROOT, 'test', '__tests__', 'epic10Boundaries.test.ts'),
    ];
    const offenders: string[] = [];

    // Строки собраны из частей: inline-список запретов не должен сам попадать под
    // запрет, иначе страж валил бы себя.
    const forbidden = [
      'implements Http' + 'Transport',
      'new ' + 'WebSocket(',
      'globalThis.' + 'fetch(',
      "from 'node:" + "net'",
      "from 'node:" + "http'",
    ];

    for (const file of epicTests) {
      const code = codeOf(read(file));

      for (const needle of forbidden) {
        if (code.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);

    // Разрешённый набор существует и объявлен именно там, где ожидается.
    expect(read(join(SOURCE_ROOT, 'test', 'webSocket.ts'))).toContain('export class FakeWebSocket');
    expect(read(join(SOURCE_ROOT, 'test', 'fakeServer.ts'))).toContain('export class FakeSyncServer');
    expect(read(join(SOURCE_ROOT, 'test', 'convergence', 'loopback.ts'))).toContain(
      'export class LoopbackTransport',
    );
  });
});

/**
 * Строки conformance эпика: что исполнено, где и что исполнено быть не может.
 *
 * Записано данными, а не комментарием: `executed: false` виден в отчёте и не даёт
 * объявить conformance проверенным целиком (AD-44).
 */
type ConformanceRow =
  | {
      readonly row: string;
      readonly executed: true;
      readonly evidence: string;
      readonly where: string;
    }
  | { readonly row: string; readonly executed: false; readonly reason: string };

const CONFORMANCE_ROWS: readonly ConformanceRow[] = [
  {
    row: 'empty checklist document (base of both clients)',
    executed: true,
    evidence: 'YJS_SCHEMA_DOCUMENTS',
    where: 'src/test/convergence/checklistClient.ts',
  },
  {
    row: 'duplicate checklist item id (incoming refusal)',
    executed: true,
    evidence: 'CHECKLIST_DUPLICATE_ITEM_ID',
    where: 'src/test/contract/yjsSchemaFixtures.test.ts',
  },
  {
    row: 'realtimeFrames ping/pong/empty durable state vector',
    executed: true,
    evidence: 'REALTIME_FRAME_VECTORS',
    where: 'src/test/contract/fixtures.test.ts',
  },
  {
    row: 'sync and noteLifecycle fixtures',
    executed: true,
    evidence: 'noteLifecycle',
    where: 'src/test/contract/pullFixtures.test.ts',
  },
  {
    row: 'awareness golden vector',
    executed: false,
    reason: 'в контракте 1.1.0 awareness-векторов нет; побайтовый golden даёт пинованная y-protocols 1.0.7 (src/protocol/golden/vectors.ts)',
  },
  {
    row: 'server awareness broadcast',
    executed: false,
    reason: 'рассылка — серверная половина протокола; клиент только публикует и принимает кадр, а FakeSyncServer рассылку не изображает',
  },
  {
    row: 'server-side DOCUMENT_SCHEMA_INVALID validation',
    executed: false,
    reason: 'валидация на клоне документа — сторона актора заметки; клиент повторяет форму локально, но серверный путь вне репозитория',
  },
];

const T = (path: string): string => read(join(PROJECT_ROOT, path));

describe('E10: conformance исполняется, неисполнимое названо (AC4; AD-44)', () => {
  it('исполняет каждую исполнимую строку на пути эпика', () => {
    // Свидетельство ищется **в объявленном файле**, а не в общем котле: иначе
    // строка могла бы «исполниться» чужим тестом.
    for (const entry of CONFORMANCE_ROWS) {
      if (!entry.executed) continue;

      expect(T(entry.where), entry.row).toContain(entry.evidence);
    }

    expect(CONFORMANCE_ROWS.filter((entry) => entry.executed)).toHaveLength(4);
  });

  it('называет неисполнимое причиной, а не обещанием', () => {
    const unexecuted = CONFORMANCE_ROWS.filter(
      (entry): entry is Extract<ConformanceRow, { executed: false }> => !entry.executed,
    );

    expect(unexecuted).toHaveLength(3);

    for (const entry of unexecuted) {
      // Причина — предложение, а не заглушка.
      expect(entry.reason.length).toBeGreaterThan(40);
    }

    // Серверной рассылки нет и в контракте: fixture-секции не описывают поведение
    // сервера, поэтому «исполнено» про неё не пишется (AD-44).
    expect(T('contracts/fixtures.yaml').toLowerCase()).not.toContain('awaren');
  });

  it('не переписывает `realtimeFrames` и `sync`: транскрипция и тесты на месте', () => {
    for (const path of [
      'src/test/contract/fixtures.ts',
      'src/test/contract/fixtures.test.ts',
      'src/test/contract/syncFixtures.test.ts',
    ]) {
      expect(T(path).length, path).toBeGreaterThan(1000);
    }

    // `realtimeFrames` — три вектора контракта, и ни один из них не awareness.
    expect(T('contracts/fixtures.yaml')).toContain('ping abc');
    expect(T('contracts/fixtures.yaml')).toContain('empty durable state vector');
  });
});

/** Идентификаторы стенда перенесены выше; здесь остаются только помощники. */

/** Число строк в каждой из восьми таблиц сессии. */
async function tableCounts(database: Db): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};

  for (const table of SESSION_SCOPED_TABLES) {
    const rows = await database.driver.getAll<{ total: number }>(
      `SELECT COUNT(*) AS total FROM ${table}`,
    );

    counts[table] = Number(rows[0]?.total ?? 0);
  }

  return counts;
}
