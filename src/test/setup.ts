/**
 * Тестовая инфраструктура: сети в тестах нет (AC10, инвариант 3 эпика 2).
 *
 * Файл подключается через `setupFiles` в `vitest.config.ts`, поэтому действует
 * на каждый тестовый файл без исключений. `fetch` и `WebSocket` не «мокаются
 * ответом», а бросают: тест, который попытался выйти в сеть или открыть сокет,
 * обязан упасть, а не получить случайный ответ из staging. Для HTTP-тестов есть
 * `FakeTransport`, для realtime-тестов — `FakeWebSocket`/`FakeSyncServer`; они
 * объявляют кадры и ответы явно.
 *
 * Замена ставится и на загрузке модуля, и перед каждым тестом: `beforeEach`
 * возвращает запрет, даже если предыдущий тест подменил `fetch`/`WebSocket`
 * своим.
 */

import { beforeEach } from 'vitest';

function forbidNetwork(): never {
  throw new Error(
    'Network access is disabled in tests: use FakeTransport (src/shared/api/__tests__/fakeTransport.ts) instead of globalThis.fetch',
  );
}

function forbidWebSocket(): never {
  throw new Error(
    'Network access is disabled in tests: use FakeWebSocket (src/test/webSocket.ts) instead of globalThis.WebSocket',
  );
}

function installForbiddenGlobals(): void {
  globalThis.fetch = forbidNetwork as unknown as typeof globalThis.fetch;
  globalThis.WebSocket = forbidWebSocket as unknown as typeof globalThis.WebSocket;
}

// Запрет действует уже на загрузке setup-файла: модульный код теста тоже не
// имеет права сходить в сеть.
installForbiddenGlobals();

beforeEach(() => {
  installForbiddenGlobals();
});
