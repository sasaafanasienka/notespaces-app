/**
 * Репозиторий справочника областей: папки (имя, вид, жизненный цикл), доступные
 * офлайн (AD-24, AD-37).
 *
 * Что здесь есть и чего нет:
 * - **два писателя, оба вне pull.** Проход проекции
 *   (`shared/lib/sync/projection.ts`) пишет справочник, потому что он и так
 *   читает все страницы `GET /workspaces`, а экран областей — потому что его
 *   успешное чтение приносит актуальные имена (переименование видно без
 *   ожидания перезапуска). Chain feed справочник не пишет: в изменениях нет
 *   имён областей, они приходят только `GET /workspaces`;
 * - **один читатель** — `listAll`. Он отдаёт весь справочник: папки нужны
 *   строке списка, а не отдельному экрану, и «прочитать одну папку» здесь не
 *   запрос, а поиск в уже прочитанной карте;
 * - **удаление принадлежит одному писателю — проходу.** Только он вызывает
 *   `replaceFromAuthoritativeList`: полный список областей у него в руках, и
 *   гарды эпохи/прохода уже стоят рядом. Экран областей дописывает
 *   (`upsertMany`) и по разнице списков ничего не удаляет — иначе два писателя
 *   гонялись бы за одной и той же строкой;
 * - **одна публичная запись без удаления** — `upsertMany`: одна эксклюзивная
 *   транзакция на вызов, построчные `upsert`'ы внутри неё (AD-25). `upsertOne` и
 *   `upsertAll` — внутренние детали той же транзакции, а не второй способ записи
 *   «на будущее»;
 *
 * Границы, которые держит модуль:
 * - `kind` и `lifecycle` — строки, а не объединения: неизвестное значение
 *   сервера сохраняется как есть (AD-38), типизированный `Unsupported` решается
 *   слоем выше;
 * - имя не нормализуется и не обрезается: строка — то, что пришло с сервера, а
 *   «поправить» его значило бы показать пользователю не то имя, которое он
 *   увидит на экране области;
 * - метку сверки (`updatedAt`) передаёт вызывающий, а не репозиторий: часов у
 *   хранилища нет, и решать «когда» произошла запись оно не имеет права — в
 *   репозиториях даты не разбираются и не форматируются (страж AC3). Проход
 *   проекции и экран областей ставят одну метку на снятый список. Смысл метки —
 *   «когда справочник последний раз сверял строку с ответом сервера», как
 *   `purged_at` у маркеров отзыва доступа: диагностика, по которой ни одно
 *   решение не принимается и не должно (метка переставляется на каждой сверке и
 *   потому не говорит, когда имя изменилось);
 * - перевод «контрактная папка → вход справочника» (`toDirectoryInputs`) живёт
 *   здесь и только здесь: проход проекции и экран областей зовут его, а не свои
 *   копии, поэтому `kind` не нормализуется дважды по-разному.
 */
import type { Workspace } from '../../../api';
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
  /** Когда справочник последний раз сверял эту строку с ответом сервера (RFC 3339). */
  readonly updatedAt: string;
}

