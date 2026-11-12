import { describe, expect, it } from 'vitest';

import * as noteTypes from '../types';
import { EMPTY_NOTES_LIST_STATE, NOTES_PAGE_SIZE } from '../types';

/**
 * Проверка констант и публичной поверхности `entities/note` (E2-S3, AC5).
 *
 * Размер страницы закреплён здесь: AC5 требует 50 строк и на первую страницу, и
 * на каждую догрузку, а «50» в трёх местах разъехалось бы молча.
 *
 * У среза больше нет workspace по умолчанию: экран получает `workspaceId` от
 * `entities/workspace`, иначе список снова зависел бы от синтетического сида.
 * Проверяется это точным списком runtime-экспортов: константы с workspace в
 * модуле не осталось (сам grep по имени — отдельная проверка AC, поэтому
 * литерала здесь нет: он дал бы ложное совпадение).
 */
describe('entities/note constants', () => {
  it('reads pages of 50 rows', () => {
    expect(NOTES_PAGE_SIZE).toBe(50);
  });

  it('exports no workspace constant, only the page size and the empty state (AC5)', () => {
    expect(Object.keys(noteTypes).sort()).toEqual(['EMPTY_NOTES_LIST_STATE', 'NOTES_PAGE_SIZE']);
  });

  it('describes the "no workspace yet" state as empty and non-loading (AC5)', () => {
    expect(EMPTY_NOTES_LIST_STATE.status).toBe('empty');
    expect(EMPTY_NOTES_LIST_STATE.rows).toEqual([]);
    expect(EMPTY_NOTES_LIST_STATE.hasMore).toBe(false);
    expect(EMPTY_NOTES_LIST_STATE.loadingMore).toBe(false);
    expect(EMPTY_NOTES_LIST_STATE.error).toBeNull();
    expect(EMPTY_NOTES_LIST_STATE.total).toBeNull();
  });
});
