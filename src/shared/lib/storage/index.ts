/**
 * Публичный API среза `shared/lib/storage` (AC1, AD-50).
 *
 * Наружу уходят только открытие базы, контракт драйвера и три функции
 * репозитория заметок — всё, что нужно списку и сиду. Ни `expo-sqlite`, ни
 * конкретный драйвер не протекают. Драйвер для тестов (`db/nodeDriver`) здесь
 * сознательно отсутствует — он тянет `node:sqlite`, которого нет в runtime
 * Expo, и Metro не должен увидеть этот импорт; тесты берут его по прямому
 * пути.
 *
 * Своей точки входа у сида (`./seed`) нет в этом файле намеренно: dev-сид —
 * не часть production-поверхности хранилища, его подключает только маршрут
 * `/dev-seed` (см. `seed/index.ts`).
 */

export { openAppDatabase } from './db/openDatabase';
export { SchemaNewerThanAppError } from './db/driver';
export type { Db, SqlDriver, SqlValue } from './db/driver';
export { count, insertMany, listByWorkspace } from './repositories/notesRepository';
export type {
  CountNotesOptions,
  ListNotesOptions,
  NoteInput,
  NoteLifecycle,
  NoteLifecycleValue,
  NoteProjection,
  NoteType,
  NoteTypeValue,
  NotesPage,
  UnsupportedValue,
} from './repositories/types';
