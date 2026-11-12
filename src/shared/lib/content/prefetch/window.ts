/**
 * Окно prefetch — чистая функция (E2-S5, AC1; AD-54).
 *
 * Что считается окном. Видимые строки списка плюс `CONTENT_PREFETCH_AHEAD_SCREENS`
 * экранов вперёд, где экран — это число видимых строк, но не меньше
 * `CONTENT_PREFETCH_MIN_SCREEN_ROWS`. Дальше окно обрезается потолком
 * `CONTENT_PREFETCH_MAX_IDS`.
 *
 * Почему чистая функция, а не метод очереди. AC1 требует проверяемых свойств
 * (пустой вход, конец списка, дедуп, повтор с тем же входом), а проверять их
 * проще всего на функции без состояния: у неё нет ни таймеров, ни сети, ни
 * порядка вызовов. Очередь получает готовый список id и отвечает только за
 * лимиты, отмену и паузу (AC2, AC6, AC7).
 *
 * Чего здесь нет:
 * - чтения базы. «Уже скачано» и «READY» приходят входами: функция не знает ни
 *   SQLite, ни Yjs (AD-50);
 * - бюджета и вытеснения. Это E2-S6; окно лишь не просит больше, чем позволяет
 *   потолок.
 */

import {
  CONTENT_PREFETCH_AHEAD_SCREENS,
  CONTENT_PREFETCH_MAX_IDS,
  CONTENT_PREFETCH_MIN_SCREEN_ROWS,
} from '../../../config';

/**
 * Строка списка, которую видит окно.
 *
 * `ready` — `lifecycle === 'READY'` из проекции: `TOMBSTONED`/`PURGING`/`PURGED`
 * и неизвестное значение (`UNSUPPORTED`, AD-38) контент не префетчат, потому что
 * контента для них не будет или он не должен показываться.
 */
export interface PrefetchWindowRow {
  readonly id: string;
  readonly ready: boolean;
}

/** Вход окна: порядок списка, видимые строки и уже скачанное (AC1). */
export interface PrefetchWindowInput {
  /** Строки списка в порядке отображения (`updated_at DESC, id DESC`). */
  readonly rows: readonly PrefetchWindowRow[];
  /**
   * Видимые id в порядке списка.
   *
   * Порядок приходит от списка (`FlashList` отдаёт видимые элементы в порядке
   * данных), поэтому окно не пересобирает его по `rows`: оба источника обязаны
   * совпадать, а расхождение означало бы, что экран и база разошлись.
   */
  readonly visibleIds: readonly string[];
  /**
   * Id, которые уже не требуют запроса: снапшот текущей generation есть или
   * контент помечен недоступным (AC5, AC7 из E2-S4).
   */
  readonly downloadedIds?: readonly string[];
  /** Сколько экранов вперёд; по умолчанию `CONTENT_PREFETCH_AHEAD_SCREENS` (2). */
  readonly aheadScreens?: number;
  /** Минимальный размер экрана, строк; по умолчанию 8 (AC1). */
  readonly minScreenRows?: number;
  /** Потолок окна, id; по умолчанию `CONTENT_PREFETCH_MAX_IDS` (64). */
  readonly maxIds?: number;
}

/**
 * Считает окно prefetch (AC1).
 *
 * Правила и их причины:
 * - **только видимые, если ничего не известно.** Пустой вход (нет строк или нет
 *   видимых id) даёт пустое окно: угадывать «наверное, начнём с начала» значит
 *   качать контент, который пользователь не просил;
 * - **порядок списка.** Окно собирается в порядке `rows`, а не в порядке
 *   прихода видимых id: очередь обязана идти сверху вниз, иначе prefetch
 *   начинает с середины экрана;
 * - **только `READY`.** Отфильтрованные строки не занимают место в окне;
 * - **экран не меньше 8 строк.** Иначе короткий список (2–3 карточки) давал бы
 *   окно в 2 строки и prefetch перестал бы опережать скролл;
 * - **потолок 64 id.** Даже если экран огромный, один проход очереди ограничен:
 *   дальше работают бюджет сессии (AD-54) и вытеснение (AD-55).
 */
export function computePrefetchWindow(input: PrefetchWindowInput): readonly string[] {
  const aheadScreens = input.aheadScreens ?? CONTENT_PREFETCH_AHEAD_SCREENS;
  const minScreenRows = input.minScreenRows ?? CONTENT_PREFETCH_MIN_SCREEN_ROWS;
  const maxIds = input.maxIds ?? CONTENT_PREFETCH_MAX_IDS;

  if (maxIds <= 0 || input.rows.length === 0 || input.visibleIds.length === 0) {
    return [];
  }

  const visible = new Set(input.visibleIds);
  const skip = new Set(input.downloadedIds ?? []);

  // Индекс последней видимой строки: всё, что ниже него, — «впереди» по списку.
  // Ищется по `rows`, а не по `visibleIds`: видимые id могли прийти из прошлого
  // кадра, и строка, которой уже нет в списке, не должна растягивать окно.
  let lastVisibleIndex = -1;
  for (let index = 0; index < input.rows.length; index += 1) {
    const row = input.rows[index];

    if (row !== undefined && visible.has(row.id)) {
      lastVisibleIndex = index;
    }
  }

  if (lastVisibleIndex < 0) {
    // Ни одна видимая строка не найдена в списке: окно пустое. Это нормальный
    // кадр сразу после смены проекции (строки ещё не перечитаны) — prefetch
    // подождёт следующего кадра, а не начнёт качать с начала списка.
    return [];
  }

  const visibleRows = input.rows.filter((row) => visible.has(row.id));
  const screenRows = Math.max(visibleRows.length, minScreenRows);
  const aheadCount = screenRows * aheadScreens;

  const window: string[] = [];
  const included = new Set<string>();

  function push(row: PrefetchWindowRow): void {
    if (window.length >= maxIds) return;
    if (!row.ready) return;
    if (skip.has(row.id)) return;
    if (included.has(row.id)) return;

    included.add(row.id);
    window.push(row.id);
  }

  // Видимые строки идут первыми: их контент нужен пользователю прямо сейчас.
  for (const row of visibleRows) {
    push(row);
  }

  // Затем — ровно два экрана вперёд, считая только строки, которые попадут в
  // окно: не-`READY` и уже скачанные не съедают место у следующих.
  let ahead = 0;
  for (let index = lastVisibleIndex + 1; index < input.rows.length && ahead < aheadCount; index += 1) {
    const row = input.rows[index];

    if (row === undefined) continue;
    if (!row.ready || skip.has(row.id) || included.has(row.id)) continue;

    push(row);
    ahead += 1;
  }

  return window;
}
