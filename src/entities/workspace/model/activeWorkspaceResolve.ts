/**
 * Активный workspace — чистая функция, а не «первый подходящий» (E8-S6, AC3;
 * AD-10, AD-24, AD-38, AD-50).
 *
 * Правило ровно одно и оно крошечное:
 * `selection` (если он есть в списке и `lifecycle = READY`) → `personalWorkspaceId`
 * (если он есть в списке) → `null`. Никакой эвристики «возьмём первый `SHARED`»
 * нет и не появится: `null` — валидный результат, и тогда экран показывает
 * существующее состояние `notes-list-workspace-missing`, а не чужую область.
 *
 * Почему это отдельный модуль, а не вычисление в разметке. Рендерера в
 * закреплённом стеке нет, поэтому «выбор главнее личной», «не-`READY` не
 * выбирается», «исчезнувший выбор не залипает» и «PERSONAL не теряется» обязаны
 * проверяться без экрана — на входах и выходах одной функции.
 *
 * Здесь же живут три перевода, без которых функцию нечем накормить:
 * - `workspaceCandidates` — из строк списка областей (`WorkspaceRow`) в
 *   кандидатов резолвера;
 * - `personalWorkspaceCandidateId` — «ровно одна распознанная `PERSONAL` с
 *   `READY`», та же семантика, что у `selectPersonalWorkspace`, но по уже
 *   прочитанному списку (сама функция резолва личной области не меняется, AC8);
 * - `knownWorkspaceCandidates` — то, что экран заметок знает без чтения списка
 *   областей: личную область из проекции и сделанный выбор.
 */

import type { Workspace } from '@/shared/api';

import type { WorkspaceSelection } from './activeWorkspaceSelection';
import {
  getWorkspaceSelection,
  resetWorkspaceSelection,
  selectWorkspace,
} from './activeWorkspaceSelection';
import type { WorkspaceRow } from './workspaceListState';

/** Вид области — значения контракта, а не локальное переименование (AD-38). */
export type ActiveWorkspaceKind = Workspace['kind'];

/** Жизненный цикл области — значения контракта (AD-38). */
export type ActiveWorkspaceLifecycle = Workspace['lifecycle'];

/**
 * Область, как её знает экран: только то, что нужно для решения.
 *
 * `name` может быть `null`: имя личной области в SQLite не хранится (AD-25), а
 * отдельного чтения ради подписи на экране заметок нет (см.
 * `knownWorkspaceCandidates`). `null` — честное «имя неизвестно», а не пустая
 * строка, которую нельзя отличить от настоящего имени.
 */
export interface ActiveWorkspaceCandidate {
  readonly id: string;
  readonly name: string | null;
  readonly kind: ActiveWorkspaceKind;
  readonly lifecycle: ActiveWorkspaceLifecycle;
}

/** Результат резолва: чем читать список заметок и что подписать (AC1, AC7). */
export interface ActiveWorkspace {
  readonly id: string;
  readonly name: string | null;
  readonly kind: ActiveWorkspaceKind;
  /**
   * Откуда взят: явный выбор пользователя или личная область по умолчанию.
   *
   * Это не диагностика, а решение: экран списка областей по нему понимает, что
   * сохранённый выбор не пережил перечитывания списка (AC3), и снимает его.
   */
  readonly source: 'selection' | 'personal';
}

/** Вход резолва: ровно три вещи, которые знает экран (AC3). */
export interface ResolveActiveWorkspaceInput {
  /** Идентификатор выбранной области; `null` — пользователь не выбирал. */
  readonly selection: string | null;
  /** Личная область из проекции (AD-10); `null` — ещё не найдена. */
  readonly personalWorkspaceId: string | null;
  /** Области, которые экран считает доступными. */
  readonly workspaces: readonly ActiveWorkspaceCandidate[];
}

/**
 * Считает активный workspace (AC3).
 *
 * Порядок проверок — часть контракта:
 * 1. `selection` есть в списке **и** его `lifecycle = READY` → он;
 * 2. иначе `personalWorkspaceId` есть в списке → он (PERSONAL не теряется сменой
 *    выбора: он остаётся в списке и остаётся доступным, AC3);
 * 3. иначе `null` — и это честный ответ, а не повод взять первую строку.
 *
 * `selection`, совпадающий с `personalWorkspaceId`, возвращается как выбор: у
 * него есть имя (пользователь видел его в списке), и заголовок экрана заметок не
 * должен внезапно стать «Личная» после явного выбора личной области.
 */
export function resolveActiveWorkspace(
  input: ResolveActiveWorkspaceInput,
): ActiveWorkspace | null {
  const selected =
    input.selection === null
      ? undefined
      : input.workspaces.find((workspace) => workspace.id === input.selection);

  if (selected !== undefined && selected.lifecycle === 'READY') {
    return toActiveWorkspace(selected, 'selection');
  }

  const personal =
    input.personalWorkspaceId === null
      ? undefined
      : input.workspaces.find((workspace) => workspace.id === input.personalWorkspaceId);

  if (personal !== undefined) {
    return toActiveWorkspace(personal, 'personal');
  }

  return null;
}

