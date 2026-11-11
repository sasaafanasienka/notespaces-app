/**
 * Тестовая инфраструктура: сети в тестах нет (AC10, инвариант 3 эпика 2).
 *
 * Файл подключается через `setupFiles` в `vitest.config.ts`, поэтому действует
 * на каждый тестовый файл без исключений. `fetch` не «мокается ответом», а
 * бросает: тест, который попытался выйти в сеть, обязан упасть, а не получить
 * случайный ответ из staging. Для HTTP-тестов есть `FakeTransport` — он
 * объявляет ответы явно.
 *
 * Замена ставится и на загрузке модуля, и перед каждым тестом: `beforeEach`
 * возвращает запрет, даже если предыдущий тест подменил `fetch` своим.
 */

import { beforeEach } from 'vitest';

function forbidNetwork(): never {
  throw new Error(
    'Network access is disabled in tests: use FakeTransport (src/shared/api/__tests__/fakeTransport.ts) instead of globalThis.fetch',
  );
}

function installForbiddenFetch(): void {
  globalThis.fetch = forbidNetwork as unknown as typeof globalThis.fetch;
}

// Запрет действует уже на загрузке setup-файла: модульный код теста тоже не
// имеет права сходить в сеть.
installForbiddenFetch();

beforeEach(() => {
  installForbiddenFetch();
});
