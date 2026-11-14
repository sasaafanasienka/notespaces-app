/**
 * Fence — запрет локальных записей для отозванного доступа (E6-S5; AD-32,
 * AD-37).
 *
 * Что это. Первый шаг барьера `ACCESS_REVOKED`: набор идентификаторов, для
 * которых локальная запись запрещена. Не флаг «попробуем позже», не статус
 * строки и не ожидание сети — именно набор: заметки и workspace, чей доступ
 * отозван, перечислены поимённо, и проверка отвечает на вопрос «этот id в
 * наборе?» без базы, без сети и без таймера. Поэтому её можно поставить **до**
 * любой записи — в `commitLocalUpdate`, в `enqueue` и в применении страницы —
 * и она не может «не успеть».
 *
 * Почему отдельный модуль, а не проверки по месту. Правило одно: «запись для
 * отозванного доступа отвергается». Если бы контентный слой проверял одну
 * половину условия, sync — другую, а экран — третью, то новый путь записи
 * (мост редактора, повтор из очереди, будущий экран) завёл бы четвёртую
 * копию, и она разошлась бы с остальными молча. Здесь — единственная точка
 * правила; `content/tail/outgoing.ts`, `sync/outbox/enqueue.ts`,
 * `sync/changes.ts` и провайдер тикетов зовут её, а не переписывают.
 *
 * Почему состояние в памяти, а не только в базе. Маркер
 * `access_revocations` — durable доказательство (переживает рестарт), но
 * читать его на каждую правку значило бы поставить SQLite в путь каждой
 * клавиши. Набор в памяти — быстрый ответ «эта заметка отозвана», а база
 * остаётся источником истины для «а что было до рестарта»: страница pull
 * сверяет маркеры внутри своей транзакции и наполняет этот набор. Обе части
 * описывают одно правило, а не два.
 *
 * Почему fence не снимается ничем, кроме нового поколения доступа. Частичный
 * прогресс, таймер, новый тикет и повторная страница той же generation не
 * являются доказательством, что доступ вернулся: доказательство — страница с
 * `authorizationGeneration` выше маркера, и снимает его тот же код, который
 * применяет эту страницу (`sync/changes.ts`), одной транзакцией с удалением
 * маркера. Иначе «попробуем снова» тихо вернуло бы запись в отозванный
 * workspace.
 *
 * Почему в сообщениях и ошибках можно id, но не контент. AD-39 разрешает
 * идентификаторы сущностей и коды ошибок: без id отказ нельзя сопоставить с
 * экраном. Ни текста заметки, ни payload, ни байтов здесь нет и не появляется.
 *
 * Модуль намеренно ничего не импортирует: это лист графа, поэтому его может
 * звать и контент, и sync, и `entities/note` — без кросс-импорта движков.
 */

/** Код отказа: доступ к сущности отозван (AD-32, AD-38). */
export const ACCESS_REVOKED_CODE = 'ACCESS_REVOKED' as const;

/** Что именно зафенсено: заметка или workspace. */
export type FenceScope = 'note' | 'workspace';

/**
 * Типизированный отказ «писать нельзя: доступ отозван» (AC2).
 *
 * Отдельный класс, а не `Error` с текстом: вызывающий обязан отличать отзыв от
 * «база отказала» и от «лимит превышен», не разбирая сообщение. `code` —
 * `ACCESS_REVOKED`, `scope` и `entityId` — то, что нужно экрану и диагностике.
 */
export class AccessRevokedError extends Error {
  /** Машинночитаемый код отказа. */
  readonly code = ACCESS_REVOKED_CODE;
  /** Что зафенсено: заметка или workspace. */
  readonly scope: FenceScope;
  /** Идентификатор зафенсенной сущности (AD-39 разрешает id). */
  readonly entityId: string;

  constructor(scope: FenceScope, entityId: string) {
    super(`ACCESS_REVOKED: ${scope} ${entityId} is fenced until a newer authorization generation`);
    this.name = 'AccessRevokedError';
    this.scope = scope;
    this.entityId = entityId;
  }
}

/** Зафенсенные заметки: правка контента и команды по ним запрещены. */
const fencedNotes = new Set<string>();

/** Зафенсенные workspace: применение страницы и постановка `CREATE_NOTE` запрещены. */
const fencedWorkspaces = new Set<string>();

