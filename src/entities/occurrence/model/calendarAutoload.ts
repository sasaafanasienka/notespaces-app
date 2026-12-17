/**
 * Автодогрузка дат видимого окна календаря (CAP-5; AD-14, AD-24, AD-30, AD-36,
 * AD-51, AD-54).
 *
 * Что здесь есть:
 * - **фан-аут по заметкам** — один запрос на заметку, чьё расписание пересекает
 *   окно, с ограниченной параллельностью. Пересечение решает читатель
 *   расписаний (`listCalendarScheduleTargets`), поэтому здесь нет ни одной даты
 *   серии и ни одного правила повторения (AD-14);
 * - **чистый контроллер** с портами: тест проверяет порядок, дедупликацию,
 *   счётчики и остановку по поколению сессии без сети и без SQLite;
 * - **сборка контроллера с настоящими портами** — тот же
 *   `createAppOccurrenceWindow`, что у экрана одной заметки: запрос
 *   `GET /notes/{noteId}/occurrences?from&to`, запись — единственная
 *   транзакционная функция движка (AR8). Второго пути записи и кеша ответа нет:
 *   экран после фан-аута перечитывает проекцию (AD-51).
 *
 * Чего здесь нет и почему:
 * - **второго `pull`/`push`.** Догрузка — отдельное чтение, курсор синхронизации
 *   она не двигает (AD-30);
 * - **своего числа параллельности.** Берётся `resolveConcurrency()`
 *   (`CONTENT_MAX_CONCURRENT`, потолок 4): своё число разошлось бы с политикой
 *   фоновой догрузки;
 * - **контроллера окна на все заметки сразу.** У окна один счётчик обновлений:
 *   два одновременных `load` на одном контроллере отбрасывали бы ответы друг
 *   друга, и параллельность стала бы фикцией. Поэтому окно своё у каждой
 *   заметки;
 * - **своей арифметики над датами.** Границы окна приходят строками
 *   `YYYY-MM-DD` и уходят в запрос как есть (AD-40).
 *
 * Поколение сессии проверяется дважды: окно не применяет ответ, приехавший после
 * `signOut` (AD-36), а фан-аут перестаёт выдавать новые запросы, как только
 * поколение сменилось, — иначе вышедший пользователь продолжал бы грузить даты.
 */

import { createApiClient, createFetchTransport, type HttpTransport } from '@/shared/api';
import { resolveConcurrency } from '@/shared/lib/content';
import {
  listCalendarScheduleTargets,
  openAppDatabase,
  type SqlDriver,
} from '@/shared/lib/storage';

import {
  createAppOccurrenceWindow,
  type OccurrenceWindowClient,
  type OccurrenceWindowController,
  type OccurrenceWindowFailure,
  type OccurrenceWindowOutcome,
} from './occurrenceWindow';
import type { OccurrenceSessionAuth } from './useNoteOccurrences';

/** Заметка, которую надо спросить: идентификатор и ничего больше. */
export interface CalendarAutoloadTarget {
  /** Заметка, чьё расписание пересекает окно. */
  readonly noteId: string;
}

/**
 * Итог фан-аута: счётчики и причина отказа.
 *
 * Ни одной даты, ни одного идентификатора и ни одного элемента ответа здесь нет
 * (AD-39): экран читает проекцию, а не ответ (AD-51).
 */
export interface CalendarAutoloadSummary {
  /** Сколько заметок попало в окно после дедупликации по `noteId`. */
  readonly requested: number;
  /** У скольких заметок строки записались — только такие требуют перечитывания. */
  readonly applied: number;
  /** Сколько запросов отказало. */
  readonly failed: number;
  /** Сколько ответов отброшено: сменилось поколение сессии или запрос отменён. */
  readonly discarded: number;
  /** Причина отказа; `null` — отказов не было. */
  readonly failure: OccurrenceWindowFailure | null;
}

/** Итог «ничего не спрашивали»: один конструктор, без повторов по веткам. */
export const EMPTY_CALENDAR_AUTOLOAD_SUMMARY: CalendarAutoloadSummary = {
  requested: 0,
  applied: 0,
  failed: 0,
  discarded: 0,
  failure: null,
};

