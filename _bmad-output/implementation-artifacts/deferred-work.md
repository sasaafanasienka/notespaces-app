- source_spec: `_bmad-output/implementation-artifacts/stories/E1-S1-bootstrap-and-gates.md`
  summary: Удалить или выровнять по таблице стека зависимости шаблона, которые не используются после удаления демо-экранов (`@expo/ui`, `expo-device`, `expo-glass-effect`, `expo-image`, `expo-symbols`, `expo-web-browser`; `react-native-gesture-handler` 3.3.0 и `react-native-worklets` 0.13.0 против 3.5.0/0.13.1 в spine).
  evidence: Манифест шаблона сохранён целиком по AR1, чтобы не пересобирать каркас вручную; ни один из этих пакетов не импортируется кодом E1-S1, но все они попадают в нативную автосборку. Естественное место выравнивания — Story 1.3, когда в приложение приходят зависимости UI-кита.
- source_spec: `_bmad-output/implementation-artifacts/stories/E1-S2-design-tokens.md`
  summary: Нативная сборка Android падает на линковке C++ сторонних модулей (`ld.lld: undefined symbol: std::__ndk1::*` в `librnscreens` и `libworklets`), из-за чего остаток AC7 проверки темы на эмуляторе не закрыт.
  evidence: `npx expo run:android` в этой среде: NDK 27.1.12297006 + CMake 3.22.1 + AGP 9/Gradle 9.4.1; в CMake-кэше `ANDROID_STL=c++_shared`, но в `LINK_LIBRARIES` нет `-lc++_shared`, поэтому `librnscreens.so`/`libworklets.so` не линкуются. Точечная проба `-DANDROID_USE_LEGACY_TOOLCHAIN_FILE=ON` переносила ошибку с одного модуля на другой и была откачена. К изменению стори (CSS/токены) отношения не имеет — проявляется на любой нативной сборке этого проекта; чинится настройкой тулчейна/NDK или версиями AGP до Story 1.6 (замеры холодного старта и скролла требуют запуска на устройстве).

- source_spec: `_bmad-output/implementation-artifacts/stories/E1-S6-notes-list-screen.md`
  summary: Кнопка «Повторить» на экране списка не помогает, если упало открытие базы (например, схема новее приложения): `openAppDatabase` кэширует отклонённый промис до перезапуска процесса.
  evidence: `src/shared/lib/storage/db/openDatabase.ts` хранит `appDatabase` вместе с отказом (`appDatabase ??= openApplicationDatabase()`), поэтому повторный вызов в том же процессе возвращает тот же rejected promise. UI-повтор после такой ошибки гарантированно упадёт снова; чтобы кнопка имела смысл, нужен сброс кэша соединения в движке хранилища (Story 1.4/1.5) либо классификация ошибок и отдельный текст «перезапустите приложение». Найдено на ревью E1-S6.

- source_spec: `_bmad-output/implementation-artifacts/epic-2/stories/E2-S7-notes-list-ui-and-offline-states.md`
  summary: Показать состояние строки `unavailable` («контент не загружен, нужна сеть») на устройстве, а не только в тестах.
  evidence: На приёмочном стенде `unavailable` недостижим: при 25 заметках и бюджете 64 MiB вытеснения нет (`evicted=0`), staging отдаёт `200`/`304`, заметки с `404` в аккаунте нет. Подпись и `testID note-row-content-unavailable` проверены только `noteRowFormat.test.ts` и проводкой `contentStateFor` в `useNoteContentPrefetch`; E2-S8 может воспроизвести состояние синтетически (приёмочный сценарий вытеснения на малом бюджете или одноразовая заметка с `404`) и приложить `uiautomator dump`.

- source_spec: `_bmad-output/implementation-artifacts/epic-3/stories/E3-S2-realtime-ticket-and-redaction.md`
  summary: Передать `getEpoch` в HTTP-клиент на композиционном корне сессии, чтобы `createRealtimeTicket` действительно отбрасывал ответы старого поколения в production.
  evidence: `createApiClient` принимает `getEpoch` и покрыт тестом, но `createWiredSessionController` (`src/shared/lib/session/controller.ts`, ~`createSessionApi`/`createApiClient`) передаёт только `getAccessToken` и `onUnauthorized`; ни один вызов в `src` не передаёт `getEpoch`, поэтому проверка epoch пока недостижима вне тестов. Проводка — в E3-S3 при композиции realtime-движка; правка композиционного корня Epic 2 в объём E3-S2 не входит. Найдено на ревью E3-S2.

- source_spec: `_bmad-output/implementation-artifacts/epic-3/stories/E3-S2-realtime-ticket-and-redaction.md`
  summary: Перекодировать комментарии `src/shared/api/transport.ts` из двойной кодировки (`РЎ...`) в читаемый UTF-8.
  evidence: Файл содержит русские комментарии, записанные как UTF-8 поверх cp1251 (маркер `Ђ` в 225 местах); это предсуществующий дефект кодировки, к E3-S2 отношения не имеет (файл не менялся). Автоправка рискованна: нужен обратный проход cp1251→UTF-8 либо ручное восстановление текста. Найдено на ревью E3-S2.

- source_spec: `_bmad-output/implementation-artifacts/epic-3/stories/E3-S4-durable-tail-and-generation-quarantine.md`
  summary: Закрывать realtime-сокеты при logout на композиционном корне, чтобы состояние движка сбрасывалось вместе с wipe.
  evidence: `wipeSessionData` чистит `yjs_updates` вместе с остальными таблицами (AC7), но `session/controller.ts#signOut` вызывает только wipe: `closeAllRealtime()` в production-коде не вызывается ниоткуда, поэтому сокет закрывается лишь при первом кадре/PONG с чужим `epoch`, а не в момент logout. S4-тест-страж сам вызывает `closeAllRealtime` (wipe.ts realtime не импортирует по ограничению стори, правка контроллера Epic 2 вне узкой разрешённой правки). Проводка — в E3-S6 при композиции экрана/сессии.

- source_spec: `_bmad-output/implementation-artifacts/epic-3/stories/E3-S4-durable-tail-and-generation-quarantine.md`
  summary: Определить в компакции S5, как продолжается нумерация `seq` после удаления всех подтверждённых строк, чтобы `snapshot.applied_seq` не «покрывал» новые строки.
  evidence: `appendUpdate` по AC2 берёт `max(seq) + 1` по живым строкам. Если S5 удалит все acked-строки пары, следующий апдейт снова получит `seq = 1`, а `yjs_snapshot.applied_seq` останется прежним (например, 5); `openNoteDocument` вернёт `appliedSeq = max(5, 1) = 5`, и критерий «покрыто до applied_seq» сможет удалить новую строку до того, как она впитана снапшотом. Что решит вопрос: реализация S5 — сохраняет ли она последний `seq`/пол номера (или компакция вообще удаляет строки только вместе с записью снапшота, поднимающей `applied_seq` до текущего максимума).
