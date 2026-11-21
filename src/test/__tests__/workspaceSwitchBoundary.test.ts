/**
 * Границы переключения активного workspace (E8-S6, AC1–AC5, AC7, AC9; AD-10,
 * AD-24, AD-25, AD-37, AD-41, AD-50, AD-51).
 *
 * Рендерера в закреплённом стеке нет, поэтому половина AC доказывается
 * статически — тем же приёмом, что границы списка заметок (E6-S8), расписания
 * (E7) и областей (E8-S1). Что доказывается сканом и настоящей SQLite, а не
 * обещанием:
 * - разметка объявляет словарь AC7 (`notes-active-workspace`,
 *   `notes-active-workspace-label`, `notes-workspaces-open`, `workspace-activate`,
 *   `workspace-active-badge`) и читает его, а не литералы;
 * - «взять первый» нет ни в одном экране: `[0]` по списку областей не
 *   встречается;
 * - переключение не вызывает `wipeSessionData`/`resetProjectionRefresher`:
 *   продуктовый вызов `resetProjectionRefresher()` ровно один — в `app/_layout.tsx`
 *   на выходе, как и до стори;
 * - хранилище выбора не имеет ни одного импорта: ему нечем ни сходить в сеть, ни
 *   записать в SQLite (AC2, AC4);
 * - схема остаётся v8, а состав `SESSION_SCOPED_TABLES` вырос на `workspaces`
 *   (справочник имён, v8), и полная цепочка
 *   «выбор → чистый резолв → идентификатор → чтение SQLite» ничего не меняет в
 *   базе (AC1, AC2).
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { SESSION_SCOPED_TABLES } from '@/shared/lib/session/wipe';
import { upsertMany, type Db } from '@/shared/lib/storage';
import { LATEST_SCHEMA_VERSION } from '@/shared/lib/storage/migrations';
import { openTestDatabase } from '@/test/database';

import { createNotesList } from '@/entities/note/model/notesListState';
import {
  getWorkspaceSelection,
  resetWorkspaceSelection,
  selectWorkspace,
  subscribeWorkspaceSelection,
} from '@/entities/workspace/model/activeWorkspaceSelection';
import {
  knownWorkspaceCandidates,
  personalWorkspaceCandidateId,
  reconcileWorkspaceSelection,
  resolveActiveWorkspace,
  workspaceCandidates,
} from '@/entities/workspace/model/activeWorkspaceResolve';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

const ENTITY_SLICE = join(PROJECT_ROOT, 'src', 'entities', 'workspace');
const NOTES_LIST_SLICE = join(PROJECT_ROOT, 'src', 'pages', 'notes-list');
const WORKSPACES_SLICE = join(PROJECT_ROOT, 'src', 'pages', 'workspaces');
const NOTES_LIST_PAGE = join(NOTES_LIST_SLICE, 'ui', 'NotesListPage.tsx');
const APP_TAB_BAR_HOST = join(PROJECT_ROOT, 'app', 'providers', 'AppTabBarHost.tsx');
const WORKSPACES_PAGE = join(WORKSPACES_SLICE, 'ui', 'WorkspacesPage.tsx');
const WORKSPACES_STATE = join(WORKSPACES_SLICE, 'model', 'workspacesScreenState.ts');
const APP_LAYOUT = join(PROJECT_ROOT, 'app', '_layout.tsx');

/** Файлы этой стори в срезе областей: выбор, резолв и подписка. */
const SELECTION_FILES = [
  join(ENTITY_SLICE, 'model', 'activeWorkspaceSelection.ts'),
  join(ENTITY_SLICE, 'model', 'activeWorkspaceResolve.ts'),
  join(ENTITY_SLICE, 'model', 'useWorkspaceSelection.ts'),
];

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

/** Число строк таблицы: имя берётся из константы, а не из пользовательских данных. */
async function tableCount(
  db: Db,
  table: (typeof SESSION_SCOPED_TABLES)[number],
): Promise<number> {
  const rows = await db.driver.getAll<{ total: number }>(
    `SELECT COUNT(*) AS total FROM ${table}`,
  );

  return rows[0]?.total ?? 0;
}

