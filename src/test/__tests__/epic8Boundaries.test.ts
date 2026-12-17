/**
 * Границы эпика E8 (E8-S7, AC7, AC8; AD-11, AD-32, AD-38, AD-39, AD-44, AD-48,
 * AD-50).
 *
 * Что доказывается сканом, а не обещанием:
 * - **Второй очереди нет.** Ни один продуктовый файл эпика не упоминает `outbox`,
 *   `POST /sync/push`, `@tanstack`; ни один не вызывает `wipeSessionData` и
 *   `applyAccessRevoked` — данные чистит только барьер E6-S5 (AD-32, AD-48);
 * - **Секреты не логируются.** В продуктовых файлах эпика нет `console.` вовсе, а
 *   в тестах эпика — ни `console.log`, ни base64 в выводе (AD-39);
 * - **`Linking` — только в маршруте.** `app/invite.tsx` и ничего больше: токен
 *   приглашения не разбирается ни экраном, ни моделью (AD-13);
 * - **Слои держатся.** `pages`/`widgets` не импортируют `shared/lib`;
 *   `heroui-native`, `StyleSheet.create` и hex не выходят за `shared/ui` (AD-50);
 * - **Схема не сдвинулась.** v7 и те же восемь таблиц сессии (AD-25);
 * - **Замер дополнен, а не переписан.** § `[E8]` стоит между § `[E7]` и § `[E4]` и
 *   содержит четыре обязательных подраздела (AC5);
 * - **Conformance исполняется, неисполнимое названо.** Матрица `workspaceLifecycle`
 *   прочитана как текст, и для каждой её строки в данных записано, исполнена ли она
 *   и где; неисполнимая строка названа с причиной (AD-44).
 *
 * Тест живёт в `src/test`, потому что смотрит сразу на срезы, конфиг, документы
 * замера и отчёт эпика: граница нарушается появлением вызова в любом из них.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_ROOT = join(PROJECT_ROOT, 'src');
const APP_ROOT = join(PROJECT_ROOT, 'app');
const ARTIFACTS = join(PROJECT_ROOT, '_bmad-output', 'implementation-artifacts');
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

/** Срезы, появившиеся в эпике: их продуктовые файлы и проверяются. */
const EPIC_SLICES = [
  join(SOURCE_ROOT, 'entities', 'workspace'),
  join(SOURCE_ROOT, 'pages', 'workspaces'),
  join(SOURCE_ROOT, 'pages', 'workspace-settings'),
  join(SOURCE_ROOT, 'pages', 'invitation-accept'),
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

function read(file: string): string {
  return readFileSync(file, 'utf8');
}

function isSource(file: string): boolean {
  return SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension));
}

/** Тестовый файл: `__tests__` или `src/test` — там серверные id и hex разрешены. */
function isTestFile(file: string): boolean {
  const path = relative(SOURCE_ROOT, file).replaceAll('\\', '/');

  return path.includes('__tests__') || path.startsWith('test/');
}

/** Продуктовые файлы среза: без тестов — там свои правила и свои стражи. */
function productFiles(directory: string): string[] {
  return walk(directory).filter((file) => isSource(file) && !isTestFile(file));
}

