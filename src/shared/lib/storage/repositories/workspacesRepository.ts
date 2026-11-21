/**
 * Репозиторий справочника областей: имена папок, доступные офлайн (AD-24, AD-37).
 *
 * Что здесь есть и чего нет:
 * - **два писателя, оба вне pull.** Проход проекции
 *   (`shared/lib/sync/projection.ts`) пишет справочник, потому что он и так
 *   читает все страницы `GET /workspaces`, а экран областей — потому что его
 *   успешное чтение приносит актуальные имена (переименование видно без
 *   ожидания перезапуска). Chain feed справочник не пишет: в изменениях нет
 *   имён областей, они приходят только `GET /workspaces`;
 * - **один читатель** — `listAll`. Он отдаёт весь справочник: имена нужны
 *   строке списка, а не отдельному экрану, и «прочитать одно имя» здесь не
 *   запрос, а поиск в уже прочитанной карте;
 * - **одна публичная запись** — `upsertMany`: одна эксклюзивная транзакция на
 *   вызов, построчные `upsert`'ы внутри неё (AD-25). `upsertOne` — внутренняя
 *   деталь той же транзакции, а не второй способ записи «на будущее»;
 *
 * Границы, которые держит модуль:
 * - `kind` и `lifecycle` — строки, а не объединения: неизвестное значение
 *   сервера сохраняется как есть (AD-38), типизированный `Unsupported` решается
 *   слоем выше;
 * - имя не нормализуется и не обрезается: строка — то, что пришло с сервера, а
 *   «поправить» его значило бы показать пользователю не то имя, которое он
 *   увидит на экране области;
 * - метку записи (`updatedAt`) передаёт вызывающий, а не репозиторий: часов у
 *   хранилища нет, и решать «когда» произошла запись оно не имеет права — в
 *   репозиториях даты не разбираются и не форматируются (страж AC3). Проход
 *   проекции и экран областей ставят одну метку на снятый список.
 */
import type { SqlDriver } from '../db/driver';

/** Колонки `workspaces` в том виде, в каком их отдаёт драйвер (snake_case). */
export interface WorkspaceDirectoryRow {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly lifecycle: string;
  readonly updated_at: string;
}

/** Строка справочника в форме среза: camelCase, без деталей SQLite. */
export interface WorkspaceDirectoryRecord {
  readonly id: string;
  /** Имя области последним известным ответом сервера. */
  readonly name: string;
  /** `PERSONAL`/`SHARED` контракта; неизвестное значение доезжает как есть (AD-38). */
  readonly kind: string;
  /** `READY`/`DELETING`/`TOMBSTONED`; неизвестное значение — как есть (AD-38). */
  readonly lifecycle: string;
  /** Когда справочник узнал эту строку (RFC 3339). */
  readonly updatedAt: string;
}

/** Вход записи: всё, что нужно, чтобы подписать строку списка. */
export interface WorkspaceDirectoryInput {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly lifecycle: string;
  /**
   * Когда справочник узнал эту строку (RFC 3339).
   *
   * Ставит вызывающий, а не репозиторий: у хранилища нет часов, а у одного
   * снятого списка областей обязана быть одна метка на все строки.
   */
  readonly updatedAt: string;
}

/** Колонки `workspaces` в порядке чтения: один список для `SELECT` и маппинга. */
const WORKSPACE_COLUMNS = ['id', 'name', 'kind', 'lifecycle', 'updated_at'] as const;

const SELECT_COLUMNS = WORKSPACE_COLUMNS.join(', ');

/**
 * Повторная запись обновляет строку. `id` в `DO UPDATE SET` нет — он ключ
 * конфликта, — а `name` обновляется: переименование области обязано доехать до
 * справочника.
 */
const UPSERT_WORKSPACE_SQL = `
INSERT INTO workspaces (${SELECT_COLUMNS})
VALUES (?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
  name = excluded.name,
  kind = excluded.kind,
  lifecycle = excluded.lifecycle,
  updated_at = excluded.updated_at
`;

/**
 * Порядок чтения — по `id`: он стабилен и не зависит от имени. Сортировать по
 * `name` значило бы дать списку порядок, который меняется при переименовании, а
 * потребителю (карте имён) порядок не нужен вовсе.
 */
const SELECT_ALL_SQL = `SELECT ${SELECT_COLUMNS} FROM workspaces ORDER BY id ASC`;

function toRecord(row: WorkspaceDirectoryRow): WorkspaceDirectoryRecord {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    lifecycle: row.lifecycle,
    updatedAt: row.updated_at,
  };
}

/** Значения колонок в порядке `WORKSPACE_COLUMNS`: список и значения не разъедутся. */
function toSqlValues(
  workspace: WorkspaceDirectoryInput,
): readonly [string, string, string, string, string] {
  return [
    workspace.id,
    workspace.name,
    workspace.kind,
    workspace.lifecycle,
    workspace.updatedAt,
  ];
}

/** Читает весь справочник. Пустая таблица — пустой массив, а не ошибка. */
export async function listAll(driver: SqlDriver): Promise<readonly WorkspaceDirectoryRecord[]> {
  const rows = await driver.getAll<WorkspaceDirectoryRow>(SELECT_ALL_SQL);

  return rows.map(toRecord);
}

/**
 * Записывает одну строку внутри уже открытой транзакции вызывающего.
 *
 * Метка записи — поле входа (`updatedAt`), а не вычисляется здесь: пакетная
 * запись ставит одну метку на весь проход, и строка не может «приехать»
 * временем, которого не было.
 */
export async function upsertOne(
  tx: SqlDriver,
  workspace: WorkspaceDirectoryInput,
): Promise<void> {
  await tx.run(UPSERT_WORKSPACE_SQL, toSqlValues(workspace));
}

/**
 * Записывает набор областей одной эксклюзивной транзакцией (AD-25).
 *
 * Почему одна транзакция на вызов: справочник — снимок списка областей, и
 * половина записанного списка дала бы имена, которых сервер уже не отдаёт, при
 * этом «вторая половина» выглядела бы свежей. Пустой вход — no-op: проход без
 * областей не чистит справочник (удаление строк — дело барьера и logout, AD-32,
 * AD-37).
 *
 * Строки пишутся по одной (`upsertOne`), а не склеиваются в многострочный
 * `VALUES`: список областей короткий, а построчная запись не заводит второй
 * формы SQL рядом с одиночной и не требует считать лимит параметров.
 */
export async function upsertMany(
  driver: SqlDriver,
  workspaces: readonly WorkspaceDirectoryInput[],
): Promise<void> {
  if (workspaces.length === 0) {
    return;
  }

  await driver.withExclusiveTransaction(async (tx) => {
    for (const workspace of workspaces) {
      await upsertOne(tx, workspace);
    }
  });
}
