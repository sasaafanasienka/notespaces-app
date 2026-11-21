/**
 * Справочник папок на настоящем SQLite (миграция v8, AD-24, AD-37).
 *
 * Проверяются вещи, которые легко разъезжаются:
 * 1. повторная запись обновляет строку, а не создаёт вторую — переименование
 *    области доезжает до справочника без дублей;
 * 2. имя, `kind` и `lifecycle` читаются обратно как есть, включая неизвестные
 *    значения enum (AD-38);
 * 3. пустой вход — no-op: проход без областей не чистит справочник;
 * 4. одиночная запись (`upsertOne`) работает внутри чужой транзакции — так её
 *    зовёт страница pull, у которой своя транзакция (AD-25);
 * 5. перевод «контрактная папка → вход справочника» один (`toDirectoryInputs`) и
 *    не нормализует `kind`/`lifecycle`;
 * 6. `replaceFromAuthoritativeList` заменяет справочник авторитетным списком:
 *    обновляет подтверждённое, удаляет покинутое; `null` не трогает ничего
 *    (ошибка чтения не должна стоить имён), `[]` вычищает справочник.
 *
 * База — файл во временном каталоге (`openTestDatabase`): у `:memory:` другой
 * режим журнала, а поведение должно совпадать с приложением (WAL).
 */

import { afterEach, describe, expect, it } from 'vitest';

import type { Workspace } from '@/shared/api';
import type { Db } from '../../db/driver';
import { openTestDatabase } from '@/test/database';

import {
  listAll,
  replaceFromAuthoritativeList,
  toDirectoryInputs,
  upsertMany,
  upsertOne,
} from '../workspacesRepository';

let db: Db | undefined;

/** Метка записи фиксирована: тест проверяет хранение, а не часы. */
const STAMP = '2026-11-19T00:00:00.000Z';

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDb(): Promise<Db> {
  const database = await openTestDatabase();
  db = database;

  return database;
}

describe('workspacesRepository: справочник папок (v8)', () => {
  it('writes the directory and reads it back ordered by id', async () => {
    const database = await openDb();

    await upsertMany(database.driver, [
      { id: 'ws-b', name: 'Папка B', kind: 'SHARED', lifecycle: 'READY', updatedAt: STAMP },
      { id: 'ws-a', name: 'Папка A', kind: 'PERSONAL', lifecycle: 'READY', updatedAt: STAMP },
      { id: 'ws-c', name: 'Папка C', kind: 'SHARED', lifecycle: 'TOMBSTONED', updatedAt: STAMP },
    ]);

    const records = await listAll(database.driver);

    expect(records.map((record) => record.id)).toEqual(['ws-a', 'ws-b', 'ws-c']);
    expect(records.map((record) => record.name)).toEqual(['Папка A', 'Папка B', 'Папка C']);
    expect(records.map((record) => record.kind)).toEqual(['PERSONAL', 'SHARED', 'SHARED']);
    expect(records.map((record) => record.lifecycle)).toEqual(['READY', 'READY', 'TOMBSTONED']);
    // Метку записи передаёт вызывающий: она непустая и разбирается как инстант.
    expect(Number.isFinite(Date.parse(records[0]?.updatedAt ?? ''))).toBe(true);
  });

  it('updates the row on a repeated write instead of adding a second one (переименование)', async () => {
    const database = await openDb();

    await upsertMany(database.driver, [
      { id: 'ws-a', name: 'Старое имя', kind: 'SHARED', lifecycle: 'READY', updatedAt: STAMP },
    ]);
    await upsertMany(database.driver, [
      { id: 'ws-a', name: 'Новое имя', kind: 'SHARED', lifecycle: 'DELETING', updatedAt: STAMP },
    ]);

    const records = await listAll(database.driver);

    expect(records).toHaveLength(1);
    expect(records[0]?.name).toBe('Новое имя');
    expect(records[0]?.lifecycle).toBe('DELETING');
  });

  it('keeps unknown enum values as they came (AD-38)', async () => {
    const database = await openDb();

    await upsertMany(database.driver, [
      { id: 'ws-x', name: 'Будущее', kind: 'TEAM', lifecycle: 'ARCHIVED', updatedAt: STAMP },
    ]);

    const records = await listAll(database.driver);

    expect(records[0]).toMatchObject({ kind: 'TEAM', lifecycle: 'ARCHIVED' });
  });

  it('treats an empty input as a no-op and does not clear the directory', async () => {
    const database = await openDb();

    await upsertMany(database.driver, [
      { id: 'ws-a', name: 'Папка A', kind: 'PERSONAL', lifecycle: 'READY', updatedAt: STAMP },
    ]);
    await upsertMany(database.driver, []);

    expect(await listAll(database.driver)).toHaveLength(1);
  });

  it('writes one row inside the caller transaction (upsertOne)', async () => {
    const database = await openDb();

    await database.driver.withExclusiveTransaction(async (tx) => {
      await upsertOne(tx, {
        id: 'ws-a',
        name: 'Папка A',
        kind: 'SHARED',
        lifecycle: 'READY',
        updatedAt: '2026-11-19T00:00:00.000Z',
      });
    });

    const records = await listAll(database.driver);

    expect(records).toEqual([
      {
        id: 'ws-a',
        name: 'Папка A',
        kind: 'SHARED',
        lifecycle: 'READY',
        updatedAt: '2026-11-19T00:00:00.000Z',
      },
    ]);
  });
});

