/**
 * Пути эндпоинтов (AD-15: путь берётся из контракта, а не собирается по памяти).
 *
 * У клиента ровно те операции, у которых есть потребитель: bootstrap-контент
 * заметки (AD-54), авторизация (E2-S2), чтение проекции — список workspace'ов и
 * страница метаданных заметок (E2-S3) — отправка очереди намерения
 * (`POST /sync/push`, E6-S3) и чтение change feed (`GET /sync/pull`, E6-S4).
 * Остальные `operations[*]` не вызываются: создание, удаление и расписания
 * появятся со своими путями, когда появятся их потребители, а «на будущее»
 * здесь ничего не лежит.
 *
 * База (`API_ORIGIN`) приклеивается клиентом: функция возвращает только путь,
 * чтобы тест мог сравнить URL целиком и убедиться, что токен не уехал в query.
 */

/** `GET /notes/{noteId}/content` — bootstrap-контент заметки (AD-54). */
export function noteContentPath(noteId: string): string {
  return `/notes/${encodeURIComponent(noteId)}/content`;
}

/**
 * `POST /notes/{noteId}/realtime-ticket` — одноразовый тикет realtime (AD-6).
 *
 * Путь собирается только здесь: в клиенте нет ни одного шаблона URL по месту.
 * `noteId` кодируется — идентификатор приходит с сервера, и `../` в чужом
 * значении иначе сменил бы эндпоинт. Query-параметров у операции нет: тикет
 * запрашивается голым POST, а в URL сокета попадает только `ticket`.
 */
export function realtimeTicketPath(noteId: string): string {
  return `/notes/${encodeURIComponent(noteId)}/realtime-ticket`;
}

/**
 * Пути сессии (E2-S2).
 *
 * Пути не собираются из строк-шаблонов по месту: `authPaths` — единственный
 * список, и тест `client.test.ts` сравнивает URL целиком, поэтому опечатка в
 * пути видна как расхождение с контрактом, а не как `404` на устройстве.
 */
export const authPaths = {
  register: '/auth/register',
  login: '/auth/login',
  refresh: '/auth/refresh',
  logout: '/auth/logout',
  me: '/me',
} as const;

/**
 * Пути проекции (E2-S3, AC1, AC2).
 *
 * `workspaces` — список доступных workspace'ов, `notes(workspaceId)` — страница
 * метаданных заметок. `workspaceId` кодируется: идентификатор приходит с
 * сервера, но склейка пути без кодирования сделала бы `../` в чужом значении
 * сменой эндпоинта.
 */
