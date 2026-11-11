/**
 * Чистое ядро состояний сессии (AC1, AC2; AD-36).
 *
 * Здесь нет ни сети, ни хранилища, ни React: только четыре состояния, клиентская
 * фаза `restoring` и таблица переходов. Это позволяет проверить всю логику
 * решений без рендера и без таймеров (AC11), а `controller.ts` остаётся
 * склейкой «сеть + vault + база».
 *
 * Почему `restoring` — не пятое состояние. Пока движок не прочитал vault и не
 * решил, сессия не находится ни в одном из четырёх состояний: `LOGGED_OUT`
 * означал бы «пользователя нет», а это ещё не известно. Поэтому `restoring` —
 * фаза клиента (bool), она не сохраняется и не влияет на переходы.
 *
 * Почему `epoch` — часть снимка, а не отдельный канал. Ответы, пришедшие после
 * явного logout, отбрасываются сравнением `epoch` до применения (AC5). Если бы
 * `epoch` жил в другом месте, каждый потребитель обязан был бы помнить о двух
 * источниках истины — и рано или поздно забыл бы про один.
 */

/** Четыре состояния сессии (AD-36). Больше состояний нет. */
export type SessionState = 'AUTHENTICATED' | 'DEGRADED' | 'REJECTED' | 'LOGGED_OUT';

/** Все состояния в объявленном порядке: для таблицы тестов и диагностики. */
export const SESSION_STATES = [
  'AUTHENTICATED',
  'DEGRADED',
  'REJECTED',
  'LOGGED_OUT',
] as const satisfies readonly SessionState[];

/** Снимок движка: то, что читают `entities/session` и gate. */
export interface SessionSnapshot {
  /** Состояние по AD-36. */
  readonly state: SessionState;
  /** Клиентская фаза: `true`, пока решение по сессии не принято. */
  readonly restoring: boolean;
  /** Поколение сессии: инкрементируется ровно один раз на явный logout (AC5). */
  readonly epoch: number;
  /** Принципал, если он известен (`GET /me`); иначе `null`. */
  readonly userId: string | null;
  /** Email принципала для подписи; пароль здесь не появляется никогда (AC7). */
  readonly email: string | null;
}

/** Снимок до первого решения: сессии ещё нет, но это ещё не logout. */
export const INITIAL_SESSION_SNAPSHOT: SessionSnapshot = {
  state: 'LOGGED_OUT',
  restoring: true,
  epoch: 0,
  userId: null,
  email: null,
};

/** События, на которые реагирует сессия. */
export type SessionEvent =
  /** Успешный вход или регистрация: пара токенов получена. */
  | { readonly type: 'signed-in'; readonly userId: string; readonly email: string }
  /**
   * Успешный refresh: сессия подтверждена (AC1).
   *
   * Принципал может быть `null`: refresh не возвращает `User`, а `GET /me`
   * выполняется отдельно. Успех refresh уже означает `AUTHENTICATED`, и
   * оставлять `DEGRADED` до ответа `/me` значило бы врать о состоянии.
   */
  | { readonly type: 'refreshed'; readonly userId: string | null; readonly email: string | null }
  /** Refresh не дошёл до сервера: `DEGRADED`, данные и токены остаются. */
  | { readonly type: 'refresh-network-failed' }
  /** Сервер отказал на refresh (`401`/`409`): `REJECTED`, read-only. */
  | { readonly type: 'refresh-rejected' }
  /** Явный logout пользователя. */
  | { readonly type: 'signed-out' }
  /** На холодном старте нет refresh-токена: сессии нет. */
  | { readonly type: 'no-session' };

/**
 * Переход по событию. Таблица — часть контракта стори (AC1), поэтому она
 * покрыта параметризованным тестом по всем парам «состояние × событие».
 *
 * Ключевые решения:
 * - сетевой отказ refresh из `REJECTED` не «оживляет» сессию: отказ сервера уже
 *   состоялся, и сеть тут ни при чём;
 * - сетевой отказ или отказ сервера на холодном старте (`LOGGED_OUT` — это
 *   состояние «решения ещё нет»), при котором refresh вообще выполнялся, даёт
 *   `DEGRADED`/`REJECTED`: токен на устройстве был, и `LOGGED_OUT` означал бы
 *   «пользователя нет», что неверно;
 * - `DEGRADED` и `REJECTED` не чистят данные (AD-37): это состояние, а не
 *   действие, и wipe делает только `signed-out`.
 */
export function transition(current: SessionState, event: SessionEvent): SessionState {
  switch (event.type) {
    case 'signed-in':
    case 'refreshed':
      return 'AUTHENTICATED';
    case 'refresh-network-failed':
      // `REJECTED` — решение сервера, сеть его не отменяет.
      return current === 'REJECTED' ? 'REJECTED' : 'DEGRADED';
    case 'refresh-rejected':
      return 'REJECTED';
    case 'signed-out':
    case 'no-session':
      return 'LOGGED_OUT';
  }
}

/**
 * Применяет событие к снимку, сохраняя `epoch`.
 *
 * `epoch` меняет только явный logout — и меняет его движок до отправки запроса,
 * а не редьюсер: иначе «ровно один раз» зависело бы от порядка вызовов.
 */
export function reduceSession(
  previous: SessionSnapshot,
  event: SessionEvent,
): SessionSnapshot {
  const state = transition(previous.state, event);

  switch (event.type) {
    case 'signed-in':
    case 'refreshed':
      return {
        ...previous,
        state,
        restoring: false,
        userId: event.userId,
        email: event.email,
      };
    case 'signed-out':
    case 'no-session':
      return {
        ...previous,
        state,
        restoring: false,
        userId: null,
        email: null,
      };
    case 'refresh-network-failed':
    case 'refresh-rejected':
      // `REJECTED` не выкидывает пользователя из его данных: он остаётся
      // владельцем локальной копии, но интерфейс становится read-only до входа.
      return { ...previous, state, restoring: false };
  }
}

/** Можно ли входить в приложение (стек), а не показывать экран входа. */
export function isSessionUsable(state: SessionState): boolean {
  return state === 'AUTHENTICATED' || state === 'DEGRADED';
}

/** Нужно ли уводить на `/sign-in` (AC8). */
export function isSessionLocked(state: SessionState): boolean {
  return state === 'LOGGED_OUT' || state === 'REJECTED';
}
