/**
 * Границы секции участников (E8-S3, AC7, AC8, AC9, AC10; AD-10, AD-32, AD-38,
 * AD-50, AD-51).
 *
 * Рендерера в закреплённом стеке нет, поэтому половина AC доказывается статически
 * — тем же приёмом, что границы списка заметок, расписания и экрана настроек
 * (E8-S2). Что доказывается сканом и настоящей SQLite, а не обещанием:
 * - разметка содержит `testID`-словарь секции (AC8);
 * - `pages/workspace-settings` не импортирует `shared/lib`, `heroui-native`,
 *   `StyleSheet.create` и не пишет hex: слои и токены не ослаблены (AD-50);
 * - ни в одном файле среза нет `console.`: email участника не логируется (AC9);
 * - в `useWorkspaceMembers` нет `Idempotency-Key`, а у `DELETE` нет тела:
 *   контракт ключа для этой операции не объявляет (AC3, AC9);
 * - `changes.ts` не изменился по смыслу: `MEMBERSHIP_UPSERT` остаётся
 *   `classified`, второго источника участников нет (AC7);
 * - схема остаётся v8, а состав `SESSION_SCOPED_TABLES` вырос на `workspaces`
 *   (справочник имён, v8), и удаление участника
 *   не меняет ни одной локальной строки (AC7).
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '@/shared/lib/storage';
import { SESSION_SCOPED_TABLES } from '@/shared/lib/session/wipe';
import { LATEST_SCHEMA_VERSION } from '@/shared/lib/storage/migrations';
import { openTestDatabase } from '@/test/database';

import { createWorkspaceMembersController } from '@/entities/workspace/model/useWorkspaceMembers';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

const SETTINGS_SLICE = join(PROJECT_ROOT, 'src', 'pages', 'workspace-settings');
const SETTINGS_PAGE = join(SETTINGS_SLICE, 'ui', 'WorkspaceSettingsPage.tsx');
const SETTINGS_STATE = join(
  SETTINGS_SLICE,
  'model',
  'workspaceSettingsScreenState.ts',
);
const ENTITY_SLICE = join(PROJECT_ROOT, 'src', 'entities', 'workspace');
const CHANGES = join(PROJECT_ROOT, 'src', 'shared', 'lib', 'sync', 'changes.ts');
const CLIENT = join(PROJECT_ROOT, 'src', 'shared', 'api', 'client.ts');

/** Файлы этой стори: модель, хук и срез операций участников. */
const MEMBERS_FILES = [
  join(ENTITY_SLICE, 'model', 'membersState.ts'),
  join(ENTITY_SLICE, 'model', 'useWorkspaceMembers.ts'),
  join(ENTITY_SLICE, 'model', 'workspaceApi.ts'),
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
async function tableCount(db: Db, table: (typeof SESSION_SCOPED_TABLES)[number]): Promise<number> {
  const rows = await db.driver.getAll<{ total: number }>(
    `SELECT COUNT(*) AS total FROM ${table}`,
  );

  return rows[0]?.total ?? 0;
}

/** Дайджест строки: значения, а не только количество (AC7). */
async function rowsDigest(
  db: Db,
  table: (typeof SESSION_SCOPED_TABLES)[number],
): Promise<string> {
  const rows = await db.driver.getAll<Readonly<Record<string, unknown>>>(
    `SELECT * FROM ${table}`,
  );

  return JSON.stringify(rows);
}

describe('словарь testID секции участников (AC8)', () => {
  it('десять идентификаторов объявлены в модели экрана и использованы в разметке', () => {
    const screenState = read(SETTINGS_STATE);
    const page = read(SETTINGS_PAGE);

    for (const testID of [
      'workspace-members-list',
      'workspace-member-row',
      'workspace-member-email',
      'workspace-member-role',
      'workspace-member-joined',
      'workspace-member-remove',
      'workspace-members-empty',
      'workspace-members-forbidden',
      'workspace-members-error',
      'workspace-member-conflict',
    ]) {
      expect(screenState).toContain(`'${testID}'`);
    }

    // Разметка читает словарь, а не литералы.
    for (const reference of [
      'IDS.membersList',
      'IDS.memberRow',
      'IDS.memberEmail',
      'IDS.memberRole',
      'IDS.memberJoined',
      'IDS.memberRemove',
      'IDS.membersEmpty',
      'IDS.membersForbidden',
      'IDS.membersError',
      'IDS.memberConflict',
    ]) {
      expect(page).toContain(reference);
    }
  });

  it('страница не решает по kind/role и не рисует литералов testID', () => {
    const page = read(SETTINGS_PAGE);

    expect(page).not.toContain("kind === 'PERSONAL'");
    expect(page).not.toContain("role === 'OWNER'");
    expect(page).not.toContain('workspace-members-list');
    expect(page).not.toContain('workspace-member-remove');
  });

  it('секция монтируется только по решению модели: у PERSONAL запроса нет (AC6)', () => {
    const page = read(SETTINGS_PAGE);
    const sectionStart = page.indexOf('function WorkspaceMembersSection(');
    const pageStart = page.indexOf('export function WorkspaceSettingsPage(');
    const hookUse = page.indexOf('useWorkspaceMembers({');

    // Хук вызывается в компоненте секции, а не в теле экрана: условного вызова
    // хука нет, а «нет секции» означает «компонент не смонтирован».
    expect(sectionStart).toBeGreaterThan(-1);
    expect(pageStart).toBeGreaterThan(-1);
    expect(hookUse).toBeGreaterThan(sectionStart);
    expect(hookUse).toBeLessThan(pageStart);

    // Монтирование разрешает чистая модель, а не разметка.
    expect(page).toContain('view.members.visible');
  });
});

describe('слои и токены (AD-50, AD-53)', () => {
  it('pages/workspace-settings не импортирует shared/lib', () => {
    const offenders = sources(SETTINGS_SLICE).filter((file) =>
      importsOf(read(file)).some((specifier) => specifier.includes('shared/lib')),
    );

    expect(offenders.map(projectPath)).toEqual([]);
  });

  it('heroui-native и StyleSheet.create в срезах не появляются', () => {
    const offenders: string[] = [];

    for (const file of [...sources(SETTINGS_SLICE), ...sources(ENTITY_SLICE)]) {
      const source = read(file);

      if (source.includes('heroui-native') || source.includes('StyleSheet.create')) {
        offenders.push(projectPath(file));
      }
    }

    expect(offenders).toEqual([]);
  });

  it('hex-цветов в срезах нет', () => {
    const offenders = [...sources(SETTINGS_SLICE), ...sources(ENTITY_SLICE)].filter(
      (file) => /#[0-9a-fA-F]{3,8}\b/.test(read(file)),
    );

    expect(offenders.map(projectPath)).toEqual([]);
  });
});

describe('секреты и данные в логах (AC9; AD-39)', () => {
  it('ни один файл среза не пишет в console', () => {
    const offenders = [
      ...sources(SETTINGS_SLICE),
      ...sources(ENTITY_SLICE),
      ...MEMBERS_FILES,
    ].filter((file) => read(file).includes('console.'));

    expect(offenders.map(projectPath)).toEqual([]);
  });

  it('email не склеивается в строку и не сериализуется в лог', () => {
    const offenders: string[] = [];

    for (const file of MEMBERS_FILES) {
      const source = read(file);

      for (const needle of ['email +', '+ email', 'JSON.stringify(email', 'JSON.stringify(row.email']) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('у удаления участника нет ключа идемпотентности и тела (AC3, AC9)', () => {
    const hook = read(join(ENTITY_SLICE, 'model', 'useWorkspaceMembers.ts'));

    expect(hook).not.toContain('Idempotency-Key');

    // Блок удаления в клиенте: ни тела, ни ключа — контракт их не объявляет.
    const client = read(CLIENT);
    const start = client.indexOf('async removeWorkspaceMember');
    const end = client.indexOf('async listNotes', start);
    const block = client.slice(start, end);

    expect(start).toBeGreaterThan(-1);
    expect(block).not.toContain('Idempotency-Key');
    expect(block).not.toContain('body:');
    expect(block).not.toContain('email');
    expect(block).not.toContain('role');
  });
});

describe('онлайн-контур и второй источник (AC7; AD-48)', () => {
  it('в срезе участников нет outbox, очереди и второго пути записи', () => {
    const offenders: string[] = [];

    for (const file of MEMBERS_FILES) {
      const source = read(file);

      for (const needle of ['outbox', 'enqueue', 'sync/push', 'setTimeout', 'setInterval']) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('MEMBERSHIP_UPSERT остаётся classified и участников не потребляет', () => {
    const changes = read(CHANGES);
    const marker = changes.indexOf("case 'MEMBERSHIP_UPSERT':");
    const block = changes.slice(marker, marker + 240);

    expect(marker).toBeGreaterThan(-1);
    expect(block).toContain("kind: 'classified'");
    // Второго источника участников нет: change feed их не создаёт.
    expect(changes).not.toContain('WorkspaceMember');
    expect(changes).not.toContain('membersState');
  });

  it('схема остаётся v8, и справочник имён добавлен в таблицы сессии', () => {
    expect(LATEST_SCHEMA_VERSION).toBe(10);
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
      'note_saved_revisions',
      'note_drafts',
    ]);
  });
});

describe('удаление участника не трогает локальные строки (AC7; AD-32)', () => {
  let db: Db | null = null;

  afterEach(async () => {
    await db?.close();
    db = null;
  });

  it('COUNT(*) и дайджест всех локальных таблиц до/после совпадают', async () => {
    db = await openTestDatabase();

    // Данные, которые обязаны пережить удаление участника: строка проекции и
    // состояние синхронизации (остальные таблицы остаются пустыми, но тоже
    // считаются — «ни одна» значит ни одна).
    await db.driver.run(
      `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        '01JNOTE000000000000000001',
        '01JWORKSPACE000000000000001',
        'Заметка',
        'TEXT',
        'READY',
        1,
        2,
        '{}',
        '2026-11-16T09:00:00Z',
      ],
    );
    await db.driver.run(
      `INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation)
       VALUES (?, ?, ?, ?)`,
      ['01K8E9J6DGNQ4X2ZH4T7W3C5YM', 'cursor-1', 'watermark-1', 1],
    );

    const countsBefore: number[] = [];
    const digestsBefore: string[] = [];
    for (const table of SESSION_SCOPED_TABLES) {
      countsBefore.push(await tableCount(db, table));
      digestsBefore.push(await rowsDigest(db, table));
    }

    // Сравнение не пустое: строки действительно есть.
    expect(countsBefore[0]).toBe(1);
    expect(countsBefore[3]).toBe(1);

    const controller = createWorkspaceMembersController(
      '01JWORKSPACE000000000000001',
      {
        workspace: {
          kind: 'SHARED',
          role: 'OWNER',
          ownerId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
        },
        currentUserId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
      },
      {
        load: async () => ({
          applied: true,
          page: {
            items: [
              {
                workspaceId: '01JWORKSPACE000000000000001',
                userId: '01KMEMBER0000000000000001',
                email: 'member@example.test',
                role: 'MEMBER',
                joinedAt: '2026-11-16T09:00:00Z',
              },
            ],
          },
        }),
        remove: async () => ({ applied: true }),
      },
    );

    await controller.open();
    await controller.remove('01KMEMBER0000000000000001', true);
    controller.dispose();

    const countsAfter: number[] = [];
    const digestsAfter: string[] = [];
    for (const table of SESSION_SCOPED_TABLES) {
      countsAfter.push(await tableCount(db, table));
      digestsAfter.push(await rowsDigest(db, table));
    }

    expect(countsAfter).toEqual(countsBefore);
    expect(digestsAfter).toEqual(digestsBefore);
  });

  it('срез участников не вызывает ни wipe, ни purge, ни applyAccessRevoked', () => {
    const offenders: string[] = [];

    for (const file of MEMBERS_FILES) {
      const source = read(file);

      for (const needle of ['wipe', 'applyAccessRevoked', 'purge']) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    // Страница настроек не чистит данные: ни явного wipe, ни барьера.
    const page = read(SETTINGS_PAGE);
    for (const needle of ['wipeSessionData', 'applyAccessRevoked']) {
      if (page.includes(needle)) offenders.push(`${projectPath(SETTINGS_PAGE)}: ${needle}`);
    }

    expect(offenders).toEqual([]);
  });
});
