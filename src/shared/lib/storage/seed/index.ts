/**
 * Публичный API dev-сида (AC6).
 *
 * Отдельная точка входа, а не часть `storage/index.ts`: репозиторий списка и
 * сид — разные потребители, и production-поверхность среза не должна
 * предлагать «наполнить базу» наравне с чтением (AD-50). Маршрут `/dev-seed`
 * берёт сид отсюда и сам решает, когда его запускать.
 */

export {
  SEED_BASE_UPDATED_AT,
  SEED_NOTE_COUNT,
  SEED_PRNG_SEED,
  SEED_SECONDARY_NOTE_COUNT,
  SEED_SECONDARY_WORKSPACE_ID,
  SEED_WORKSPACE_ID,
  buildDevSeedNotes,
  buildSeedNotes,
  seedNoteId,
} from './fixtures';
export type { SeedFixtureOptions } from './fixtures';
export { seedDevFixture, seedNotes } from './seedNotes';
export type { SeedOptions, SeedResult } from './seedNotes';