/** Вход записи: всё, что нужно, чтобы подписать строку списка. */
export interface WorkspaceDirectoryInput {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly lifecycle: string;
  /**
   * Когда справочник последний раз сверял эту строку с ответом сервера
   * (RFC 3339).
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
 * Контрактные папки → вход справочника (AD-38).
 *
 * Единственный перевод такого рода в приложении: `kind` и `lifecycle` уже
 * контрактные строки (`PERSONAL`/`SHARED`, `READY`/`DELETING`/`TOMBSTONED`), и
 * второй перевод (в проходе проекции или в экране областей) разошёлся бы с этим
 * при первом же изменении контракта. Неизвестные значения не отбрасываются: они
 * доезжают до таблицы как есть, а `Unsupported` решается слоем выше.
 *
 * `updatedAt` — метка сверки, одна на весь снятый список, и её ставит
 * вызывающий: часов у хранилища нет, в репозиториях даты не разбираются и не
 * форматируются (страж AC3), а решение «когда сверяли» принимает тот, кто снял
 * список. Переданная метка только сохраняется — по ней не принимается ни одно
 * решение (это диагностика, как `purged_at` у маркеров отзыва доступа), и
 * «когда имя изменилось» она не отвечает: сверка переставляет её каждый раз.
 */
export function toDirectoryInputs(
  workspaces: readonly Workspace[],
  updatedAt: string,
): readonly WorkspaceDirectoryInput[] {
  return workspaces.map((workspace) => ({
    id: workspace.id,
    name: workspace.name,
    kind: workspace.kind,
    lifecycle: workspace.lifecycle,
    updatedAt,
  }));
}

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
 * Стирает справочник целиком: `replaceFromAuthoritativeList` пишет его заново
 * тем же авторитетным списком.
 *
 * Константа, а не `DELETE … WHERE id NOT IN (…)` с построенными
 * placeholder'ами: `IN`-список пришлось бы собирать интерполяцией по числу
 * строк, и единственный SQL в файле менялся бы от данных. В одной эксклюзивной
 * транзакции «стереть и вставить» — ровно замена.
 */
const DELETE_ALL_SQL = 'DELETE FROM workspaces';

/**
 * Порядок чтения — по `id`: он стабилен и не зависит от имени. Сортировать по
 * `name` значило бы дать списку порядок, который меняется при переименовании, а
 * потребителю (карте папок) порядок не нужен вовсе.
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
 * Пишет строки внутри уже открытой транзакции вызывающего.
 *
 * Отдельный помощник, а не цикл по месту: им пользуются и дописывающая запись
 * (`upsertMany`), и замена справочника (`replaceFromAuthoritativeList`), и
 * второй формы «записать пачку» в файле не заводится.
 */
async function upsertAll(
  tx: SqlDriver,
  workspaces: readonly WorkspaceDirectoryInput[],
): Promise<void> {
  for (const workspace of workspaces) {
    await upsertOne(tx, workspace);
  }
}

/**
 * Записывает набор областей одной эксклюзивной транзакцией (AD-25).
 *
 * Почему одна транзакция на вызов: справочник — снимок списка областей, и
 * половина записанного списка дала бы имена, которых сервер уже не отдаёт, при
 * этом «вторая половина» выглядела бы свежей. Пустой вход — no-op: «писать
 * нечего», а не «папок не осталось». Удаление по разнице списков делается
 * заменой (`replaceFromAuthoritativeList`), а не дописыванием.
 *
 * Строки пишутся по одной (`upsertOne`, через `upsertAll`), а не склеиваются в
 * многострочный `VALUES`: список областей короткий, а построчная запись не
 * заводит второй формы SQL рядом с одиночной и не требует считать лимит
 * параметров.
 */
export async function upsertMany(
  driver: SqlDriver,
  workspaces: readonly WorkspaceDirectoryInput[],
): Promise<void> {
  if (workspaces.length === 0) {
    return;
  }

  await driver.withExclusiveTransaction(async (tx) => {
    await upsertAll(tx, workspaces);
  });
}

/**
 * Заменяет справочник авторитетным списком областей одной транзакцией (AD-25).
 *
 * Почему замена, а не «пусть копится». Справочник — не история, а подпись
 * текущего списка: строка покинутой папки умеет только ввести в заблуждение
 * («Восстановить в папку, которой нет»). Строки, которых в авторитетном полном
 * чтении больше нет, удаляются — и вместе с ними уходит имя, которое уже никто
 * не подтвердит.
 *
 * «Данных нет» и «папок не осталось» — разные вещи, и этот вход их различает:
 * `null`/`undefined` — список не читался (ошибка, `loading`, `unsupported`), и
 * справочник не трогается вовсе: ошибка чтения о доступности папок не говорит
 * ничего. Пустой массив — авторитетный ответ «папок не осталось», и он вычищает
 * таблицу; иначе последняя исчезнувшая папка осталась бы в справочнике навсегда.
 *
 * Почему `DELETE` всей таблицы, а не `NOT IN (…)`. Обе инструкции — константы
 * файла: `IN`-список пришлось бы собирать интерполяцией по числу строк, и это
 * единственный SQL в файле, который менялся бы от данных. В одной эксклюзивной
 * транзакции «стереть и вставить заново» — ровно замена; список областей
 * короткий, а читатель видит либо старое состояние, либо новое.
 */
export async function replaceFromAuthoritativeList(
  driver: SqlDriver,
  workspaces: readonly WorkspaceDirectoryInput[] | null | undefined,
): Promise<void> {
  if (workspaces === null || workspaces === undefined) {
    return;
  }

  await driver.withExclusiveTransaction(async (tx) => {
    await tx.run(DELETE_ALL_SQL);
    await upsertAll(tx, workspaces);
  });
}