/** Контрактная папка: то, что приходит из `GET /workspaces`. */
function workspace(
  id: string,
  name: string,
  kind: Workspace['kind'] = 'SHARED',
  lifecycle: Workspace['lifecycle'] = 'READY',
): Workspace {
  return {
    id,
    kind,
    lifecycle,
    name,
    role: 'OWNER',
    ownerId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
    version: 1,
    createdAt: '2026-11-16T09:00:00Z',
    updatedAt: '2026-11-16T09:00:00Z',
  };
}

describe('toDirectoryInputs: один перевод контрактной папки (AD-38)', () => {
  it('переносит имя, вид и цикл как есть и ставит одну метку на список', () => {
    const inputs = toDirectoryInputs(
      [
        workspace('ws-a', 'Работа', 'PERSONAL'),
        workspace('ws-b', 'Архив', 'SHARED', 'TOMBSTONED'),
      ],
      STAMP,
    );

    expect(inputs).toEqual([
      { id: 'ws-a', name: 'Работа', kind: 'PERSONAL', lifecycle: 'READY', updatedAt: STAMP },
      { id: 'ws-b', name: 'Архив', kind: 'SHARED', lifecycle: 'TOMBSTONED', updatedAt: STAMP },
    ]);
    // Одна метка на весь снятый список: у строк одного ответа не бывает разных
    // «когда узнали».
    expect(new Set(inputs.map((input) => input.updatedAt)).size).toBe(1);
  });

  it('сохраняет незнакомое значение вместо нормализации (AD-38)', () => {
    const [input] = toDirectoryInputs(
      [workspace('ws-x', 'Будущее', 'TEAM' as Workspace['kind'], 'ARCHIVED' as Workspace['lifecycle'])],
      STAMP,
    );

    expect(input).toMatchObject({ kind: 'TEAM', lifecycle: 'ARCHIVED' });
  });
});

describe('replaceFromAuthoritativeList: справочник как подпись текущего списка', () => {
  it('обновляет подтверждённое и удаляет покинутые папки, остальные не трогает', async () => {
    const database = await openDb();

    await upsertMany(database.driver, toDirectoryInputs(
      [
        workspace('ws-a', 'Работа', 'PERSONAL'),
        workspace('ws-b', 'Дом'),
        workspace('ws-c', 'Архив'),
      ],
      STAMP,
    ));

    // Пользователь вышел из «Архива» и переименовал «Дом»: полный ответ сервера
    // больше не содержит ws-c и приносит новое имя для ws-b.
    await replaceFromAuthoritativeList(
      database.driver,
      toDirectoryInputs([workspace('ws-a', 'Работа', 'PERSONAL'), workspace('ws-b', 'Дом 2')], STAMP),
    );

    const records = await listAll(database.driver);

    expect(records.map((record) => record.id)).toEqual(['ws-a', 'ws-b']);
    expect(records.map((record) => record.name)).toEqual(['Работа', 'Дом 2']);
  });

  it('«данных нет» (null/undefined) — no-op: ошибка чтения не удаляет ни одной строки', async () => {
    const database = await openDb();

    await upsertMany(
      database.driver,
      toDirectoryInputs([workspace('ws-a', 'Работа', 'PERSONAL')], STAMP),
    );

    await replaceFromAuthoritativeList(database.driver, null);
    await replaceFromAuthoritativeList(database.driver, undefined);

    expect(await listAll(database.driver)).toHaveLength(1);
  });

  it('авторитетный пустой список вычищает справочник: последняя папка исчезла', async () => {
    const database = await openDb();

    await upsertMany(
      database.driver,
      toDirectoryInputs(
        [workspace('ws-a', 'Работа', 'PERSONAL'), workspace('ws-b', 'Дом')],
        STAMP,
      ),
    );

    // Полный ответ сервера без папок — факт, а не «данных нет»: строка, которой
    // там нет, обязана уйти, иначе имя живёт в справочнике навсегда.
    await replaceFromAuthoritativeList(database.driver, []);

    expect(await listAll(database.driver)).toEqual([]);
  });

  it('добавляет папку, которой раньше не было', async () => {
    const database = await openDb();

    await replaceFromAuthoritativeList(
      database.driver,
      toDirectoryInputs([workspace('ws-new', 'Новая')], STAMP),
    );

    const records = await listAll(database.driver);

    expect(records.map((record) => record.id)).toEqual(['ws-new']);
  });
});
