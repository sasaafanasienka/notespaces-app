/**
 * Публичный API среза `shared/lib/storage` (AC1, AD-50).
 *
 * Наружу уходят только открытие базы, контракт драйвера, шесть функций
 * репозитория заметок, писатели подтверждённого расписания и occurrence и три
 * функции чтения — всё, что нужно списку, сиду, выгрузке проекции с сервера
 * (E2-S3), окну prefetch (E2-S5: `listByIds`, `listAfter`), странице pull и
 * барьеру авторизации (E7-S2) и экранам расписания (E7-S5/S6: `readScheduleByNote`,
 * `listOccurrencesInRange`, `readOccurrence`). Ни `expo-sqlite`, ни конкретный
 * драйвер не протекают.
 * Драйвер для тестов (`db/nodeDriver`) здесь сознательно отсутствует — он
 * тянет `node:sqlite`, которого нет в runtime Expo, и Metro не должен увидеть
 * этот импорт; тесты берут его по прямому пути.
 *
 * Формы строк (`ScheduleRow`, `OccurrenceRow`) и маппинг наружу не выходят: это
 * деталь SQLite. Наружу идёт `OccurrenceRecord` — occurrence контракта с
 * enum'ами, расширенными до строки, чтобы незнакомое значение сервера
 * дочиталось как есть (AD-38). `Schedule` — контрактный тип, его вызывающий
 * берёт из `shared/api`: второй двери к той же форме срез не открывает.
 *
 * Своей точки входа у сида (`./seed`) нет в этом файле намеренно: dev-сид —
 * не часть production-поверхности хранилища, его подключает только маршрут
 * `/dev-seed` (см. `seed/index.ts`).
 *
 * `toNoteTypeValue` выходит наружу вместе с проекцией: это тот же маппинг, что
 * уже построил `NoteProjection.type` (незнакомое значение — `UNSUPPORTED`, AD-38),
 * и экрану, у которого тип пришёл строкой из снимка сессии, нельзя заводить
 * второй список `TEXT`/`CHECKLIST`.
 */

export { forgetRejectedAppDatabase, openAppDatabase } from './db/openDatabase';
export { isSchemaNewerThanAppError, SchemaNewerThanAppError } from './db/driver';
export type { Db, SqlDriver, SqlValue } from './db/driver';
export {
  applyPurgeInTransaction,
  applyTombstone,
  count,
  countTrash,
  insertMany,
  listAfter,
  listByIds,
  listByWorkspace,
  listTrash,
  mergeTombstone,
  upsertMany,
  upsertProjectionNote,
  writeNoteScheduleFieldInTransaction,
  type ProjectionWriteOutcome,
  type TombstoneInput,
} from './repositories/notesRepository';
export {
  deleteOccurrence,
  deleteOccurrencesBySchedule,
  deleteOccurrencesByWorkspace,
  listCalendarRange,
  listOccurrencesInRange,
  readOccurrence,
  upsertOccurrence,
  type CalendarNoteEntry,
  type CalendarNoteRow,
  type OccurrenceRecord,
} from './repositories/occurrencesRepository';
export {
  deleteScheduleById,
  deleteScheduleByNote,
  deleteSchedulesByWorkspace,
  listCalendarScheduleTargets,
  readScheduleById,
  readScheduleByNote,
  upsertSchedule,
  type CalendarScheduleTarget,
  type CalendarScheduleTargetRow,
} from './repositories/schedulesRepository';
export {
  listAll as listWorkspaceDirectory,
  replaceFromAuthoritativeList as replaceWorkspaceDirectory,
  toDirectoryInputs,
  upsertMany as upsertWorkspaceDirectory,
  type WorkspaceDirectoryInput,
  type WorkspaceDirectoryRecord,
  type WorkspaceDirectoryRow,
} from './repositories/workspacesRepository';
export {
  readSavedRevision,
  writeSavedRevision,
  writeSavedRevisionInTransaction,
  type SavedRevisionScope,
  type WriteSavedRevisionInput,
} from './repositories/savedRevisionsRepository';
export { toNoteTypeValue } from './repositories/noteMapping';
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
