/**
 * Контракт хранилища токенов (AC4, AD-36).
 *
 * Токены живут только здесь и только в SecureStore: ни SQLite, ни `raw_json`,
 * ни URL, ни `console` их не видят (AC4, AD-39). Интерфейс намеренно узкий —
 * `get/set/delete` по трём известным ключам: реализация не может «перечислить
 * всё хранилище» или записать произвольный ключ, поэтому новые секреты
 * появляются только вместе с новой константой здесь.
 */

/** Ключи SecureStore. Точки в ключе допустимы платформой. */
export const TOKEN_KEYS = {
  access: 'session.access',
  refresh: 'session.refresh',
  accessExpiresAt: 'session.accessExpiresAt',
} as const;

/** Один из трёх ключей хранилища. */
export type TokenKey = (typeof TOKEN_KEYS)[keyof typeof TOKEN_KEYS];

export interface TokenVault {
  /** Значение ключа или `null`, если его нет. */
  get(key: TokenKey): Promise<string | null>;
  /** Записывает значение поверх существующего. */
  set(key: TokenKey, value: string): Promise<void>;
  /** Удаляет ключ; удаление отсутствующего ключа не ошибка. */
  delete(key: TokenKey): Promise<void>;
}
