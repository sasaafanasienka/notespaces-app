/**
 * Публичный API среза `shared/lib/storage` (AC1, AD-50).
 *
 * Наружу уходят только открытие базы, контракт драйвера и шесть функций
 * репозитория заметок — всё, что нужно списку, сиду, выгрузке проекции с сервера
 * (E2-S3) и окну prefetch (E2-S5: `listByIds`, `listAfter`). Ни `expo-sqlite`, ни
 * конкретный драйвер не протекают.
 * Драйвер для тестов (`db/nodeDriver`) здесь сознательно отсутствует — он
 * тянет `node:sqlite`, которого нет в runtime Expo, и Metro не должен увидеть
 * этот импорт; тесты берут его по прямому пути.
 *
 * Своей точки входа у сида (`./seed`) нет в этом файле намеренно: dev-сид —
 * не часть production-поверхности хранилища, его подключает только маршрут
 * `/dev-seed` (см. `seed/index.ts`).
 */

export { forgetRejectedAppDatabase, openAppDatabase } from './db/openDatabase';
export { isSchemaNewerThanAppError, SchemaNewerThanAppError } from './db/driver';
export type { Db, SqlDriver, SqlValue } from './db/driver';
export {
  applyPurgeInTransaction,
  applyTombstone,
  count,
  insertMany,
  listAfter,
  listByIds,
  listByLifecycle,
  listByWorkspace,
  mergeTombstone,
  upsertMany,
  upsertProjectionNote,
  type ProjectionWriteOutcome,
  type TombstoneInput,
} from './repositories/notesRepository';
export {
  UNSUPPORTED,
  type CountNotesOptions,
  type ListNotesOptions,
  type NoteInput,
  type NoteLifecycle,
  type NoteLifecycleValue,
  type NoteProjection,
  type NoteType,
  type NoteTypeValue,
  type NotesAnchor,
  type NotesPage,
  type UnsupportedValue,
} from './repositories/types';