export const projectionPaths = {
  workspaces: '/workspaces',
  /**
   * `/workspaces/{id}` — исходный путь коллекции плюс идентификатор (E8-S1).
   *
   * Один литерал `/workspaces` живёт выше: и `POST /workspaces` (E8-S1), и
   * `/workspaces/{id}` (E8-S2) собираются из него, поэтому «второй `/workspaces`»
   * не появляется ни в клиенте, ни в тестах. `workspaceId` кодируется — значение
   * приходит с сервера, и `../` в нём иначе сменил бы эндпоинт.
   */
  workspace(workspaceId: string): string {
    return `/workspaces/${encodeURIComponent(workspaceId)}`;
  },
  /**
   * `/workspaces/{id}/restore` — восстановление `TOMBSTONED`-области (E8-S2, AC5).
   *
   * Собирается из того же литерала `/workspaces`, а не из второй строки: путь
   * знает один список, и тест сравнивает URL целиком.
   */
  workspaceRestore(workspaceId: string): string {
    return `/workspaces/${encodeURIComponent(workspaceId)}/restore`;
  },
  /**
   * `/workspaces/{id}/members` — участники общей области (E8-S3, AC1).
   *
   * Собирается из того же литерала `/workspaces`, что и всё остальное: путь
   * знает один список. Query-строки у операции нет вовсе — контракт объявляет
   * ответ `{ items }` без `limit` и `cursor` (`openapi.yaml:351–372`), поэтому
   * `pageQuery` здесь не зовётся и «страница» участников не изобретается.
   */
  members(workspaceId: string): string {
    return `/workspaces/${encodeURIComponent(workspaceId)}/members`;
  },
  /**
   * `/workspaces/{id}/members/{userId}` — одна строка участия (E8-S3, AC3).
   *
   * `userId` кодируется: идентификатор приходит с сервера, и `../` в чужом
   * значении иначе сменил бы эндпоинт. Параметра `Idempotency-Key` у операции
   * нет — контракт его не объявляет (`openapi.yaml:373–393`), поэтому ключ не
   * собирается и не передаётся ни здесь, ни в клиенте.
   */
  member(workspaceId: string, userId: string): string {
    return `/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`;
  },
  /**
   * `/workspaces/{id}/invitations` — приглашения общей области (E8-S4, AC2, AC5).
   *
   * Собирается из того же литерала `/workspaces`, что и всё остальное: путь знает
   * один список. Query-строки у операции нет — контракт объявляет ответ `{ items }`
   * без `limit` и `cursor` (`openapi.yaml:394–420`), поэтому `pageQuery` здесь не
   * зовётся и «страница приглашений» не изобретается.
   */
  invitations(workspaceId: string): string {
    return `/workspaces/${encodeURIComponent(workspaceId)}/invitations`;
  },
  /**
   * `/workspaces/{id}/invitations/{invitationId}` — одно приглашение (E8-S4, AC6).
   *
   * `invitationId` кодируется: идентификатор приходит с сервера, и `../` в чужом
   * значении иначе сменил бы эндпоинт. Параметра `Idempotency-Key` у операции
   * нет — контракт его не объявляет (`openapi.yaml:453–474`), поэтому ключ не
   * собирается и не передаётся ни здесь, ни в клиенте.
   */
  invitation(workspaceId: string, invitationId: string): string {
    return `/workspaces/${encodeURIComponent(workspaceId)}/invitations/${encodeURIComponent(invitationId)}`;
  },
  notes(workspaceId: string): string {
    return `/workspaces/${encodeURIComponent(workspaceId)}/notes`;
  },
} as const;

/**
 * Путь приёма приглашения (E8-S5, AC3; AD-13, AD-15, AD-48).
 *
 * `POST /invitations/accept` — операция без path- и query-параметров
 * (`openapi.yaml:475–502`), поэтому путь остаётся ровно литералом: у него нет ни
 * `workspaceId`, ни `invitationId`, ни курсора, и склеивать здесь нечего. Второго
 * литерала `/invitations/accept` нет ни в клиенте, ни в тестах, а значит опечатка
 * в пути видна как расхождение с контрактом, а не как `404` на устройстве.
 *
 * Токена в URL не бывает: он уходит телом запроса (AC3). Query-строки у операции
 * нет вовсе — `pageQuery` здесь не зовётся.
 */
export const invitationPaths = {
  accept: '/invitations/accept',
} as const;

/**
 * Пути синхронизации (E6-S3, E6-S4, AC1).
 *
 * `push` — `POST /sync/push` из контракта 1.1.0 (`openapi.yaml:733`). Путь не
 * собирается по месту и не параметризуется: у операции нет ни path-, ни
 * query-параметров, а идентичность команды несёт `commandId` внутри payload, а
 * не строка запроса (`Idempotency-Key` не передаётся). Поэтому токен и байты
 * команд не могут оказаться в URL.
 *
 * `pull` — `GET /sync/pull` (`openapi.yaml:776`). Курсор — query-параметр и
 * приходит из `sync_state` как одно значение; он кодируется `pageQuery`, потому
 * что может содержать `&`, `+` и `=`. Курсор не парсится и не собирается в
 * клиенте: сервер объявляет его непрозрачным, а клиент лишь передаёт его назад.
 */
export const syncPaths = {
  push: '/sync/push',
  pull: '/sync/pull',
} as const;

