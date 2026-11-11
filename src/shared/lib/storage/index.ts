/**
 * Публичный API среза `shared/lib/storage` (AC1).
 *
 * Наружу уходят только открытие базы и типы контракта: ни `expo-sqlite`, ни
 * конкретный драйвер не протекают. Драйвер для тестов (`db/nodeDriver`) здесь
 * сознательно отсутствует — он тянет `node:sqlite`, которого нет в runtime
 * Expo, и Metro не должен увидеть этот импорт; тесты берут его по прямому пути.
 */

export { openAppDatabase } from './db/openDatabase';
export { SchemaNewerThanAppError } from './db/driver';
export type { Db, SqlDriver } from './db/driver';