/** Порты фан-аута: ровно три подменяемые точки, по одной обязанности. */
export interface CalendarAutoloadPorts {
  /** Заметки, чьё расписание пересекает окно; чтение локальное. */
  readonly readTargets: (
    from: string,
    to: string,
  ) => Promise<readonly CalendarAutoloadTarget[]>;
  /** Одно окно одной заметки: запрос, запись и итог (сеть только здесь). */
  readonly loadNote: (
    noteId: string,
    from: string,
    to: string,
  ) => Promise<OccurrenceWindowOutcome>;
  /** Поколение сессии: смена останавливает фан-аут (AD-36). */
  readonly getEpoch: () => number;
}

/** Контроллер автодогрузки; React не нужен. */
export interface CalendarAutoload {
  /** Догружает даты окна; повторный вызов отменяет предыдущий проход. */
  run(from: string, to: string): Promise<CalendarAutoloadSummary>;
  /** Отменяет проход и окна: ответы, которым уже некуда попасть, не пишутся. */
  dispose(): void;
}

/**
 * Причина отказа по двум причинам.
 *
 * `offline` важнее прочих: когда сеть не отвечает вовсе, показывать «сервер
 * отказал» было бы неправдой о состоянии устройства. Остальные причины
 * сохраняют первую — она и объясняет, что случилось раньше.
 */
function mergeFailure(
  current: OccurrenceWindowFailure | null,
  next: OccurrenceWindowFailure | null,
): OccurrenceWindowFailure | null {
  if (next === null) {
    return current;
  }

  if (current === null) {
    return next;
  }

  return current === 'offline' || next === 'offline' ? 'offline' : current;
}

/** Идентификаторы заметок без дублей: одна заметка — один запрос. */
function uniqueNoteIds(targets: readonly CalendarAutoloadTarget[]): readonly string[] {
  const seen = new Set<string>();
  const noteIds: string[] = [];

  for (const target of targets) {
    if (seen.has(target.noteId)) {
      continue;
    }

    seen.add(target.noteId);
    noteIds.push(target.noteId);
  }

  return noteIds;
}

/**
 * Создаёт контроллер фан-аута.
 *
 * Проход старший побеждает: новый `run` увеличивает номер, и работы прошлого
 * прохода перестают начинать запросы, а их ответы не учитываются. Это тот же
 * приём, что у окна и у страницы pull, и он нужен здесь потому, что `reload`
 * (возврат с заметки, повтор чтения) может начаться, пока предыдущий проход ещё
 * в полёте.
 *
 * Порядок «сначала локальное, потом сеть» держит вызывающий: контроллер ленты
 * публикует прочитанные строки до вызова `run`.
 */
export function createCalendarAutoload(ports: CalendarAutoloadPorts): CalendarAutoload {
  // Аргумент — `undefined`: число берётся существующее (`CONTENT_MAX_CONCURRENT`),
  // своё значение политики здесь не объявляется.
  const concurrency = resolveConcurrency(undefined);
  let generation = 0;
  let disposed = false;

  return {
    async run(from: string, to: string): Promise<CalendarAutoloadSummary> {
      if (disposed) {
        return EMPTY_CALENDAR_AUTOLOAD_SUMMARY;
      }

      generation += 1;
      const current = generation;

      let targets: readonly CalendarAutoloadTarget[];

      try {
        targets = await ports.readTargets(from, to);
      } catch {
        // Список целей не прочитался: это не отказ сети, но и обновления не
        // было — экран покажет честное «не удалось обновить», а не «пусто».
        return { ...EMPTY_CALENDAR_AUTOLOAD_SUMMARY, failure: 'unknown' };
      }

      if (disposed || current !== generation) {
        return EMPTY_CALENDAR_AUTOLOAD_SUMMARY;
      }

      const epoch = ports.getEpoch();
      const noteIds = uniqueNoteIds(targets);

      let applied = 0;
      let failed = 0;
      let discarded = 0;
      let settled = 0;
      let failure: OccurrenceWindowFailure | null = null;
      let stopped = false;
      let cursor = 0;

      const worker = async (): Promise<void> => {
        while (!stopped && cursor < noteIds.length) {
          if (disposed || current !== generation) {
            stopped = true;

            return;
          }

          if (ports.getEpoch() !== epoch) {
            // Сессия сменилась: ответы этой сессии применять некуда, а новые
            // запросы от имени прежнего пользователя отправлять нельзя (AD-36).
            stopped = true;

            return;
          }

          const noteId = noteIds[cursor];
          cursor += 1;

          if (noteId === undefined) {
            return;
          }

          let outcome: OccurrenceWindowOutcome;

          try {
            outcome = await ports.loadNote(noteId, from, to);
          } catch {
            outcome = {
              kind: 'failed',
              received: 0,
              applied: 0,
              ignored: 0,
              fenced: 0,
              failure: 'unknown',
            };
          }

          if (disposed || current !== generation) {
            stopped = true;

            return;
          }

          // Заметка обработана: её ответ пришёл и учтён одним из трёх исходов.
          settled += 1;

          if (outcome.kind === 'applied') {
            if (outcome.applied > 0) {
              applied += 1;
            }

            continue;
          }

          if (outcome.kind === 'failed') {
            failed += 1;
            failure = mergeFailure(failure, outcome.failure);

            continue;
          }

          discarded += 1;
        }
      };

      const workers = Array.from(
        { length: Math.min(concurrency, noteIds.length) },
        () => worker(),
      );

      await Promise.all(workers);

      // Не начатые из-за отмены заметки — тоже «ответа не будет»: считать их
      // ни обработанными, ни отказавшими нельзя.
      return {
        requested: noteIds.length,
        applied,
        failed,
        discarded: discarded + (noteIds.length - settled),
        failure,
      };
    },

    dispose(): void {
      disposed = true;
      generation += 1;
    },
  };
}

