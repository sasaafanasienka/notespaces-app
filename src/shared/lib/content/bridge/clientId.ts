/**
 * `clientID` зеркала и нативного документа (E4-S2; AD-27, AD-43).
 *
 * Правило контракта: `clientID` документа случаен, никогда не `1`; у зеркала
 * свой, не равный нативному. Фикстуры с `clientID = 1` живут только в тестовых
 * документах (AR2).
 *
 * Почему зеркалу `clientID` назначает нативная сторона. В конверте ровно три
 * поля, и `clientID` в него не помещается. Совпадение идентификаторов — это не
 * косметика: Yjs смешал бы структуры двух писателей. Поэтому нативная сторона
 * выбирает идентификатор зеркала и передаёт его при монтировании WebView, а не
 * надеется на случайное совпадение двух независимых генераторов.
 *
 * Почему генератор принимает `random`. Тест обязан доказать свойство на
 * нескольких созданиях (AC3), а не поймать одно удачное совпадение: с подменой
 * источника случайности проверяется и «не 1», и «не нативный», и «не одно и то
 * же значение каждый раз».
 */

/** Зарезервированный идентификатор: контрактные фикстуры и «нулевой» писатель. */
export const RESERVED_CLIENT_ID = 1;

/** Верхняя граница `clientID` в Yjs: 32-битное целое без знака. */
const CLIENT_ID_RANGE = 0x1_0000_0000;

/** Сколько раз пробовать, прежде чем признать генератор сломанным. */
const MAX_ATTEMPTS = 1024;

/** Зарезервирован ли идентификатор (AC3). */
export function isReservedClientId(value: number): boolean {
  return value === RESERVED_CLIENT_ID;
}

/**
 * Случайный `clientID`, не равный `1` и не равный нативному (AC3).
 *
 * `random` возвращает число в `[0, 1)`; в продакшене это `Math.random`.
 */
export function allocateMirrorClientId(
  nativeClientId: number,
  random: () => number = Math.random,
): number {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const candidate = Math.floor(random() * CLIENT_ID_RANGE);

    if (!isReservedClientId(candidate) && candidate !== nativeClientId) return candidate;
  }

  // Источник случайности вернул одно и то же значение 1024 раза: вырожденный
  // случай, но детерминированный ответ лучше бесконечного цикла.
  return nativeClientId === 2 ? 3 : 2;
}

/** Носитель `clientID`: `Y.Doc` подходит по форме без импорта `yjs`. */
export interface ClientIdCarrier {
  clientID: number;
}

/**
 * Гасит зарезервированный `clientID` у только что созданного документа (AC3).
 *
 * Вызывается до первой локальной правки: после неё менять идентификатор нельзя,
 * структуры уже подписаны старым. Возвращает итоговый `clientID`.
 */
export function ensureNonReservedClientId(
  doc: ClientIdCarrier,
  random: () => number = Math.random,
): number {
  if (isReservedClientId(doc.clientID)) doc.clientID = allocateMirrorClientId(doc.clientID, random);

  return doc.clientID;
}
