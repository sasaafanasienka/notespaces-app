/**
 * Локальный hydrate превью первой страницы списка.
 *
 * Читает SQLite через публичный `readLocalNotePreviews` — без сети и без
 * `loadNoteContent`. Страница не зовёт это напрямую (AD-50): хук prefetch
 * сидит поверх и отдаёт `previews` + флаг готовности.
 */

import {
  readLocalNotePreviews,
  type LocalNotePreviewTarget,
} from '@/shared/lib/content';
import type { Db } from '@/shared/lib/storage';

export type ContentLocalHydrateTarget = LocalNotePreviewTarget;

/** Минимальные поля строки для сборки hydrate-целей. */
export type HydrateTargetSource = {
  readonly id: string;
  readonly noteGeneration: number;
};

/**
 * Цели hydrate: drafts + первая страница `rows` (не весь накопленный список).
 *
 * `loadMore` дописывает `rows`, но gate/seed первой страницы не должны
 * перезапускаться из‑за хвоста.
 */
export function buildFirstPageHydrateTargets(
  drafts: readonly HydrateTargetSource[],
  rows: readonly HydrateTargetSource[],
  pageSize: number,
): ContentLocalHydrateTarget[] {
  return [...drafts, ...rows.slice(0, pageSize)].map((note) => ({
    noteId: note.id,
    noteGeneration: note.noteGeneration,
  }));
}

/**
 * Ключ пачки hydrate: смена множества id/generation перезапускает проход.
 *
 * Порядок входа не важен — сортируем, иначе перестановка того же набора
 * мигала бы gate. Пустой список — `''` («нечего читать» → сразу ready).
 */
export function joinHydrateTargetsKey(
  targets: readonly ContentLocalHydrateTarget[],
): string {
  if (targets.length === 0) {
    return '';
  }

  return targets
    .map((target) => `${target.noteId}\u0000${target.noteGeneration}`)
    .sort()
    .join('\u0001');
}

/**
 * Готов ли локальный hydrate для текущего workspace/пачки.
 *
 * Пустые targets / нет workspace → ready. Точное совпадение ключа → ready.
 * Если пачка уже хоть раз завершалась в этой области (`hydratedKey !== null`),
 * тоже ready: delete/refresh меняют множество id, но не должны снова включать
 * скелетоны — re-seed идёт в фоне, строки остаются на экране (optimistic UX).
 * Сброс только при смене workspace (`clearLocalHydrateSession`).
 */
export function resolveLocalHydrateReady(input: {
  readonly workspaceId: string | null;
  readonly hydrateTargets: readonly ContentLocalHydrateTarget[];
  readonly hydratedKey: string | null;
}): boolean {
  if (input.workspaceId === null || input.hydrateTargets.length === 0) {
    return true;
  }

  if (input.hydratedKey === null) {
    return false;
  }

  return true;
}

/**
 * Сброс карты/ключа при смене workspace (чужие preview не остаются).
 */
export function clearLocalHydrateSession(): {
  readonly previews: ReadonlyMap<string, string>;
  readonly hydratedKey: null;
} {
  return { previews: new Map(), hydratedKey: null };
}

/**
 * Merge локального seed в карту previews: пустая строка не затирает non-empty
 * (уже пришедший network/`304` preview).
 */
export function mergeLocalHydratePreviews(
  previous: ReadonlyMap<string, string>,
  seeded: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  if (seeded.size === 0) {
    return previous;
  }

  let changed = false;
  const next = new Map(previous);

  for (const [noteId, preview] of seeded) {
    const existing = next.get(noteId);

    if (preview === '' && existing !== undefined && existing !== '') {
      continue;
    }

    if (existing === preview) {
      continue;
    }

    next.set(noteId, preview);
    changed = true;
  }

  return changed ? next : previous;
}

/**
 * Читает локальные превью пачки id.
 *
 * Ошибка открытия/чтения базы → пустая карта: экран снимет скелетоны и пойдёт
 * в обычный missing/unavailable path, а не зависнет на gate.
 */
export async function hydrateLocalNotePreviews(
  openDatabase: () => Promise<Pick<Db, 'driver'>>,
  targets: readonly ContentLocalHydrateTarget[],
): Promise<ReadonlyMap<string, string>> {
  if (targets.length === 0) {
    return new Map();
  }

  try {
    const db = await openDatabase();

    return await readLocalNotePreviews(db.driver, targets);
  } catch {
    return new Map();
  }
}

/**
 * Объединяет visible + first-page id для сетевого prefetch-окна.
 *
 * Порядок: сначала first-page (стабильный seed), затем visible без дублей.
 */
export function mergePrefetchSeedIds(
  firstPageIds: readonly string[],
  visibleIds: readonly string[],
): readonly string[] {
  if (firstPageIds.length === 0) {
    return visibleIds;
  }

  if (visibleIds.length === 0) {
    return firstPageIds;
  }

  const seen = new Set<string>();
  const merged: string[] = [];

  for (const id of firstPageIds) {
    if (seen.has(id)) {
      continue;
    }

    seen.add(id);
    merged.push(id);
  }

  for (const id of visibleIds) {
    if (seen.has(id)) {
      continue;
    }

    seen.add(id);
    merged.push(id);
  }

  return merged;
}
