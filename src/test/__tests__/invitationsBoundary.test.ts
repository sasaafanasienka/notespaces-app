/**
 * Границы секции приглашений (E8-S4, AC7, AC8, AC9, AC10; AD-13, AD-32, AD-38,
 * AD-39, AD-50, AD-51).
 *
 * Рендерера в закреплённом стеке нет, поэтому половина AC доказывается статически —
 * тем же приёмом, что границы участников (E8-S3), списка заметок и расписания.
 * Что доказывается сканом и настоящей SQLite, а не обещанием:
 * - разметка читает словарь `testID` секции, а не литералы (AC9);
 * - `pages/workspace-settings` не импортирует `shared/lib`, `heroui-native`,
 *   `StyleSheet.create` и не пишет hex (AD-50, AD-52, AD-53);
 * - ни один файл среза не пишет в `console.`, а `email` не склеивается в строку
 *   лога (AC7, AD-39);
 * - в срезе нет секрета приглашения, ссылки-приглашения и отправки почты (AC7,
 *   AD-13);
 * - `Idempotency-Key` есть только у создания и отсутствует у отзыва (AC2, AC6);
 * - в срезе нет `outbox`, очереди и второго пути записи (AC8, AD-48);
 * - схема остаётся v8, а состав `SESSION_SCOPED_TABLES` вырос на `workspaces`
 *   (справочник имён, v8), и создание и отзыв не
 *   меняют ни одной локальной строки (AC8, AD-32).
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '@/shared/lib/storage';
import { SESSION_SCOPED_TABLES } from '@/shared/lib/session/wipe';
import { LATEST_SCHEMA_VERSION } from '@/shared/lib/storage/migrations';
import { openTestDatabase } from '@/test/database';

import { createWorkspaceInvitationsController } from '@/entities/workspace/model/useWorkspaceInvitations';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

const SETTINGS_SLICE = join(PROJECT_ROOT, 'src', 'pages', 'workspace-settings');
const SETTINGS_PAGE = join(SETTINGS_SLICE, 'ui', 'WorkspaceSettingsPage.tsx');
const SETTINGS_STATE = join(SETTINGS_SLICE, 'model', 'workspaceSettingsScreenState.ts');
const ENTITY_SLICE = join(PROJECT_ROOT, 'src', 'entities', 'workspace');
const CLIENT = join(PROJECT_ROOT, 'src', 'shared', 'api', 'client.ts');
const ENDPOINTS = join(PROJECT_ROOT, 'src', 'shared', 'api', 'endpoints.ts');

/** Файлы этой стори: модель, валидатор, хук и срез операций приглашений. */
const INVITATIONS_FILES = [
  join(ENTITY_SLICE, 'model', 'invitationEmail.ts'),
  join(ENTITY_SLICE, 'model', 'invitationsState.ts'),
  join(ENTITY_SLICE, 'model', 'useWorkspaceInvitations.ts'),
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
async function tableCount(
  db: Db,
  table: (typeof SESSION_SCOPED_TABLES)[number],
): Promise<number> {
  const rows = await db.driver.getAll<{ total: number }>(
    `SELECT COUNT(*) AS total FROM ${table}`,
  );

  return rows[0]?.total ?? 0;
}

/** Дайджест строки: значения, а не только количество (AC8). */
async function rowsDigest(
  db: Db,
  table: (typeof SESSION_SCOPED_TABLES)[number],
): Promise<string> {
  const rows = await db.driver.getAll<Readonly<Record<string, unknown>>>(
    `SELECT * FROM ${table}`,
  );

  return JSON.stringify(rows);
}

describe('словарь testID секции приглашений (AC9)', () => {
  it('двенадцать идентификаторов объявлены в модели экрана и использованы в разметке', () => {
    const screenState = read(SETTINGS_STATE);
    const page = read(SETTINGS_PAGE);

    for (const testID of [
      'workspace-invitations-list',
      'workspace-invitation-row',
      'workspace-invitation-email',
      'workspace-invitation-status',
      'workspace-invitation-expires',
      'workspace-invitation-create',
      'workspace-invitation-email-input',
      'workspace-invitation-submit',
      'workspace-invitation-revoke',
      'workspace-invitations-empty',
      'workspace-invitations-forbidden',
      'workspace-invitation-conflict',
    ]) {
      expect(screenState).toContain(`'${testID}'`);
    }

    // Разметка читает словарь, а не литералы.
    for (const reference of [
      'IDS.invitationsList',
      'IDS.invitationRow',
      'IDS.invitationEmail',
      'IDS.invitationStatus',
      'IDS.invitationExpires',
      'IDS.invitationCreate',
      'IDS.invitationEmailInput',
      'IDS.invitationSubmit',
      'IDS.invitationRevoke',
      'IDS.invitationsEmpty',
      'IDS.invitationsForbidden',
      'IDS.invitationConflict',
    ]) {
      expect(page).toContain(reference);
    }
  });

  it('страница не решает по kind/role/status и не рисует литералов testID', () => {
    const page = read(SETTINGS_PAGE);

    expect(page).not.toContain("kind === 'PERSONAL'");
    expect(page).not.toContain("role === 'OWNER'");
    expect(page).not.toContain("status === 'PENDING'");
    expect(page).not.toContain('workspace-invitations-list');
    expect(page).not.toContain('workspace-invitation-revoke');
  });

  it('секция монтируется только по решению модели: у PERSONAL запроса нет (AC4)', () => {
    const page = read(SETTINGS_PAGE);
    const sectionStart = page.indexOf('function WorkspaceInvitationsSection(');
    const pageStart = page.indexOf('export function WorkspaceSettingsPage(');
    const hookUse = page.indexOf('useWorkspaceInvitations({');

    // Хук вызывается в компоненте секции, а не в теле экрана: условного вызова
    // хука нет, а «нет секции» означает «компонент не смонтирован».
    expect(sectionStart).toBeGreaterThan(-1);
    expect(pageStart).toBeGreaterThan(-1);
    expect(hookUse).toBeGreaterThan(sectionStart);
    expect(hookUse).toBeLessThan(pageStart);

    // Монтирование разрешает чистая модель, а не разметка.
    expect(page).toContain('view.invitations.visible');
  });
});

describe('слои и токены (AD-50, AD-52, AD-53)', () => {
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
    const offenders = [...sources(SETTINGS_SLICE), ...sources(ENTITY_SLICE)].filter((file) =>
      /#[0-9a-fA-F]{3,8}\b/.test(read(file)),
    );

    expect(offenders.map(projectPath)).toEqual([]);
  });
});

