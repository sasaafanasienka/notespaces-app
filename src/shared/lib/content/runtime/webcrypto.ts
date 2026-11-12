/**
 * Шим `lib0/webcrypto` для React Native (AD-27, AD-43).
 *
 * Зачем. `yjs` (13.6.33) импортирует `lib0/random`, а тот — `lib0/webcrypto`.
 * У `lib0` есть отдельная React Native-сборка этого модуля, но она требует
 * `isomorphic-webcrypto`, которого нет в закреплённом стеке и который нельзя
 * добавлять (эпик 2 разрешает ровно `yjs` и `lib0`). Без шима Metro падает на
 * `import "isomorphic-webcrypto/src/react-native"` и release-сборка не
 * собирается вовсе: приложение с yjs в стеке не запускается.
 *
 * Что делает шим. Отдаёт ровно тот контракт, который ожидает `lib0`:
 * `getRandomValues(array)` заполняет массив и возвращает его. Порядок поиска:
 * 1. `globalThis.crypto.getRandomValues` — если runtime его предоставляет
 *    (Hermes, браузер, полифил), используется он;
 * 2. иначе — равномерные байты из `Math.random`.
 *
 * Принятый риск (записан в отчёте E2-S4). Fallback не криптостоек. В этом
 * эпике он используется только `yjs` для генерации `clientID` документа и
 * внутренних идентификаторов структур: требуется уникальность, а не
 * криптостойкость (AD-43 запрещает `clientID = 1`, но не требует CSPRNG).
 * Как только в стеке появится криптопровайдер (`crypto.getRandomValues` в
 * runtime или полифил), шим автоматически начнёт использовать его.
 *
 * Шим не попадает в продуктовую логику: это подмена модуля на уровне Metro,
 * а не новый владелец случайности в приложении.
 */

/** Минимальная форма WebCrypto, нужная `lib0`. */
interface WebCryptoLike {
  getRandomValues?: (array: Uint8Array) => Uint8Array;
  subtle?: unknown;
}

function runtimeCrypto(): WebCryptoLike | undefined {
  return (globalThis as { crypto?: WebCryptoLike }).crypto;
}

/**
 * `lib0` ожидает `subtle` в контракте модуля, но `yjs` его не использует
 * (хеши считаются чистым JS). Отдаём то, что даёт runtime, или `undefined`.
 */
export const subtle: unknown = runtimeCrypto()?.subtle;

/**
 * Заполняет массив случайными байтами — контракт `crypto.getRandomValues`.
 *
 * Возвращается тот же массив: `lib0` полагается на это в
 * `random.uint32`/`random.uuidv4`.
 */
export function getRandomValues<T extends Uint8Array>(array: T): T {
  const crypto = runtimeCrypto();

  if (crypto?.getRandomValues !== undefined) {
    return crypto.getRandomValues(array) as T;
  }

  for (let index = 0; index < array.length; index += 1) {
    array[index] = Math.floor(Math.random() * 256);
  }

  return array;
}