function toActiveWorkspace(
  candidate: ActiveWorkspaceCandidate,
  source: ActiveWorkspace['source'],
): ActiveWorkspace {
  return {
    id: candidate.id,
    name: candidate.name,
    kind: candidate.kind,
    source,
  };
}

/**
 * Перевод строк списка областей в кандидатов резолвера (AC3).
 *
 * `lifecycle` берётся из строки, а не выводится из `capabilities.canCreateNotes`:
 * право — это следствие состояния, и решать по праву значило бы завести второй
 * предикат готовности. Незнакомый `lifecycle` до строки не доходит —
 * `buildWorkspaceListState` отдаёт `Unsupported` (AD-38).
 */
export function workspaceCandidates(
  rows: readonly WorkspaceRow[],
): readonly ActiveWorkspaceCandidate[] {
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind === 'personal' ? 'PERSONAL' : 'SHARED',
    lifecycle: row.lifecycle,
  }));
}

/**
 * Личная область из уже прочитанного списка (AC3, AC8).
 *
 * Ровно одна распознанная `PERSONAL` с `READY` — её идентификатор; ноль или
 * больше одной — `null`. Это та же семантика, что у `selectPersonalWorkspace`
 * (`AMBIGUOUS` терминален, «взять первый» запрещено), но применённая к списку,
 * который экран уже держит: второй резолв личной области в приложении не
 * появляется, а сама функция из `shared/lib/sync` не меняется.
 */
export function personalWorkspaceCandidateId(
  workspaces: readonly ActiveWorkspaceCandidate[],
): string | null {
  const personal = workspaces.filter(
    (workspace) => workspace.kind === 'PERSONAL' && workspace.lifecycle === 'READY',
  );
  const [first] = personal;

  return personal.length === 1 && first !== undefined ? first.id : null;
}

/**
 * Области, которые экран заметок знает без чтения `GET /workspaces` (AC5).
 *
 * Личная область приходит из проекции (`useActiveWorkspace`), выбор — из
 * хранилища процесса. Обе «готовы» по своему происхождению, а не по догадке:
 * проекция ставит `workspaceId` только найденной `PERSONAL` с `READY`, а выбрать
 * можно лишь строку, у которой действие показано (AC6).
 *
 * Почему экран заметок не читает список областей сам: это была бы вторая
 * онлайн-поверхность чтения и сетевой проход в `DEGRADED`, где архитектура его
 * намеренно не начинает (AD-36). Следствие названо честно: имя личной области до
 * первого выбора неизвестно (в SQLite его нет, AD-25), а мёртвый выбор снимает
 * экран списка областей — единственный, у кого список авторитетный (AC3).
 */
export function knownWorkspaceCandidates(input: {
  readonly personalWorkspaceId: string | null;
  readonly selection: WorkspaceSelection | null;
}): readonly ActiveWorkspaceCandidate[] {
  const candidates: ActiveWorkspaceCandidate[] = [];

  if (input.selection !== null) {
    candidates.push({
      id: input.selection.workspaceId,
      name: input.selection.name,
      kind: input.selection.kind,
      lifecycle: 'READY',
    });
  }

  if (
    input.personalWorkspaceId !== null &&
    input.personalWorkspaceId !== (input.selection === null ? null : input.selection.workspaceId)
  ) {
    candidates.push({
      id: input.personalWorkspaceId,
      name: null,
      kind: 'PERSONAL',
      lifecycle: 'READY',
    });
  }

  return candidates;
}

/**
 * Снимает выбор, которого больше нет среди доступных (AC3).
 *
 * Решение принимает тот же резолвер: если выбор не пережил его правила, он
 * мёртв, и активной становится личная область. Вызывается только тогда, когда
 * список авторитетен (прочитан целиком): `loading`/`error`/`unsupported` о
 * доступности области не говорят ничего, и стирать по ним выбор значило бы
 * терять его при каждом открытии экрана.
 *
 * Возвращает `true`, если выбор был снят.
 */
export function reconcileWorkspaceSelection(input: ResolveActiveWorkspaceInput): boolean {
  if (input.selection === null) {
    return false;
  }

  // Вход мог устареть: между рендером экрана и этим вызовом пользователь успел
  // выбрать другую область. Решение принимается по тому, что лежит в хранилище
  // сейчас, — иначе снятие старого выбора воскресило бы его поверх нового.
  const current = getWorkspaceSelection();

  if (current === null || current.workspaceId !== input.selection) {
    return false;
  }

  const active = resolveActiveWorkspace(input);

  if (active === null || active.source !== 'selection') {
    resetWorkspaceSelection();

    return true;
  }

  // Область переименовали (E8-S2) — подпись на экране заметок не должна остаться
  // старой. Значение не кешируется: оно заменяется тем, что только что прочитано,
  // и повторный вызов с тем же именем ничего не меняет (`selectWorkspace`).
  if (active.name !== null) {
    selectWorkspace({ workspaceId: active.id, name: active.name, kind: active.kind });
  }

  return false;
}