/**
 * Диапазон дат occurrence в query-строке (E7-S6, AC2).
 *
 * Оба значения обязательны у операции `listNoteOccurrences`
 * (`openapi.yaml:676–685`: `required: true`, `format: date`), и оба — строки
 * `YYYY-MM-DD` как есть. Клиент их не разбирает и не переводит в таймзону
 * устройства: это календарные дни серии (AD-40), а не инстанты.
 */
export interface OccurrenceRangeQuery {
  readonly from: string;
  readonly to: string;
}

/**
 * Пути occurrence (E7-S6, AC2; AD-24, AD-54).
 *
 * `list(noteId, range)` — единственный шаблон пути к датам заметки
 * (`openapi.yaml:671`). Собирается здесь, как и остальные пути, а не по месту в
 * клиенте: тест сравнивает URL целиком, поэтому опечатка видна как расхождение
 * с контрактом, а не как `404` на устройстве.
 *
 * `from`/`to` кодируются, как и `noteId`: значение приходит из состояния экрана,
 * и `&`/`#` в нём иначе добавили бы параметр или обрезали запрос. Своего
 * `pageQuery` у операции нет — курсора у неё не бывает.
 */
export const occurrencePaths = {
  list(noteId: string, range: OccurrenceRangeQuery): string {
    const from = encodeURIComponent(range.from);
    const to = encodeURIComponent(range.to);

    return `/notes/${encodeURIComponent(noteId)}/occurrences?from=${from}&to=${to}`;
  },
} as const;

/**
 * Пути edit lease 2.0.0 (AD-56): онлайн-операции права записи, не outbox.
 *
 * Все они note-scoped и уходят на `/v2`-origin. `noteId` кодируется: значение
 * приходит с сервера, и `../` в нём иначе сменил бы эндпоинт. Наблюдение и
 * renew добавляются в S3 тем же способом.
 */
/** `POST /notes/{noteId}/first-saved-version` — барьер CREATING→READY (E11-S6). */
export function firstSavedVersionPath(noteId: string): string {
  return `/notes/${encodeURIComponent(noteId)}/first-saved-version`;
}

export const leasePaths = {
  observe(noteId: string): string {
    return `/notes/${encodeURIComponent(noteId)}/lease`;
  },
  acquire(noteId: string): string {
    return `/notes/${encodeURIComponent(noteId)}/lease/acquire`;
  },
  renew(noteId: string): string {
    return `/notes/${encodeURIComponent(noteId)}/lease/renew`;
  },
  release(noteId: string): string {
    return `/notes/${encodeURIComponent(noteId)}/lease/release`;
  },
} as const;

/**
 * `?version=N` — обязательный query-параметр `DELETE /workspaces/{id}` (E8-S2, AC3).
 *
 * Вынесен сюда, а не собран по месту в клиенте: синтаксис URL живёт в одном
 * модуле, поэтому «второго `?version=`» с другим кодированием не появляется.
 * Число — целое `≥ 1` по контракту, но проверка диапазона не делается: клиент не
 * «исправляет» значение вызывающего, а передаёт его как есть.
 */
export function versionQuery(version: number): string {
  return `?version=${encodeURIComponent(String(version))}`;
}

/** Параметры постраничного чтения в query-строке (AC1, AC2). */
export interface PageQuery {
  /** Курсор предыдущей страницы; `null`/`undefined` — первая страница. */
  readonly cursor?: string | null;
  /** Размер страницы; отсутствие — размер по умолчанию сервера. */
  readonly limit?: number;
}

/**
 * Собирает query-строку страницы.
 *
 * Своими руками, а не `URLSearchParams`: в Hermes его поведение зависит от
 * полифила, а `encodeURIComponent` есть всегда. Значения кодируются, поэтому
 * курсор с `&` или `+` доезжает до сервера как одно значение.
 */
export function pageQuery(params: PageQuery = {}): string {
  const parts: string[] = [];

  if (params.limit !== undefined) {
    parts.push(`limit=${encodeURIComponent(String(params.limit))}`);
  }

  if (params.cursor !== undefined && params.cursor !== null) {
    parts.push(`cursor=${encodeURIComponent(params.cursor)}`);
  }

  return parts.length === 0 ? '' : `?${parts.join('&')}`;
}