/** Дайджест строки: значения, а не только количество (AC2). */
async function rowsDigest(
  db: Db,
  table: (typeof SESSION_SCOPED_TABLES)[number],
): Promise<string> {
  const rows = await db.driver.getAll<Readonly<Record<string, unknown>>>(
    `SELECT * FROM ${table}`,
  );

  return JSON.stringify(rows);
}

describe('словарь testID переключения (AC7)', () => {
  it('экран заметок объявляет свой словарь активного workspace', () => {
    const page = read(NOTES_LIST_PAGE);

    for (const testID of ['notes-active-workspace', 'notes-active-workspace-label']) {
      expect(page).toContain(`'${testID}'`);
    }

    // Вход в области переехал в общий нижний бар (layout).
    expect(read(APP_TAB_BAR_HOST)).toContain('notes-workspaces-open');
  });

  it('экран областей объявляет действие и бейдж, а разметка читает словарь', () => {
    const state = read(WORKSPACES_STATE);
    const page = read(WORKSPACES_PAGE);

    for (const testID of ['workspace-activate', 'workspace-active-badge']) {
      expect(state).toContain(`'${testID}'`);
    }

    expect(page).toContain('WORKSPACES_SCREEN_TEST_IDS');
    // Ни бейдж, ни действие не написаны в разметке литералом.
    expect(page).not.toContain("'workspace-activate'");
    expect(page).not.toContain("'workspace-active-badge'");
  });

  it('решения принимают чистые функции, а не JSX', () => {
    const page = read(NOTES_LIST_PAGE);

    expect(page).toContain('resolveActiveWorkspace');
    expect(page).toContain('resolveNotesActiveWorkspace');
    // Разметка не решает, активна ли область, по жизненному циклу.
    expect(page).not.toContain("lifecycle === 'READY'");
    expect(read(WORKSPACES_PAGE)).not.toContain("lifecycle === 'READY'");
  });
});

describe('«взять первый» не появляется (AC3)', () => {
  it('ни один экран не берёт нулевой элемент списка областей', () => {
    const offenders: string[] = [];
    const firstItem = /(?:workspaces|list|rows|candidates)\[0\]/;

    for (const file of [...sources(NOTES_LIST_SLICE), ...sources(WORKSPACES_SLICE)]) {
      if (firstItem.test(read(file))) offenders.push(projectPath(file));
    }

    expect(offenders).toEqual([]);
  });

  it('резолв не ищет «первую подходящую» область', () => {
    const source = read(join(ENTITY_SLICE, 'model', 'activeWorkspaceResolve.ts'));

    expect(source).toContain('personalWorkspaceId');
    expect(source).toContain("lifecycle === 'READY'");
    expect(source).toContain('return null');
    expect(source).not.toMatch(/workspaces\[0\]/);
    expect(source).not.toMatch(/\.find\([^)]*kind === 'SHARED'/);
  });
});