/**
 * Заметки каждого зафенсенного workspace.
 *
 * Нужна ровно для снятия: когда страница с новым поколением возвращает доступ к
 * workspace, его заметки (в том числе те, что вернутся тем же `id` из нового
 * снапшота) обязаны перестать быть зафенсенными. Без связи «workspace → заметки»
 * `unfenceWorkspace` снимал бы только workspace, а набор заметок оставался бы
 * запертым навсегда — и заметка, вернувшаяся с тем же `id`, не смогла бы
 * сохранить ни одной правки.
 */
const notesByWorkspace = new Map<string, Set<string>>();

/**
 * Ставит заметки в fence (шаг 1 барьера, AC1).
 *
 * Возвращает число **новых** идентификаторов: повторная обработка того же
 * барьера идемпотентна, и счётчик это показывает, а не скрывает.
 *
 * `workspaceId` необязателен для чистого правила («эта заметка зафенсена») и
 * обязателен для барьера: он запоминает связь, которую снимет `unfenceWorkspace`.
 */
export function fenceNotes(noteIds: readonly string[], workspaceId?: string): number {
  let added = 0;

  for (const noteId of noteIds) {
    if (noteId.length === 0) {
      continue;
    }

    if (workspaceId !== undefined) {
      const notes = notesByWorkspace.get(workspaceId) ?? new Set<string>();
      notes.add(noteId);
      notesByWorkspace.set(workspaceId, notes);
    }

    if (fencedNotes.has(noteId)) {
      continue;
    }

    fencedNotes.add(noteId);
    added += 1;
  }

  return added;
}

/**
 * Ставит workspace в fence.
 *
 * Нужен отдельно от заметок: у `CREATE_NOTE` черновик ещё не имеет строки
 * проекции, поэтому заметку нельзя перечислить, а workspace — можно (AC5).
 */
export function fenceWorkspace(workspaceId: string): boolean {
  if (workspaceId.length === 0 || fencedWorkspaces.has(workspaceId)) {
    return false;
  }

  fencedWorkspaces.add(workspaceId);
  return true;
}

/**
 * Ставит и workspace, и его известные заметки одним вызовом.
 *
 * Порядок двух строк внутри не случаен: workspace фенсится первой, поэтому между
 * появлением заметок и их запретом нет окна, в которое запись прошла бы.
 */
export function fenceWorkspaceNotes(workspaceId: string, noteIds: readonly string[]): void {
  fenceWorkspace(workspaceId);
  fenceNotes(noteIds, workspaceId);
}

/** Снимает заметки с fence (только страница с новым поколением доступа). */
export function unfenceNotes(noteIds: readonly string[]): number {
  let removed = 0;

  for (const noteId of noteIds) {
    if (fencedNotes.delete(noteId)) {
      removed += 1;
    }
  }

  return removed;
}

/**
 * Снимает workspace с fence (только страница с новым поколением доступа).
 *
 * Заметки снимаются вместе с ним: новый доступ возвращает те же `id`, и
 * запертая навсегда заметка не смогла бы сохранить ни одной правки.
 */
export function unfenceWorkspace(workspaceId: string): boolean {
  const notes = notesByWorkspace.get(workspaceId);

  if (notes !== undefined) {
    for (const noteId of notes) {
      fencedNotes.delete(noteId);
    }
    notesByWorkspace.delete(workspaceId);
  }

  return fencedWorkspaces.delete(workspaceId);
}

/** Зафенсена ли заметка: правка контента и команды по ней запрещены (AC2). */
export function isNoteFenced(noteId: string): boolean {
  return fencedNotes.has(noteId);
}

/** Зафенсен ли workspace: применение его изменений и `CREATE_NOTE` запрещены (AC2). */
export function isWorkspaceFenced(workspaceId: string): boolean {
  return fencedWorkspaces.has(workspaceId);
}

/** Бросает `AccessRevokedError`, если заметка зафенсена (AC2). */
export function assertNoteWritable(noteId: string): void {
  if (fencedNotes.has(noteId)) {
    throw new AccessRevokedError('note', noteId);
  }
}

/**
 * Полный сброс набора (logout через wipe и тесты).
 *
 * Нужен именно сброс, а не «забыть один id»: wipe удаляет маркеры из базы
 * (AD-37), и набор в памяти обязан исчезнуть вместе с ними — иначе после входа
 * другого пользователя отозванный workspace остался бы запертым без маркера, а
 * снять fence было бы нечем.
 */
export function resetFence(): void {
  fencedNotes.clear();
  fencedWorkspaces.clear();
  notesByWorkspace.clear();
}

/** То же, что `resetFence`, но с именем для тестов: изоляция между файлами. */
export const resetFenceForTests = resetFence;
