/**
 * Единственный модуль, который импортирует `expo-secure-store` (AC4, AD-36).
 *
 * Почему адаптер, а не прямые вызовы. `expo-secure-store` — нативный модуль: в
 * Node-тестах его нет, а единственный способ проверить маппинг ключей и
 * поведение при ошибках — подставить реализацию. Поэтому адаптер объявлен
 * здесь, а `SecureStore` подключается лениво, внутри методов адаптера: импорт
 * модуля в тесте не тянет нативную привязку, а отсутствие модуля на устройстве
 * проявляется при первом обращении, а не при старте бандла.
 *
 * Почему ленивый `import()`, а не статический. Expo-модуль при статическом
 * импорте исполняется при загрузке графа: любой тест, импортирующий движок
 * сессии, падал бы на инициализации нативной привязки. Ленивый импорт решает
 * это без `vi.mock` и не создаёт второй модуль с `expo-secure-store`.
 *
 * Настройки по умолчанию не переопределяются: `keychainService` и
 * `requireAuthentication` — платформенные решения (AD-37: защита at rest —
 * песочница ОС и файловое шифрование), и вводить биометрию в v1 нельзя.
 */

import type { TokenKey, TokenVault } from './types';

/** Минимальная поверхность `expo-secure-store`, нужная хранилищу токенов. */
export interface SecureStoreAdapter {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/**
 * Адаптер поверх `expo-secure-store` (единственное место его импорта).
 *
 * `import()` исполняется на каждый вызов: SecureStore кэширует нативную
 * привязку сам, а цена повторного `import()` после первой загрузки — попадание
 * в кэш модулей Metro.
 */
export function createExpoSecureStoreAdapter(): SecureStoreAdapter {
  return {
    async getItem(key: string): Promise<string | null> {
      const secureStore = await import('expo-secure-store');
      return secureStore.getItemAsync(key);
    },
    async setItem(key: string, value: string): Promise<void> {
      const secureStore = await import('expo-secure-store');
      await secureStore.setItemAsync(key, value);
    },
    async removeItem(key: string): Promise<void> {
      const secureStore = await import('expo-secure-store');
      await secureStore.deleteItemAsync(key);
    },
  };
}

/**
 * Хранилище токенов поверх SecureStore.
 *
 * Ключи не преобразуются: `TOKEN_KEYS` и есть имена записей. Тест
 * `secureStoreVault.test.ts` подставляет адаптер и доказывает, что движок не
 * обращается к хранилищу с другими именами.
 */
export function createSecureStoreVault(
  adapter: SecureStoreAdapter = createExpoSecureStoreAdapter(),
): TokenVault {
  return {
    async get(key: TokenKey): Promise<string | null> {
      return adapter.getItem(key);
    },
    async set(key: TokenKey, value: string): Promise<void> {
      await adapter.setItem(key, value);
    },
    async delete(key: TokenKey): Promise<void> {
      await adapter.removeItem(key);
    },
  };
}