function projectPath(file: string): string {
  return relative(PROJECT_ROOT, file).replaceAll('\\', '/');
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

describe('E8: второй очереди и второй чистки нет (AC8; AD-32, AD-48)', () => {
  it('не упоминает outbox, sync/push, wipe и revocation в продуктовых файлах эпика', () => {
    const forbidden = [
      'outbox',
      '/sync/push',
      'wipeSessionData',
      'applyAccessRevoked',
      '@tanstack',
      'console.',
    ];
    const offenders: string[] = [];
    const files = EPIC_SLICES.flatMap((directory) => productFiles(directory));

    // Анти-вакуум: обход обязан найти продуктовые файлы, иначе скан ничего не значит.
    expect(files.length).toBeGreaterThan(20);
    expect(files.map(projectPath)).toContain('src/entities/workspace/model/workspaceApi.ts');

    for (const file of files) {
      const source = read(file);

      for (const needle of forbidden) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('держит `Linking` и `expo-linking` только в маршруте приглашения', () => {
    const files = [
      ...productFiles(SOURCE_ROOT),
      ...productFiles(APP_ROOT).filter((file) => !file.endsWith('.test.ts')),
    ];

    expect(files.length).toBeGreaterThan(100);

    const offenders = files
      .filter((file) => read(file).includes('Linking'))
      .map(projectPath)
      .sort();

    expect(offenders).toEqual(['app/invite.tsx']);
  });
});

describe('E8: слои и стили (AD-50)', () => {
  it('держит `pages` и `widgets` без импортов `shared/lib`', () => {
    const offenders: string[] = [];

    for (const directory of [join(SOURCE_ROOT, 'pages'), join(SOURCE_ROOT, 'widgets')]) {
      for (const file of walk(directory)) {
        if (!isSource(file)) continue;

        for (const specifier of importsOf(read(file))) {
          if (specifier.includes('shared/lib')) offenders.push(`${projectPath(file)}: ${specifier}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('не выпускает кит, `StyleSheet.create` и hex за `shared/ui`', () => {
    const hex = /#[0-9a-fA-F]{3,8}\b/;
    const offenders: string[] = [];
    const sources = productFiles(SOURCE_ROOT);

    expect(sources.length).toBeGreaterThan(100);

    for (const file of sources) {
      const path = relative(SOURCE_ROOT, file).replaceAll('\\', '/');

      if (path.startsWith('shared/ui/') || path.startsWith('config/')) continue;

      const source = read(file);

      if (source.includes('heroui-native')) offenders.push(`${projectPath(file)}: heroui-native`);
      if (source.includes('StyleSheet.create')) {
        offenders.push(`${projectPath(file)}: StyleSheet.create`);
      }
      if (hex.test(source)) offenders.push(`${projectPath(file)}: hex`);
    }

    expect(offenders).toEqual([]);
  });
});

describe('E8: схема не сдвинулась, кроме справочника папок (AD-25)', () => {
  it('остаётся v8 и те же девять таблиц сессии', () => {
    const migrations = read(join(SOURCE_ROOT, 'shared', 'lib', 'storage', 'migrations', 'index.ts'));
    const wipe = read(join(SOURCE_ROOT, 'shared', 'lib', 'session', 'wipe.ts'));

    expect(migrations).toContain('LATEST_SCHEMA_VERSION');
    // Миграций ровно восемь: новая таблица или колонка потребовала бы девятой.
    // E11-S4 adds forward migration 0009 (savedRevision/publication).
    // E11-S7 adds forward migration 0010 (offline draft/legacy migration).
    expect(productFiles(join(SOURCE_ROOT, 'shared', 'lib', 'storage', 'migrations'))).toHaveLength(12);

    for (const table of [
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
    ]) {
      expect(wipe, table).toContain(`'${table}'`);
    }

    // Участники и приглашения в SQLite не кешируются: таких таблиц нет.
    expect(migrations).not.toContain('workspace_members(');
    expect(migrations).not.toContain('workspace_invitations(');

    // Справочник папок (v8) — не кеш списка областей, а подпись строки: в нём
    // ровно пять колонок и нет ни роли, ни владельца, ни прав (AD-11 не
    // расширяется).
    const directory = read(
      join(SOURCE_ROOT, 'shared', 'lib', 'storage', 'migrations', '0008_workspaces.ts'),
    );

    expect(directory).toContain('CREATE TABLE workspaces');
    expect(directory).not.toContain('owner');
    expect(directory).not.toContain('role');
    expect(directory).not.toContain('member');
  });
});

describe('E8: замер дополнен, а не переписан (AC5)', () => {
  const measurements = (): string =>
    readFileSync(join(ARTIFACTS, 'measurements.md'), 'utf8');

  it('ставит § E8 между § E7 и § E4 и сохраняет прежние разделы', () => {
    const text = measurements();
    const e8 = text.indexOf('## E8 —');
    const e7 = text.indexOf('## E7 —');
    const e6 = text.indexOf('## E6 —');
    const e4 = text.indexOf('## E4 —');

    expect(e8).toBeGreaterThan(0);
    expect(e7).toBeGreaterThan(0);
    expect(e6).toBeGreaterThan(0);
    expect(e4).toBeGreaterThan(0);

    // Новый раздел читает § `E4` как «до», ровно как § `[Q1]`, § `[E6]` и § `[E7]`.
    expect(e8).toBeGreaterThan(e7);
    expect(e8).toBeLessThan(e4);

    for (const heading of [
      '## Q1 —',
      '## E6 —',
      '## E7 —',
      '## E4 —',
      '## E4-S1 —',
      '## G.1 —',
      '## S3.4 —',
    ]) {
      expect(text, heading).toContain(heading);
    }
  });

  it('держит четыре обязательных подраздела § E8 и не печатает секретов', () => {
    const text = measurements();
    const start = text.indexOf('## E8 —');
    const end = text.indexOf('## E4 —');
    const section = text.slice(start, end);

    for (const part of [
      '### Стенд и методика',
      '### Команда (дословно)',
      '### Числа',
      '### Что этот раздел не доказывает',
      'npx vitest run src/test/epic8/endToEnd.test.ts --reporter=verbose',
    ]) {
      expect(section, part).toContain(part);
    }

    expect(section).not.toContain('token=');
    expect(section).not.toContain('notespaces://invite?');
    expect(section).not.toContain('@example.com');
  });
});

describe('E8: сквозной сценарий идёт продуктом, а не вокруг него (AC1, AC3)', () => {
  const EPIC_TEST_DIR = join(SOURCE_ROOT, 'test', 'epic8');

  it('собирает сессию существующим оркестратором и не подменяет порядок AD-30', () => {
    const support = read(join(EPIC_TEST_DIR, 'support.ts'));
    const test = read(join(EPIC_TEST_DIR, 'endToEnd.test.ts'));

    for (const needle of [
      'createSyncSession',
      'createPushRunner',
      'createPullRunner',
      'compactWithDurableStateVector',
      'FakeTransport',
    ]) {
      expect(support, needle).toContain(needle);
    }

    // Второго пути нет: ни прямого HTTP, ни своей транзакции страницы.
    for (const forbidden of ['pushSyncCommands', 'pullSyncChanges', 'applyPageInTransaction']) {
      expect(support, forbidden).not.toContain(forbidden);
    }

    expect(test).toContain('SYNC_SESSION_PHASES');
    expect(test).toContain('cursorBeforeSwitch');
    expect(test).not.toContain('withExclusiveTransaction');
  });

  it('идёт контроллерами срезов, а не операциями напрямую', () => {
    const test = read(join(EPIC_TEST_DIR, 'endToEnd.test.ts'));

    for (const needle of [
      'createWorkspaceCreateController',
      'createWorkspaceListController',
      'createWorkspaceSettingsController',
      'createWorkspaceInvitationsController',
      'createAcceptInvitationController',
      // Скобка не косметика: `createNotesList` — префикс `createNotesListController`,
      // и без неё сценарий мог бы перейти на контроллер-фабрику, оставшись зелёным.
      'createNotesList(',
    ]) {
      expect(test, needle).toContain(needle);
    }
  });

  it('печатает числа одной строкой `[E8]` без контента (AD-39)', () => {
    const test = read(join(EPIC_TEST_DIR, 'endToEnd.test.ts'));

    expect(test).toContain('[E8]');
    expect(test).toContain('process.stdout.write');
    // Ни консольного лога как «отчёта», ни base64 в выводе.
    expect(test).not.toContain('console.');
    expect(test).not.toContain("toString('base64')");
  });
});

describe('E8: отчёт эпика на месте (AC6)', () => {
  it('содержит восемь разделов и обязательные пункты', () => {
    const report = readFileSync(join(ARTIFACTS, 'epic-8-workspaces-final-report.md'), 'utf8');

    for (const heading of [
      '## 1. Стори эпика',
      '## 2. Что доказано и чем',
      '## 3. Числа эпика',
      '## 4. Переписанные старые ожидания',
      '## 5. Что эпик **не** доказывает',
      '## 6. Открытые вопросы',
      '## 7. Гейты и границы',
      '## 8. Как читать доказательства',
    ]) {
      expect(report, heading).toContain(heading);
    }

    for (const story of ['E8-S1', 'E8-S2', 'E8-S3', 'E8-S4', 'E8-S5', 'E8-S6', 'E8-S7']) {
      expect(report, story).toContain(story);
    }

    // Долги названы, а не спрятаны (AC6).
    for (const debt of ['Q2', 'Вариант B', 'R6', 'Awareness', '24.x', 'Q16']) {
      expect(report, debt).toContain(debt);
    }

    expect(report).not.toContain('token=');
    expect(report).not.toContain('@example.com');
  });
});

/**
 * Строки матрицы `workspaceLifecycle` и то, что с ними сделано.
 *
 * Записано данными, а не комментарием: `executed: false` виден в отчёте и не даёт
 * объявить матрицу проверенной целиком (AD-44).
 */
const LIFECYCLE_ROWS = [
  {
    row: 'dataMutations: CONFLICT',
    executed: true,
    evidence: "'CONFLICT'",
    where: 'второй клиент с устаревшей версией получает 409 и перечитывает состояние',
  },
  {
    row: 'createInvitation: WORKSPACE_DELETION_IN_PROGRESS',
    executed: true,
    evidence: "'WORKSPACE_DELETION_IN_PROGRESS'",
    where: 'приглашение во время саги: код дословно, второго запроса нет',
  },
  {
    row: 'revokeInvitation: WORKSPACE_DELETION_IN_PROGRESS',
    executed: true,
    evidence: 'sagaRevoke',
    where: 'второй экран открыт во время саги и отзывает приглашение',
  },
  {
    row: 'acceptInvitation: WORKSPACE_DELETION_IN_PROGRESS',
    executed: true,
    evidence: 'sagaAccept',
    where: 'приглашённый пробует принять область во время саги',
  },
  {
    row: 'ownerRestore: WORKSPACE_DELETION_IN_PROGRESS',
    executed: true,
    evidence: 'deletion-in-progress',
    where: 'восстановление во время саги: код и его типизированный класс',
  },
  {
    row: 'ownerGetStatus: ALLOWED',
    executed: true,
    evidence: 'duringSaga',
    where: 'GET во время саги отдаёт DELETING',
  },
  {
    row: 'ownerRestore: ALLOWED',
    executed: true,
    evidence: 'staleSettings.restore(true)',
    where: 'после TOMBSTONED восстановление возвращает READY',
  },
  {
    row: 'realtimeTicket: CONFLICT',
    executed: false,
    evidence: null,
    where: 'тикет запрашивает realtime-движок, а не workspace-срез; исполнен в src/test/contract/workspaceLifecycleFixtures.test.ts',
  },
  {
    row: 'memberSyncEvent: ACCESS_REVOKED',
    executed: false,
    evidence: null,
    where: 'это барьер E6-S5: вычищение данных и маркер, а не workspace-операция',
  },
  {
    row: 'ownerSyncEvent: WORKSPACE_LIFECYCLE',
    executed: false,
    evidence: null,
    where: 'это потребление pull E6-S4, отдельное от экрана и клиента области',
  },
] as const;

describe('E8: conformance workspaceLifecycle исполняется, неисполнимое названо (AC7; AD-44)', () => {
  const fixtures = (): string =>
    readFileSync(join(PROJECT_ROOT, 'contracts', 'fixtures.yaml'), 'utf8');

  it('транскрибирует строки матрицы, а не пересказывает их', () => {
    const text = fixtures();

    expect(text).toContain('workspaceLifecycle:');
    expect(text).toContain('- name: deletion mutation fence');
    expect(text).toContain('transitions: [READY, DELETING, TOMBSTONED]');
    expect(text).toContain('afterTombstoned:');

    for (const entry of LIFECYCLE_ROWS) {
      expect(text, entry.row).toContain(entry.row);
    }
  });

  it('исполняет каждую исполнимую строку в сквозном прогоне и называет причину для остальных', () => {
    const test = read(join(SOURCE_ROOT, 'test', 'epic8', 'endToEnd.test.ts'));

    for (const entry of LIFECYCLE_ROWS) {
      if (entry.executed) {
        expect(entry.evidence, entry.row).not.toBeNull();
        expect(test, `${entry.row} → ${entry.evidence ?? ''}`).toContain(entry.evidence ?? '');
      } else {
        // Неисполнимая строка обязана быть названа с причиной, а не умолчана.
        expect(entry.where.length).toBeGreaterThan(20);
        expect(entry.evidence).toBeNull();
      }
    }

    // Исполнимых строк — семь из десяти; остальные три названы с причиной.
    expect(LIFECYCLE_ROWS.filter((entry) => entry.executed)).toHaveLength(7);
    expect(LIFECYCLE_ROWS.filter((entry) => !entry.executed)).toHaveLength(3);
  });
});
