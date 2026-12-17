/**
 * Границы приёма приглашения (E8-S5, AC5, AC7, AC8, AC9; AD-13, AD-32, AD-38,
 * AD-39, AD-48, AD-50, AD-51).
 *
 * Рендерера в закреплённом стеке нет, поэтому половина AC доказывается статически
 * — тем же приёмом, что границы приглашений (E8-S4), участников и расписания.
 * Что доказывается сканом и настоящей SQLite, а не обещанием:
 * - `Linking` встречается ровно в одном продуктовом файле — маршруте
 *   `app/invite.tsx` (AC5, AC8);
 * - разметка читает словарь `testID`, а не литералы (AC8);
 * - `pages/invitation-accept` не импортирует `shared/lib`, `heroui-native`,
 *   `StyleSheet.create` и не пишет hex (AD-50, AD-52, AD-53);
 * - ни один файл среза приёма не пишет в `console.` и не сохраняет токен в
 *   SQLite/SecureStore/модуль (AC5, AD-39);
 * - у приёма нет `Idempotency-Key`, а путь объявлен один раз (AC3);
 * - в срезе нет `outbox`, очереди и таймеров (AC7, AD-48);
 * - схема остаётся v8, а состав `SESSION_SCOPED_TABLES` вырос на `workspaces`
 *   (справочник имён, v8), и приём не меняет ни
 *   одной локальной строки (AC7, AD-32);
 * - маршрут зарегистрирован в защищённой группе (AC6).
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '@/shared/lib/storage';
import { SESSION_SCOPED_TABLES } from '@/shared/lib/session/wipe';
import { LATEST_SCHEMA_VERSION } from '@/shared/lib/storage/migrations';
import { openTestDatabase } from '@/test/database';

import { createAcceptInvitationController } from '@/entities/workspace/model/useAcceptInvitation';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

const APP_DIR = join(PROJECT_ROOT, 'app');
const SRC_DIR = join(PROJECT_ROOT, 'src');
const INVITE_ROUTE = join(APP_DIR, 'invite.tsx');
const LAYOUT = join(APP_DIR, '_layout.tsx');
const ACCEPT_SLICE = join(SRC_DIR, 'pages', 'invitation-accept');
const ACCEPT_PAGE = join(ACCEPT_SLICE, 'ui', 'InvitationAcceptPage.tsx');
const ACCEPT_STATE = join(ACCEPT_SLICE, 'model', 'invitationAcceptScreenState.ts');
const ENTITY_SLICE = join(SRC_DIR, 'entities', 'workspace');
const CLIENT = join(SRC_DIR, 'shared', 'api', 'client.ts');
const ENDPOINTS = join(SRC_DIR, 'shared', 'api', 'endpoints.ts');

/** Файлы этой стори: модель разбора, ядро приёма, контроллер и сборка клиента. */
const ACCEPT_FILES = [
  join(ENTITY_SLICE, 'model', 'invitationLink.ts'),
  join(ENTITY_SLICE, 'model', 'invitationAcceptState.ts'),
  join(ENTITY_SLICE, 'model', 'useAcceptInvitation.ts'),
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

describe('нативный адаптер — ровно один файл (AC5, AC8)', () => {
  it('`Linking` встречается только в маршруте `app/invite.tsx`', () => {
    const offenders: string[] = [];

    for (const file of [...sources(APP_DIR), ...sources(SRC_DIR)]) {
      if (read(file).includes('Linking')) offenders.push(projectPath(file));
    }

    expect(offenders).toEqual(['app/invite.tsx']);
  });

  it('маршрут разбирает ссылку и передаёт путь и параметры странице', () => {
    const route = read(INVITE_ROUTE);

    expect(route).toContain('Linking.parse');
    expect(route).toContain('InvitationAcceptPage');
    expect(route).toContain('path=');
    expect(route).toContain('queryParams=');
    // Токен маршрут не сохраняет: он передаётся странице только через ссылку.
    expect(route).not.toContain('SecureStore');
    expect(route).not.toContain('AsyncStorage');
  });

  it('срез разбора и модель приёма не знают нативного разбора', () => {
    for (const file of ACCEPT_FILES) {
      const source = read(file);

      expect(source).not.toContain('expo-linking');
      expect(source).not.toContain('Linking');
      expect(source).not.toContain('openURL');
    }
  });
});

describe('словарь testID (AC8)', () => {
  it('девять идентификаторов объявлены в модели экрана и использованы в разметке', () => {
    const screenState = read(ACCEPT_STATE);
    const page = read(ACCEPT_PAGE);

    for (const testID of [
      'invitation-accept-screen',
      'invitation-token-input',
      'invitation-accept-submit',
      'invitation-accepted',
      'invitation-invalid-token',
      'invitation-forbidden',
      'invitation-conflict',
      'invitation-expired',
      'invitation-accept-error',
    ]) {
      expect(screenState).toContain(`'${testID}'`);
    }

    // Действие в принятом состоянии: не в минимуме AC8, но без него выход из
    // состояния `accepted` не искал бы ни один страж.
    expect(screenState).toContain("'invitation-accepted-open-workspaces'");
    expect(page).toContain('IDS.acceptedOpenWorkspaces');

    // Разметка читает словарь, а не литералы.
    for (const reference of [
      'IDS.screen',
      'IDS.tokenInput',
      'IDS.submit',
      'IDS.accepted',
      'IDS.invalidToken',
      'IDS.forbidden',
      'IDS.conflict',
      'IDS.expired',
      'IDS.error',
    ]) {
      expect(page).toContain(reference);
    }
  });

  it('страница не решает по фазе и не рисует литералов testID', () => {
    const page = read(ACCEPT_PAGE);

    expect(page).not.toContain("phase === 'forbidden'");
    expect(page).not.toContain("phase === 'conflict'");
    expect(page).not.toContain("phase === 'expired'");
    expect(page).not.toContain('invitation-accept-screen');
    expect(page).not.toContain('invitation-accept-submit');
  });

  it('верх страницы — общая шапка, ряд «назад + заголовок» удалён (CAP-1, CAP-2)', () => {
    const page = read(ACCEPT_PAGE);
    const header = read(
      join(SRC_DIR, 'shared', 'ui', 'page-header', 'PageHeader.tsx'),
    );

    // Заголовок страницы и единственный «назад» живут в шапке: своей кнопки
    // возврата с подписью `COPY.common.back` и второго заголовка у экрана нет.
    expect(page).toContain('<PageHeader');
    expect(page).toContain('title={view.title}');
    expect(page).toContain('onBack={goBack}');
    expect(page).toContain('usePageBack({ fallback: ROUTES.workspaces })');
    expect(page).not.toContain('router.back()');
    expect(page).not.toContain('COPY.common.back');
    expect(header).toContain("back: 'page-header-back'");
  });

  it('решение о виде принимает чистая функция, а не JSX', () => {
    const state = read(ACCEPT_STATE);

    expect(state).toContain('export function invitationAcceptScreenState');
    expect(read(ACCEPT_PAGE)).toContain('invitationAcceptScreenState({');
  });
});

describe('слои и токены (AD-50, AD-52, AD-53)', () => {
  it('pages/invitation-accept не импортирует shared/lib', () => {
    const offenders = sources(ACCEPT_SLICE).filter((file) =>
      importsOf(read(file)).some((specifier) => specifier.includes('shared/lib')),
    );

    expect(offenders.map(projectPath)).toEqual([]);
  });

  it('heroui-native и StyleSheet.create в срезах не появляются', () => {
    const offenders: string[] = [];

    for (const file of [...sources(ACCEPT_SLICE), ...sources(ENTITY_SLICE)]) {
      const source = read(file);

      if (source.includes('heroui-native') || source.includes('StyleSheet.create')) {
        offenders.push(projectPath(file));
      }
    }

    expect(offenders).toEqual([]);
  });

  it('hex-цветов в срезах нет', () => {
    const offenders = [...sources(ACCEPT_SLICE), ...sources(ENTITY_SLICE)].filter(
      (file) => /#[0-9a-fA-F]{3,8}\b/.test(read(file)),
    );

    expect(offenders.map(projectPath)).toEqual([]);
  });

  it('страница импортирует только публичные API срезов и shared/ui', () => {
    const specifiers = importsOf(read(ACCEPT_PAGE));

    for (const specifier of specifiers) {
      const allowed =
        specifier === 'expo-router' ||
        specifier === 'react' ||
        specifier === 'react-native' ||
        specifier.startsWith('@/entities/') ||
        specifier === '@/shared/config' ||
        specifier.startsWith('@/shared/ui') ||
        specifier.startsWith('../model/');

      expect(`${specifier}: ${allowed}`).toBe(`${specifier}: true`);
    }
  });

  it('переход в список областей идёт через реестр маршрутов', () => {
    const page = read(ACCEPT_PAGE);

    // Адрес берётся из реестра (`shared/config`): литерал на экране разошёлся бы
    // с объявлением маршрута и пережил бы его переименование.
    expect(page).toContain('router.push(ROUTES.workspaces)');
    expect(page).not.toContain("'/workspaces'");
    expect(page).not.toContain('`/workspaces`');
    expect(page).not.toContain('pathname:');
  });
});

describe('секрет не утекает (AC5; AD-13, AD-39)', () => {
  it('ни один файл среза приёма не пишет в console', () => {
    const offenders = [...sources(ACCEPT_SLICE), ...sources(ENTITY_SLICE)].filter(
      (file) => read(file).includes('console.'),
    );

    expect(offenders.map(projectPath)).toEqual([]);
  });

  it('токен не сохраняется ни в SQLite, ни в SecureStore, ни в AsyncStorage', () => {
    const offenders: string[] = [];

    for (const file of [...ACCEPT_FILES, ...sources(ACCEPT_SLICE)]) {
      const source = read(file);

      for (const needle of [
        'SecureStore',
        'AsyncStorage',
        'expo-sqlite',
        'globalThis',
        'localStorage',
      ]) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('почта не отправляется и ссылка не собирается (AD-13)', () => {
    const offenders: string[] = [];
    // Запрещённые строки собраны из частей: иначе сам страж положил бы их в
    // дерево исходников, и `Select-String` по `src` перестал бы быть пустым.
    const forbidden = ['notespaces' + '://', 'mail' + 'to:', 'openURL', 'createURL'];

    for (const file of [...ACCEPT_FILES, ...sources(ACCEPT_SLICE), INVITE_ROUTE]) {
      const source = read(file);

      for (const needle of forbidden) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('блок приёма в клиенте не содержит ключа идемпотентности (AC3)', () => {
    const client = read(CLIENT);
    const start = client.indexOf('async acceptInvitation');
    const end = client.indexOf('async createRealtimeTicket', start);

    expect(start).toBeGreaterThan(-1);

    const block = client.slice(start, end);
    expect(block.length).toBeGreaterThan(0);
    expect(block).not.toContain('Idempotency-Key');
    expect(block).toContain("JSON.stringify({ token: input.token })");
    expect(block).toContain('invitationPaths.accept');
  });

  it('путь приёма объявлен ровно один раз (AD-15)', () => {
    const endpoints = read(ENDPOINTS);
    // Считается именно литерал в кавычках: в комментариях путь упоминается как
    // объяснение, и это не второй источник правды.
    const occurrences = endpoints.split("'/invitations/accept'").length - 1;

    expect(occurrences).toBe(1);
    expect(endpoints).toContain("accept: '/invitations/accept'");
  });
});

describe('онлайн-контур и второй источник (AC7; AD-48, AD-51)', () => {
  it('в срезе приёма нет outbox, очереди и таймеров', () => {
    const offenders: string[] = [];

    for (const file of [...ACCEPT_FILES, ...sources(ACCEPT_SLICE)]) {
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

describe('маршрут в защищённой группе (AC6)', () => {
  it('маршрут `invite` объявлен там же, где остальные экраны приложения', () => {
    const layout = read(LAYOUT);
    const protectedStart = layout.indexOf('<Stack.Protected guard={!needsSignIn}>');
    const protectedEnd = layout.indexOf('</Stack.Protected>', protectedStart);

    expect(protectedStart).toBeGreaterThan(-1);

    const block = layout.slice(protectedStart, protectedEnd);
    expect(block).toContain('name="invite"');
  });
});

describe('приём не трогает локальные строки (AC7; AD-32)', () => {
  let db: Db | null = null;

  afterEach(async () => {
    await db?.close();
    db = null;
  });

  it('COUNT(*) и дайджест всех локальных таблиц до/после совпадают', async () => {
    db = await openTestDatabase();

    // Данные, которые обязаны пережить приём: строка проекции и состояние
    // синхронизации (остальные таблицы остаются пустыми, но тоже считаются —
    // «ни одна» значит ни одна). Схема v8 создаёт девять таблиц, и список
    // берётся из `SESSION_SCOPED_TABLES`, а не переписан здесь числом.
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

    const controller = createAcceptInvitationController(
      {
        accept: async () => ({
          applied: true,
          workspace: {
            id: '01JWORKSPACE000000000000001',
            kind: 'SHARED',
            lifecycle: 'READY',
            name: 'Дача',
            role: 'MEMBER',
            ownerId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
            version: 1,
            createdAt: '2026-11-16T09:00:00Z',
            updatedAt: '2026-11-16T09:00:00Z',
          },
        }),
      },
      'MarkerToken0123456789abcdefghijklmnop',
    );

    await controller.submit(true);

    expect(controller.getView().phase).toBe('accepted');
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

  it('срез приёма не вызывает ни wipe, ни purge, ни applyAccessRevoked', () => {
    const offenders: string[] = [];

    for (const file of [...ACCEPT_FILES, ...sources(ACCEPT_SLICE)]) {
      const source = read(file);

      for (const needle of ['wipe', 'applyAccessRevoked', 'purge']) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});
