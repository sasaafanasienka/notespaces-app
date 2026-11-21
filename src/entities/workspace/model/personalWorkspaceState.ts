/**
 * Чистое ядро среза `entities/workspace`: снимок движка → вид экрана (AC5, AC6).
 *
 * Здесь нет React, сети и SQLite — только перевод состояния обновления в четыре
 * статуса AC5. Поэтому правило «при `DEGRADED` обновление не начинается» и
 * правило «есть `workspaceId` — список читается, даже если последний refresh
 * упал» проверяются тестами без рендера (в закреплённом стеке нет
 * `react-test-renderer`).
 */

import { INITIAL_PROJECTION_SNAPSHOT, type ProjectionSnapshot } from '@/shared/lib/sync';

import type { PersonalWorkspaceStatus, PersonalWorkspaceView } from './types';

/**
 * Единственное состояние сессии, при котором обновление проекции начинается
 * (AC6, AD-36).
 *
 * `DEGRADED` разрешает локальное чтение, но не выгрузку: access-токен не
 * обновлён, и сетевой проход всё равно упадёт — начинать его значит показать
 * пользователю ошибку, которой он не может помешать.
 */
export const PROJECTION_ENABLED_SESSION_STATE = 'AUTHENTICATED';

/** Разрешён ли сетевой проход по состоянию сессии (AC6). */
export function isProjectionEnabled(sessionState: string): boolean {
  return sessionState === PROJECTION_ENABLED_SESSION_STATE;
}

/**
 * Нужно ли забыть найденный workspace (AD-37, AC6).
 *
 * `LOGGED_OUT` и `REJECTED` — состояния, в которых сессии нет: следующий вход
 * обязан снова спросить `GET /workspaces`, иначе проекция пошла бы в workspace
 * предыдущего пользователя. При `DEGRADED` сброса нет: офлайн-чтение работает с
 * уже найденным workspace (AD-24).
 */
export function shouldResetProjection(sessionState: string): boolean {
  return sessionState === 'LOGGED_OUT' || sessionState === 'REJECTED';
}

/** Вход перевода: состояние сессии нужно только для «нечего показать» (AC7). */
export interface ToPersonalWorkspaceViewInput {
  readonly sessionState: string;
}

/**
 * Переводит снимок движка в вид экрана (AC5).
 *
 * Порядок решений важен:
 * 1. workspace найден → `ready`, даже если последний проход упал: строки лежат
 *    в SQLite, а ошибка обновления показывается баннером (AC7);
 * 2. `missing` → ноль или больше одного личного workspace, повтор не поможет
 *    (AC1);
 * 3. отказ сети/контракта без известного workspace → `error` с повтором;
 * 4. сессия не позволяет начинать обновление, а локальная проекция пуста
 *    (например, `DEGRADED` на холодном старте без данных) → `missing`: рабочую
 *    область определить нечем, и пользователь видит это, а не скелетоны;
 * 5. иначе → `resolving`.
 */
export function toPersonalWorkspaceView(
  snapshot: ProjectionSnapshot,
  input: ToPersonalWorkspaceViewInput,
): PersonalWorkspaceView {
  const status = resolveStatus(snapshot, input);

  return {
    status,
    workspaceId: snapshot.workspaceId,
    error: snapshot.error,
    workspaceError: snapshot.workspaceError,
    revision: snapshot.revision,
    isRefreshing: snapshot.phase === 'resolving' || snapshot.phase === 'refreshing',
    workspaceSource: snapshot.workspaceSource,
  };
}

function resolveStatus(
  snapshot: ProjectionSnapshot,
  input: ToPersonalWorkspaceViewInput,
): PersonalWorkspaceStatus {
  if (snapshot.workspaceId !== null) {
    return 'ready';
  }

  if (snapshot.phase === 'missing') {
    return 'missing';
  }

  if (snapshot.phase === 'error') {
    return 'error';
  }

  if (snapshot.phase === 'idle' && !isProjectionEnabled(input.sessionState)) {
    // Сети нет и локальная проекция пуста: определить workspace нечем —
    // это и есть «не найден», а не бесконечные скелетоны (AD-24, AC7).
    return 'missing';
  }

  return 'resolving';
}

/** Вид до первого обновления: скелетоны, пока сессия позволяет начинать (AC6). */
export function createInitialPersonalWorkspaceView(
  input: ToPersonalWorkspaceViewInput,
): PersonalWorkspaceView {
  return toPersonalWorkspaceView(INITIAL_PROJECTION_SNAPSHOT, input);
}
