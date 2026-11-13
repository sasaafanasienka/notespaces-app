/**
 * Контракт драйвера локального хранилища (AD-25).
 *
 * Драйвер — это минимум, без которого не живёт ни один потребитель: выполнить
 * пачку SQL, выполнить одну запись, прочитать строки и провести работу в
 * эксклюзивной транзакции. Никаких «удобных» методов уровня репозитория здесь
 * нет: проекцию и её инварианты держит слой репозиториев (Story 1.5), а драйвер
 * только доставляет SQL до конкретной реализации (`expo-sqlite` на устройстве,
 * `node:sqlite` в тестах).
 *
 * Значения ограничены тем, что одинаково понимают обе реализации: `null`,
 * число, строка и `Uint8Array`. BLOB появился вместе с `yjs_snapshot.state`
 * (миграция v2, AD-55): Yjs-снапшот — байты, а не текст, и хранить его base64
 * значило бы исказить учёт объёма (`length(state)` считается в байтах) и
 * добавить треть к размеру. `ArrayBufferView`-подобные значения обе реализации
 * связывают нативно: `expo-sqlite` принимает `Uint8Array`, `node:sqlite`
 * возвращает его же, поэтому конверсий в драйвере нет.
 */

export type SqlValue = string | number | null | Uint8Array;

/** Именованные или позиционные параметры запроса. Позиционные — массив значений. */
export type SqlParams = readonly SqlValue[];

/**
 * Сколько ждать освобождения блокировки, прежде чем вернуть `SQLITE_BUSY` (AC3).
 * Прагма соединения: её нужно выставлять на каждом соединении, включая то,
 * которое `expo-sqlite` открывает под эксклюзивную транзакцию.
 */
export const BUSY_TIMEOUT_MS = 5000;

/**
 * Минимальный интерфейс драйвера (AC2).
 *
 * `withExclusiveTransaction` — единственная разрешённая транзакция (AD-25):
 * неэксклюзивная транзакция из `expo-sqlite` позволяет чужим запросам
 * присоединиться к ней, поэтому её в кодовой базе нет.
 */
export interface SqlDriver {
  /** Выполняет одну или несколько SQL-инструкций без параметров. */
  exec(sql: string): Promise<void>;
  /** Выполняет одну инструкцию с параметрами, результат отбрасывается. */
  run(sql: string, params?: SqlParams): Promise<void>;
  /** Читает все строки результата. */
  getAll<T>(sql: string, params?: SqlParams): Promise<T[]>;
  /**
   * Выполняет работу в эксклюзивной транзакции: `BEGIN IMMEDIATE` … `COMMIT`,
   * откат при любой ошибке. Вложенный `driver` в колбэке — та же транзакция.
   */
  withExclusiveTransaction<T>(task: (tx: SqlDriver) => Promise<T>): Promise<T>;
}

/** Открытое соединение: драйвер плюс способ его закрыть. */
export interface DbHandle {
  readonly driver: SqlDriver;
  close(): Promise<void>;
}

/** Соединение приложения: драйвер, версия схемы и закрытие. */
export interface Db extends DbHandle {
  /** Версия схемы, до которой доведена база при открытии. */
  readonly schemaVersion: number;
}

/**
 * База новее, чем знает приложение (AC6).
 *
 * Fail-fast: приложение не откатывает и не переписывает такую базу — иначе
 * более новая схема потеряла бы данные, которые эта версия приложения не
 * понимает. Лечение — обновить приложение, а не «починить» файл.
 */
export class SchemaNewerThanAppError extends Error {
  /** Версия схемы, найденная в базе. */
  readonly schemaVersion: number;
  /** Максимальная версия схемы, известная этой сборке. */
  readonly supportedVersion: number;

  constructor(schemaVersion: number, supportedVersion: number) {
    super(
      `Database schema version ${schemaVersion} is newer than supported ${supportedVersion}`,
    );
    this.name = 'SchemaNewerThanAppError';
    this.schemaVersion = schemaVersion;
    this.supportedVersion = supportedVersion;
  }
}

/**
 * Отличает отказ «схема новее приложения» от любого другого (E3H-S4, AC2).
 *
 * Проверка двойная намеренно. `instanceof` — точная и достаточная проверка
 * внутри одного бандла, но ошибка может прийти из другого экземпляра модуля
 * (пересоздание реестра в тестах, отдельный чанк): тогда прототип не совпадёт, а
 * `name` переживёт границу, потому что класс задаёт его сам. Без этой проверки
 * терминальный отказ попал бы в общий экран с кнопкой повтора, которая зовёт
 * открытие снова и снова (E3H-S4, AC2).
 */
export function isSchemaNewerThanAppError(
  value: unknown,
): value is SchemaNewerThanAppError {
  if (value instanceof SchemaNewerThanAppError) {
    return true;
  }

  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { readonly name?: unknown }).name === 'SchemaNewerThanAppError'
  );
}