/** Зависимости сборки с настоящими портами. */
export interface AppCalendarAutoloadInput {
  /** Доступ к сессии: токен, обновление пары и поколение (AD-36). */
  readonly auth: OccurrenceSessionAuth;
  readonly openDatabase?: () => Promise<{ readonly driver: SqlDriver }>;
  /** Готовый клиент: тест и экран передают один и тот же транспорт. */
  readonly client?: OccurrenceWindowClient;
  readonly transport?: HttpTransport;
  readonly apiOrigin?: string;
  /** Note-scoped `/v2` база; для тестового транспорта и подмены среды. */
  readonly apiV2Origin?: string;
}

/**
 * Собирает автодогрузку с настоящими портами: список целей из SQLite, окно
 * заметки — через `createAppOccurrenceWindow`, приём — из `shared/api`.
 *
 * Клиент и база создаются лениво: открытие календаря без сети или с пустым
 * списком целей не должно трогать ни то, ни другое.
 */
export function createAppCalendarAutoload(
  input: AppCalendarAutoloadInput,
): CalendarAutoload {
  const openDatabase = input.openDatabase ?? openAppDatabase;
  const windows = new Map<string, OccurrenceWindowController>();
  let database: Promise<{ readonly driver: SqlDriver }> | null = null;
  let client: OccurrenceWindowClient | null = null;
  let disposed = false;

  function databaseFor(): Promise<{ readonly driver: SqlDriver }> {
    database ??= openDatabase();

    return database;
  }

  function clientFor(): OccurrenceWindowClient {
    if (client !== null) {
      return client;
    }

    client =
      input.client ??
      createApiClient({
        transport: input.transport ?? createFetchTransport(),
        apiOrigin: input.apiOrigin,
        apiV2Origin: input.apiV2Origin,
        getAccessToken: () => input.auth.getAccessToken(),
        onUnauthorized: () => input.auth.refreshAccess(),
        // Поколение читается в момент ответа, а не при создании клиента (AD-36).
        getEpoch: () => input.auth.getEpoch(),
      });

    return client;
  }

  async function windowFor(noteId: string): Promise<OccurrenceWindowController> {
    const existing = windows.get(noteId);

    if (existing !== undefined) {
      return existing;
    }

    const db = await databaseFor();
    const created = createAppOccurrenceWindow({
      driver: db.driver,
      client: clientFor(),
      getEpoch: () => input.auth.getEpoch(),
    });

    windows.set(noteId, created);

    return created;
  }

  const autoload = createCalendarAutoload({
    readTargets: async (from, to) => {
      const db = await databaseFor();

      return listCalendarScheduleTargets(db.driver, from, to);
    },
    loadNote: async (noteId, from, to) => (await windowFor(noteId)).load(noteId, { from, to }),
    getEpoch: () => input.auth.getEpoch(),
  });

  return {
    run(from: string, to: string): Promise<CalendarAutoloadSummary> {
      if (disposed) {
        return Promise.resolve(EMPTY_CALENDAR_AUTOLOAD_SUMMARY);
      }

      return autoload.run(from, to);
    },

    dispose(): void {
      disposed = true;

      for (const window of windows.values()) {
        window.dispose();
      }

      windows.clear();
      autoload.dispose();
    },
  };
}
