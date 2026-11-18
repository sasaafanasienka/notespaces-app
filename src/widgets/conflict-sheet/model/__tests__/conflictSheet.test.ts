/**
 * Модель листа конфликта (E6-S6, AC6).
 *
 * Доказывается то, что требует приёмка и что можно проверить без рендерера:
 * `currentVersion` и `fields[]` (path/base/local/remote) присутствуют в виде,
 * резолюция предлагается только когда она возможна, недоступность объяснена
 * словарём (а не `detail`), и лист умеет ровно два действия — повторить и
 * закрыть. Автоматической резолюции и таймера в модели нет: это проверяется
 * статическим стражем `src/test/__tests__/conflictSheetBoundary.test.ts`.
 */

import { describe, expect, it } from 'vitest';

import type { ConflictSheetConflict } from '../conflictSheet';
import {
  buildConflictSheetView,
  conflictFieldTestId,
  CONFLICT_SHEET_TEST_IDS,
  CONFLICT_SHEET_TEXTS,
  formatConflictValue,
} from '../conflictSheet';

/** Конфликт в том виде, в каком его отдаёт `entities/note`. */
function makeConflict(
  overrides: Partial<ConflictSheetConflict> = {},
): ConflictSheetConflict {
  return {
    entityId: '01JNOTE00000000000000000A',
    currentVersion: 7,
    fields: [
      { path: 'title', base: 'старое', local: 'моё', remote: 'чужое' },
      { path: 'lifecycle', base: null, local: 'READY', remote: 'TOMBSTONED' },
    ],
    resolvable: true,
    blockedReason: null,
    ...overrides,
  };
}

describe('buildConflictSheetView (AC6)', () => {
  it('carries entityId, currentVersion and every field path/base/local/remote', () => {
    const view = buildConflictSheetView(makeConflict());

    expect(view.entityId).toBe('01JNOTE00000000000000000A');
    expect(view.versionLabel).toBe(CONFLICT_SHEET_TEXTS.currentVersion(7));
    expect(view.fields).toHaveLength(2);
    expect(view.fields[0]).toEqual({
      testID: conflictFieldTestId(0),
      path: 'title',
      base: 'старое',
      local: 'моё',
      remote: 'чужое',
    });
    expect(view.fields[1]).toEqual({
      testID: conflictFieldTestId(1),
      path: 'lifecycle',
      base: 'null',
      local: 'READY',
      remote: 'TOMBSTONED',
    });
  });

  it('offers exactly two actions with the contract testIDs', () => {
    const view = buildConflictSheetView(makeConflict());

    expect(view.retry.testID).toBe('conflict-retry-current');
    expect(view.close.testID).toBe('conflict-close');
    expect(view.retry.enabled).toBe(true);
    expect(view.close.enabled).toBe(true);
    expect(Object.keys(view).sort()).toEqual([
      'blockedReason',
      'close',
      'entityId',
      'fields',
      'retry',
      'subtitle',
      'title',
      'versionLabel',
    ]);
  });

  it('disables resolution and names the reason for CREATE_NOTE (AC4)', () => {
    const view = buildConflictSheetView(
      makeConflict({ resolvable: false, blockedReason: 'CREATE_NOTE' }),
    );

    expect(view.retry.enabled).toBe(false);
    expect(view.blockedReason).toBe(CONFLICT_SHEET_TEXTS.blocked.CREATE_NOTE);
    expect(view.blockedReason).toContain('already exists');
  });

  it('explains an unparsable conflict and still shows it instead of hiding it', () => {
    const view = buildConflictSheetView(
      makeConflict({
        currentVersion: null,
        fields: [],
        resolvable: false,
        blockedReason: 'INVALID_CONFLICT',
      }),
    );

    expect(view.retry.enabled).toBe(false);
    expect(view.versionLabel).toBe(CONFLICT_SHEET_TEXTS.currentVersionUnknown);
    expect(view.fields).toEqual([]);
    expect(view.blockedReason).toBe(CONFLICT_SHEET_TEXTS.blocked.INVALID_CONFLICT);
  });

  it('takes every text from the dictionary, never from a server detail', () => {
    const view = buildConflictSheetView(makeConflict());

    expect(view.title).toBe(CONFLICT_SHEET_TEXTS.title);
    expect(view.subtitle).toBe(CONFLICT_SHEET_TEXTS.subtitle);
    expect(view.retry.label).toBe(CONFLICT_SHEET_TEXTS.retry);
    expect(view.close.label).toBe(CONFLICT_SHEET_TEXTS.close);
    expect(view.blockedReason).toBeNull();
  });

  it('is pure: the same input yields the same view and the input is not mutated', () => {
    const conflict = makeConflict();
    const before = JSON.stringify(conflict);
    const first = buildConflictSheetView(conflict);
    const second = buildConflictSheetView(conflict);

    expect(second).toEqual(first);
    expect(JSON.stringify(conflict)).toBe(before);
  });

  it('does not decide anything on its own: the action set has no "take remote"', () => {
    const view = buildConflictSheetView(makeConflict());
    const actionNames = Object.keys(view.retry)
      .concat(Object.keys(view.close))
      .join(' ');

    // Лист предлагает только «повторить против текущей версии» и «закрыть»:
    // взять чужое значение вместо своего он не умеет.
    expect(actionNames).not.toMatch(/remote/);
    expect(CONFLICT_SHEET_TEST_IDS.sheet).toBe('conflict-sheet');
  });
});

describe('formatConflictValue (AC6)', () => {
  it('shows strings as they are and null as null', () => {
    expect(formatConflictValue('моё')).toBe('моё');
    expect(formatConflictValue(null)).toBe('null');
    expect(formatConflictValue('')).toBe('');
  });

  it('renders primitives and structures deterministically', () => {
    expect(formatConflictValue(3)).toBe('3');
    expect(formatConflictValue(false)).toBe('false');
    expect(formatConflictValue({ a: 1 })).toBe('{"a":1}');
    expect(formatConflictValue([1, 2])).toBe('[1,2]');
  });

  it('never throws on a value it cannot serialize', () => {
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;

    expect(formatConflictValue(circular)).toBe('unsupported');
  });
});