describe('переключение не сбрасывает состояние (AC2; AD-24, AD-37)', () => {
  it('в модулях выбора нет вызовов чистки, сети и записи', () => {
    const offenders: string[] = [];

    // Шаблоны с обращением (точка или скобка), а не голые слова: в шапках этих
    // файлов прямо сказано, чего в них НЕТ, — страж обязан отличать объяснение
    // от вызова.
    const forbidden = [
      'wipeSessionData(',
      'resetProjectionRefresher(',
      'applyAccessRevoked(',
      'purge(',
      'expo-sqlite',
      'SecureStore.',
      'AsyncStorage.',
      'globalThis.',
      'setTimeout(',
      'setInterval(',
      'NetInfo',
      'console.',
    ];

    for (const file of SELECTION_FILES) {
      const source = read(file);

      for (const needle of forbidden) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('хранилище выбора не имеет ни одного импорта: ему нечем сбросить данные', () => {
    const source = read(join(ENTITY_SLICE, 'model', 'activeWorkspaceSelection.ts'));

    expect(importsOf(source)).toEqual([]);
  });

  it('в срезах переключения нет вызовов wipeSessionData и resetProjectionRefresher', () => {
    const offenders: string[] = [];
    // Именно вызовы, а не упоминания: `resetProjectionRefresher` объявлен в
    // `entities/workspace/model/projection.ts`, и объявление продуктовым вызовом
    // не является.
    const callPattern = /^[ \t]*(?:resetProjectionRefresher|wipeSessionData)\(/m;

    for (const directory of [ENTITY_SLICE, WORKSPACES_SLICE, NOTES_LIST_SLICE]) {
      for (const file of sources(directory)) {
        if (callPattern.test(read(file))) offenders.push(projectPath(file));
      }
    }

    expect(offenders).toEqual([]);
  });

  it('единственный продуктовый вызов resetProjectionRefresher — в app/_layout.tsx', () => {
    const callPattern = /^[ \t]*resetProjectionRefresher\(\);/m;
    const holders = [
      ...sources(join(PROJECT_ROOT, 'src')),
      ...sources(join(PROJECT_ROOT, 'app')),
    ]
      .filter((file) => callPattern.test(read(file)))
      .map(projectPath);

    expect(holders).toEqual(['app/_layout.tsx']);
    // И там же забывается выбор: выход из сессии — единственный момент (AC4).
    expect(read(APP_LAYOUT)).toContain('resetWorkspaceSelection()');
  });

  it('схема остаётся v8, и справочник имён добавлен в таблицы сессии', () => {
    expect(LATEST_SCHEMA_VERSION).toBe(8);
    expect(SESSION_SCOPED_TABLES).toEqual([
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
  });
});

describe('слои и токены (AC7, AC9; AD-50, AD-52)', () => {
  it('pages/notes-list и pages/workspaces не импортируют shared/lib', () => {
    const offenders = [...sources(NOTES_LIST_SLICE), ...sources(WORKSPACES_SLICE)].filter((file) =>
      importsOf(read(file)).some((specifier) => specifier.includes('shared/lib')),
    );

    expect(offenders.map(projectPath)).toEqual([]);
  });

  it('heroui-native, StyleSheet.create и hex в новых частях не появляются', () => {
    const offenders: string[] = [];

    for (const file of [...sources(NOTES_LIST_SLICE), ...sources(WORKSPACES_SLICE), ...sources(ENTITY_SLICE)]) {
      const source = read(file);

      if (source.includes('heroui-native') || source.includes('StyleSheet.create')) {
        offenders.push(projectPath(file));
      }

      if (/#[0-9a-fA-F]{3,8}\b/.test(source)) offenders.push(projectPath(file));
    }

    expect(offenders).toEqual([]);
  });
});

describe('полная цепочка переключения на настоящей SQLite (AC1, AC2, AC5)', () => {
  let db: Db | null = null;

  afterEach(async () => {
    resetWorkspaceSelection();
    await db?.close();
    db = null;
  });

  it('выбор в хранилище делает активной общую область, и её строки читаются из SQLite', async () => {
    db = await openTestDatabase();
    const database = db;

    const PERSONAL = '01JPERSONAL000000000000001';
    const SHARED_A = '01JSHAREDA0000000000000001';

    await upsertMany(database.driver, [
      {
        id: '01JNOTE000000000000PERS1',
        workspaceId: PERSONAL,
        type: 'TEXT',
        lifecycle: 'READY',
        noteGeneration: 1,
        version: 1,
        updatedAt: '2026-11-16T09:00:00.000Z',
      },
      {
        id: '01JNOTE000000000000A0001',
        workspaceId: SHARED_A,
        type: 'TEXT',
        lifecycle: 'READY',
        noteGeneration: 1,
        version: 1,
        updatedAt: '2026-11-16T09:00:00.000Z',
      },
    ]);

    // Экран областей: строки списка → кандидаты → личный id → активный workspace.
    const rows = [
      {
        id: PERSONAL,
        name: 'Мои заметки',
        kind: 'personal' as const,
        role: 'owner' as const,
        lifecycle: 'READY' as const,
        capabilities: {
          kind: 'personal' as const,
          role: 'owner' as const,
          canCreateNotes: true,
          canRename: false,
          canDelete: false,
          canRestore: false,
          canManageMembers: false,
          canInvite: false,
          unsupportedField: null,
        },
      },
      {
        id: SHARED_A,
        name: 'Дача',
        kind: 'shared' as const,
        role: 'member' as const,
        lifecycle: 'READY' as const,
        capabilities: {
          kind: 'shared' as const,
          role: 'member' as const,
          canCreateNotes: true,
          canRename: false,
          canDelete: false,
          canRestore: false,
          canManageMembers: false,
          canInvite: false,
          unsupportedField: null,
        },
      },
    ];

    const candidates = workspaceCandidates(rows);
    const personalWorkspaceId = personalWorkspaceCandidateId(candidates);

    expect(personalWorkspaceId).toBe(PERSONAL);

    const before = resolveActiveWorkspace({
      selection: null,
      personalWorkspaceId,
      workspaces: candidates,
    });

    expect(before?.id).toBe(PERSONAL);

    // Пользователь нажимает «сделать активной» у общей области (AC1).
    selectWorkspace({ workspaceId: SHARED_A, name: 'Дача', kind: 'SHARED' });

    // Экран заметок: то, что он знает без чтения списка областей (AC5).
    const known = knownWorkspaceCandidates({
      personalWorkspaceId,
      selection: getWorkspaceSelection(),
    });
    const after = resolveActiveWorkspace({
      selection: getWorkspaceSelection()?.workspaceId ?? null,
      personalWorkspaceId,
      workspaces: known,
    });

    expect(after?.id).toBe(SHARED_A);
    expect(after?.name).toBe('Дача');

    const controller = createNotesList(
      { workspaceId: after?.id ?? '', mode: 'list' },
      async () => database,
    );

    try {
      await controller.loadFirst();

      expect(controller.getState().rows.map((row) => row.id)).toEqual([
        '01JNOTE000000000000A0001',
      ]);
    } finally {
      controller.dispose();
    }

    // Выбор и подписка работают без сети и без записи в базу (AC2, AC4).
    let notifications = 0;
    const unsubscribe = subscribeWorkspaceSelection(() => {
      notifications += 1;
    });
    selectWorkspace({ workspaceId: PERSONAL, name: 'Мои заметки', kind: 'PERSONAL' });
    unsubscribe();

    expect(notifications).toBe(1);

    // Строки обеих областей на месте: переключение ничего не удалило.
    const notes = await database.driver.getAll<{ id: string; workspace_id: string }>(
      'SELECT id, workspace_id FROM notes ORDER BY id',
    );

    expect(notes.map((row) => row.workspace_id)).toEqual([SHARED_A, PERSONAL]);
  });

  it('исчезнувшая область снимает выбор, и активной снова становится PERSONAL (AC3)', async () => {
    db = await openTestDatabase();
    const database = db;

    const PERSONAL = '01JPERSONAL000000000000001';
    const SHARED_A = '01JSHAREDA0000000000000001';

    await upsertMany(database.driver, [
      {
        id: '01JNOTE000000000000PERS1',
        workspaceId: PERSONAL,
        type: 'TEXT',
        lifecycle: 'READY',
        noteGeneration: 1,
        version: 1,
        updatedAt: '2026-11-16T09:00:00.000Z',
      },
    ]);

    selectWorkspace({ workspaceId: SHARED_A, name: 'Дача', kind: 'SHARED' });

    // Список перечитан и общей области в нём больше нет: только личная.
    const candidates = workspaceCandidates([
      {
        id: PERSONAL,
        name: 'Мои заметки',
        kind: 'personal' as const,
        role: 'owner' as const,
        lifecycle: 'READY' as const,
        capabilities: {
          kind: 'personal' as const,
          role: 'owner' as const,
          canCreateNotes: true,
          canRename: false,
          canDelete: false,
          canRestore: false,
          canManageMembers: false,
          canInvite: false,
          unsupportedField: null,
        },
      },
    ]);

    const removed = reconcileWorkspaceSelection({
      selection: getWorkspaceSelection()?.workspaceId ?? null,
      personalWorkspaceId: personalWorkspaceCandidateId(candidates),
      workspaces: candidates,
    });

    expect(removed).toBe(true);
    expect(getWorkspaceSelection()).toBeNull();

    const active = resolveActiveWorkspace({
      selection: null,
      personalWorkspaceId: personalWorkspaceCandidateId(candidates),
      workspaces: candidates,
    });

    expect(active?.id).toBe(PERSONAL);
    // Личные строки пережили снятие выбора: это фильтр, а не lifecycle (AC2).
    expect(
      await database.driver.getAll<{ id: string }>('SELECT id FROM notes ORDER BY id'),
    ).toEqual([{ id: '01JNOTE000000000000PERS1' }]);
  });

  it('ни одна локальная таблица не меняется: COUNT(*) и дайджест до/после (AC2)', async () => {
    db = await openTestDatabase();
    const database = db;

    const PERSONAL = '01JPERSONAL000000000000001';
    const SHARED_A = '01JSHAREDA0000000000000001';

    await upsertMany(database.driver, [
      {
        id: '01JNOTE000000000000PERS1',
        workspaceId: PERSONAL,
        type: 'TEXT',
        lifecycle: 'READY',
        noteGeneration: 1,
        version: 1,
        updatedAt: '2026-11-16T09:00:00.000Z',
      },
      {
        id: '01JNOTE000000000000A0001',
        workspaceId: SHARED_A,
        type: 'TEXT',
        lifecycle: 'READY',
        noteGeneration: 1,
        version: 1,
        updatedAt: '2026-11-16T09:00:00.000Z',
      },
    ]);

    // Непустые курсор и очередь: переключение не смеет их тронуть (AC2).
    await database.driver.run(
      `INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation)
       VALUES (?, ?, ?, ?)`,
      ['01K8E9J6DGNQ4X2ZH4T7W3C5YM', 'cursor-1', 'watermark-1', 1],
    );
    await database.driver.run(
      `INSERT INTO outbox (command_id, entity_id, type, payload_json, state, attempts)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        '01JCOMMAND000000000000001',
        '01JNOTE000000000000DRF1',
        'CREATE_NOTE',
        '{"commandId":"01JCOMMAND000000000000001","type":"CREATE_NOTE","workspaceId":"01JOTHER0000000000000001","note":{"id":"01JNOTE000000000000DRF1","type":"TEXT"}}',
        'PENDING',
        0,
      ],
    );

    const countsBefore: number[] = [];
    const digestsBefore: string[] = [];
    for (const table of SESSION_SCOPED_TABLES) {
      countsBefore.push(await tableCount(database, table));
      digestsBefore.push(await rowsDigest(database, table));
    }

    // Сравнение не пустое: строки, курсор и команда действительно есть.
    expect(countsBefore[0]).toBe(2);
    expect(countsBefore[3]).toBe(1);
    expect(countsBefore[4]).toBe(1);

    // Полная цепочка переключения в обе стороны и обратно.
    for (const target of [SHARED_A, PERSONAL, SHARED_A]) {
      selectWorkspace({
        workspaceId: target,
        name: target === PERSONAL ? 'Мои заметки' : 'Дача',
        kind: target === PERSONAL ? 'PERSONAL' : 'SHARED',
      });

      const known = knownWorkspaceCandidates({
        personalWorkspaceId: PERSONAL,
        selection: getWorkspaceSelection(),
      });
      const active = resolveActiveWorkspace({
        selection: getWorkspaceSelection()?.workspaceId ?? null,
        personalWorkspaceId: PERSONAL,
        workspaces: known,
      });

      expect(active?.id).toBe(target);

      const controller = createNotesList(
        { workspaceId: active?.id ?? '', mode: 'list' },
        async () => database,
      );
      try {
        await controller.loadFirst();
      } finally {
        controller.dispose();
      }
    }

    const countsAfter: number[] = [];
    const digestsAfter: string[] = [];
    for (const table of SESSION_SCOPED_TABLES) {
      countsAfter.push(await tableCount(database, table));
      digestsAfter.push(await rowsDigest(database, table));
    }

    expect(countsAfter).toEqual(countsBefore);
    expect(digestsAfter).toEqual(digestsBefore);

    // Курсор и поколение авторизации — те же значения, а не только то же число строк.
    expect(
      await database.driver.getAll(
        'SELECT cursor, watermark, authorization_generation FROM sync_state',
      ),
    ).toEqual([{ cursor: 'cursor-1', watermark: 'watermark-1', authorization_generation: 1 }]);

    // Команда очереди осталась той же строкой и тем же состоянием.
    expect(
      await database.driver.getAll('SELECT state, attempts FROM outbox'),
    ).toEqual([{ state: 'PENDING', attempts: 0 }]);

    // Схема не сдвинулась: новых таблиц и миграций нет (AC4, AR7).
    expect(await database.driver.getAll('PRAGMA user_version')).toEqual([
      { user_version: LATEST_SCHEMA_VERSION },
    ]);
  });
});

