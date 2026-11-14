# E6-S1 — красный прогон стража проводки `closeSockets` (AC2)

Стенд: Windows, PowerShell 5.1, Node 22.23.4, vitest 5.1.0, настоящая SQLite
(`openTestDatabase`, временный файл), `FakeWebSocket`. Сети нет.

## Что проверялось

AC2 требует, чтобы удаление строки `closeSockets: closeAllRealtime` из
`src/shared/lib/session/index.ts` валило **тест композиции**, а не только тест
контроллера. Прогон ниже — доказательство, что тест именно это и делает.

## Красный прогон (проводка убрана)

Изменение: `closeSockets: overrides.closeSockets ?? closeAllRealtime` →
`closeSockets: overrides.closeSockets` (одна строка, затем возвращена).

Команда:

```text
npx vitest run src/shared/lib/session/__tests__/epochWiring.test.ts
```

Вывод (сокращённо, только значимые строки):

```text
 ❯ src/shared/lib/session/__tests__/epochWiring.test.ts (5 tests | 1 failed) 78ms
   ✓ E6-S1 AC1: epoch доходит до HTTP-клиента (2)
     ✓ passes a lazy getEpoch into the session client of the assembled composition 2ms
     ✓ drops a ticket whose response arrives after signOut, without parsing it 18ms
     × closes sockets before the first DELETE and increments the epoch exactly once 24ms
     ✓ completes the local logout when closing sockets throws 14ms
     ✓ increments the epoch once per exit and leaves no rows after a repeat 19ms
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected 1 to be +0 // Object.is equality
      Tests  1 failed | 4 passed (5)
```

`expected 1 to be +0` — это `realtimeSocketsCount()` внутри обработчика
`/v1/auth/logout`: без проводки сокет остаётся живым до первого `DELETE`, то
есть ровно тот дефект, который закрывает AC2. Остальные четыре теста файла
проходят, поэтому страж точечный, а не «падает всё».

## Зелёный прогон (проводка на месте)

```text
 ✓ src/shared/lib/session/__tests__/epochWiring.test.ts (5 tests) 113ms
      Tests  5 passed (5)
```

## Границы

В выводе нет ни тикета, ни токена, ни `Authorization`, ни текста заметки: тикет
в тестах — литерал `T…t` контрактной длины, токены — `access-*`/`refresh-*`
(AD-39).
