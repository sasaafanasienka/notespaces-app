import { describe, expect, it } from 'vitest';

import { DEFAULT_WORKSPACE_ID, NOTES_PAGE_SIZE } from '../types';

/**
 * Проверка констант среза `entities/note`.
 *
 * Размер страницы закреплён здесь: AC5 требует 50 строк и на первую страницу, и
 * на каждую догрузку, а «50» в трёх местах разъехалось бы молча.
 *
 * `DEFAULT_WORKSPACE_ID` намеренно не сравнивается с `SEED_WORKSPACE_ID` из
 * `shared/lib/storage/seed`: dev-модуль сида не входит в публичный API среза
 * хранилища, и такой импорт — sidestep (Steiger его и ловит). Связь констант
 * держится комментарием в `types.ts` и проверкой на устройстве: список
 * показывает «Всего: 1000» на засеянной базе, и разъезд был бы виден сразу.
 */
describe('entities/note constants', () => {
  it('reads pages of 50 rows', () => {
    expect(NOTES_PAGE_SIZE).toBe(50);
  });

  it('targets a non-empty workspace', () => {
    expect(DEFAULT_WORKSPACE_ID.trim()).not.toBe('');
  });
});