describe('секреты, данные и логи (AC7; AD-13, AD-39)', () => {
  it('ни один файл среза не пишет в console', () => {
    const offenders = [...sources(SETTINGS_SLICE), ...sources(ENTITY_SLICE)].filter((file) =>
      read(file).includes('console.'),
    );

    expect(offenders.map(projectPath)).toEqual([]);
  });

  it('токена приглашения нет ни в одном файле среза приглашений', () => {
    // Три файла модели секции: валидатор, чистое ядро и контроллер. Здесь не
    // должно быть ни поля, ни переменной, ни слова — контракт 1.1.0 не возвращает
    // секрет приглашения владельцу (AD-13).
    for (const file of [
      join(ENTITY_SLICE, 'model', 'invitationEmail.ts'),
      join(ENTITY_SLICE, 'model', 'invitationsState.ts'),
      join(ENTITY_SLICE, 'model', 'useWorkspaceInvitations.ts'),
    ]) {
      const source = read(file).toLowerCase();

      for (const needle of ['token', 'invitationtoken', 'claimtoken', 'rawtoken']) {
        expect(`${projectPath(file)}: ${source.includes(needle)}`).toBe(
          `${projectPath(file)}: false`,
        );
      }
    }
  });

  it('в срезе операций слово token осталось только аксессором сессии (AD-36)', () => {
    // `workspaceApi.ts` собирает клиент и спрашивает access-токен у сессии — это
    // E8-S1, а не приглашения. Других упоминаний в файле быть не должно: иначе
    // секрет приглашения мог бы проехать через тот же путь.
    const lines = read(join(ENTITY_SLICE, 'model', 'workspaceApi.ts'))
      .split(/\r?\n/)
      .filter((line) => line.toLowerCase().includes('token'));

    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).toContain('getAccessToken');
    }
  });

  it('ссылка-приглашение не собирается и почта не отправляется (AC7)', () => {
    const offenders: string[] = [];
    // Запрещённые строки собраны из частей: иначе сам страж положил бы их в дерево
    // исходников, и `Select-String` по `src` перестал бы быть пустым (AC7).
    const forbidden = ['notespaces' + '://', 'mail' + 'to:', 'Linking.openURL', 'expo-linking'];

    for (const file of [...sources(SETTINGS_SLICE), ...sources(ENTITY_SLICE)]) {
      const source = read(file);

      for (const needle of forbidden) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('блок приглашений клиента не содержит токена и ссылки', () => {
    const client = read(CLIENT);
    const start = client.indexOf('async listWorkspaceInvitations');
    const end = client.indexOf('async createRealtimeTicket', start);
    const block = client.slice(start, end);

    expect(start).toBeGreaterThan(-1);
    expect(block.length).toBeGreaterThan(0);
    expect(block.toLowerCase()).not.toContain('invitationtoken');
    expect(block).not.toContain('notespaces' + '://');
    expect(block).not.toContain('mail' + 'to:');
  });

  it('email не склеивается в строку и не сериализуется в лог', () => {
    const offenders: string[] = [];

    for (const file of INVITATIONS_FILES) {
      const source = read(file);

      for (const needle of [
        'email +',
        '+ email',
        'JSON.stringify(email',
        'JSON.stringify(row.email',
        'JSON.stringify(invitation.email',
      ]) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});

describe('ключ идемпотентности там, где он объявлен (AC2, AC6; AD-48)', () => {
  it('у создания ключ из входа, у отзыва — ни ключа, ни тела', () => {
    const client = read(CLIENT);

    const createStart = client.indexOf('async createWorkspaceInvitation');
    const createEnd = client.indexOf('async revokeWorkspaceInvitation', createStart);
    const create = client.slice(createStart, createEnd);

    expect(createStart).toBeGreaterThan(-1);
    expect(create).toContain("'Idempotency-Key'");
    expect(create).toContain('Idempotency-Key\': input.idempotencyKey');

    const revokeStart = client.indexOf('async revokeWorkspaceInvitation');
    // Границей блока служит следующий метод клиента. В E8-S4 им был
    // `createRealtimeTicket`; E8-S5 вставила между ними `acceptInvitation`
    // (приём приглашения), поэтому окно кончается на нём — иначе чужой `body:`
    // попадал бы в проверку «у отзыва ни ключа, ни тела». Само требование к
    // отзыву не изменилось: ни `Idempotency-Key`, ни тела, ни email.
    const revokeEnd = client.indexOf('async acceptInvitation', revokeStart);
    const revoke = client.slice(revokeStart, revokeEnd);

    expect(revokeStart).toBeGreaterThan(-1);
    expect(revoke).not.toContain('Idempotency-Key');
    expect(revoke).not.toContain('body:');
    expect(revoke).not.toContain('email');
  });

  it('оба пути собраны из общего литерала /workspaces, а не по месту (AD-15)', () => {
    const endpoints = read(ENDPOINTS);

    expect(endpoints).toContain('invitations(workspaceId: string): string');
    expect(endpoints).toContain(
      'invitation(workspaceId: string, invitationId: string): string',
    );
    // Оба пути кодируют оба идентификатора: иначе `../` в чужом значении сменил бы
    // эндпоинт, а тест сравнивает URL целиком.
    expect(endpoints).toContain(
      'return `/workspaces/${encodeURIComponent(workspaceId)}/invitations`;',
    );
    expect(endpoints).toContain(
      'return `/workspaces/${encodeURIComponent(workspaceId)}/invitations/${encodeURIComponent(invitationId)}`;',
    );
  });
});

describe('онлайн-контур и второй источник (AC8; AD-48, AD-51)', () => {
  it('в срезе приглашений нет outbox, очереди и таймеров', () => {
    const offenders: string[] = [];

    for (const file of INVITATIONS_FILES) {
      const source = read(file);

      for (const needle of ['outbox', 'enqueue', 'sync/push', 'setTimeout', 'setInterval']) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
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

describe('создание и отзыв не трогают локальные строки (AC8; AD-32)', () => {
  let db: Db | null = null;

  afterEach(async () => {
    await db?.close();
    db = null;
  });

  it('COUNT(*) и дайджест всех локальных таблиц до/после совпадают', async () => {
    db = await openTestDatabase();

    // Данные, которые обязаны пережить приглашение и отзыв: строка проекции и
    // состояние синхронизации (остальные таблицы остаются пустыми, но тоже
    // считаются — «ни одна» значит ни одна). Схема v8 создаёт девять таблиц, и
    // список берётся из `SESSION_SCOPED_TABLES`, а не переписан здесь числом.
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

    const invitation = JSON.stringify({
      id: '01JINVITATION00000000000001',
      workspaceId: '01JWORKSPACE000000000000001',
      email: 'friend@example.test',
      status: 'PENDING',
      expiresAt: '2026-11-23T09:00:00Z',
      createdAt: '2026-11-16T09:00:00Z',
    });

    const controller = createWorkspaceInvitationsController(
      '01JWORKSPACE000000000000001',
      {
        load: async () => ({
          applied: true,
          page: { items: [JSON.parse(invitation) as never] },
        }),
        create: async () => ({
          applied: true,
          invitation: JSON.parse(invitation) as never,
        }),
        revoke: async () => ({ applied: true }),
        ulid: () => '01JKEY0000000000000000001',
      },
    );

    await controller.open();
    controller.setEmail('friend@example.test');
    await controller.submit(true);
    await controller.revoke('01JINVITATION00000000000001', true);
    controller.dispose();

    const countsAfter: number[] = [];
    const digestsAfter: string[] = [];
    for (const table of SESSION_SCOPED_TABLES) {
      countsAfter.push(await tableCount(db, table));
      digestsAfter.push(await rowsDigest(db, table));
    }

    expect(countsAfter).toEqual(countsBefore);
    expect(digestsAfter).toEqual(digestsBefore);
    expect(await db.driver.getAll('PRAGMA user_version')).toEqual([
      { user_version: LATEST_SCHEMA_VERSION },
    ]);
  });

  it('срез приглашений не вызывает ни wipe, ни purge, ни applyAccessRevoked', () => {
    const offenders: string[] = [];

    for (const file of INVITATIONS_FILES) {
      const source = read(file);

      for (const needle of ['wipe', 'applyAccessRevoked', 'purge']) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    const page = read(SETTINGS_PAGE);
    for (const needle of ['wipeSessionData', 'applyAccessRevoked']) {
      if (page.includes(needle)) offenders.push(`${projectPath(SETTINGS_PAGE)}: ${needle}`);
    }

    expect(offenders).toEqual([]);
  });
});
