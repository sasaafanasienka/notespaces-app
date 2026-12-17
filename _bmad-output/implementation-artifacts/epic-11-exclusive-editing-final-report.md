# Epic 11 «Эксклюзивное редактирование заметок» — финальный отчёт (локальная часть)

Дата: 2026-12-16 (обновлено 2026-12-17: backend-релиз закоммичен). Базовая линия: `a3b048dea9af95184ce055ef7d322433d5527c96`.
Backend-релиз 2.0.0 закоммичен в `notespaces-backend` (`bd56abd16390f76f50825bae60741b01c42c0b44`); push не выполнялся. Клиентские изменения E11-S1…E11-S8 и обновлённый пин лежат в рабочем дереве; коммиты клиента не создавались.

> **Статус эпика: НЕ закрыт.** Локальная клиентская реализация S1–S8 завершена и зелёная,
> но обязательная приёмка S8 на staging с backend/контрактом `2.0.0` и release-сборкой Android
> на двух устройствах **не выполнялась**. Она остаётся внешним блокирующим пунктом;
> `done` для S8 и эпика не ставится. Backend-релиз 2.0.0 закоммичен локально; push и деплой не выполнялись.

## 1. Стори E11

| Стори | Статус | Чем проверено |
| --- | --- | --- |
| E11-S1 — контракт 2.0.0, `/v2`, `notespaces-yjs-v2`, модель сессии | review | `E11-S1-gates.txt`; тесты пина/протокола/модели; `npx vitest run`; локальный commit релиза `bd56abd…` создан, push pending |
| E11-S2 — view-first, режимы Edit/Done, минимальный lease | review | `E11-S2-gates.txt`; `noteSession`/`noteViewState`/`notePageComposition`; `npm run ci` |
| E11-S3 — lease: наблюдение, heartbeat, гонка, потеря | review | `E11-S3-gates.txt`; `editLeaseController`/`engine`/`noteSession`; `npm run ci` |
| E11-S4 — `savedRevision`, save batch, автосохранение, Done | review | `E11-S4-gates.txt`; `saveBatch`/`acceptSave`/`saveState`; `npm run ci` |
| E11-S5 — чек-лист/расписание под правом, occurrence вне lease | review | `E11-S5-gates.txt`; `push` (editContexts)/`schedule*`/`occurrence*`; `npm run ci` |
| E11-S6 — новая заметка, барьер первой версии, `NOTE_BUSY` | review | `E11-S6-gates.txt`; `firstSavedVersion`/`notesLifecycle`/`noteSession`; `npm run ci` |
| E11-S7 — офлайн-черновик, копия, миграция 1.1.0 | review | `evidence/E11-S7-gates.txt`; `draftRepository`/`draftCopy`/`legacyMigration`/`noteSession`; `npm run ci` |
| E11-S8 — снятие peer-политики, collaborative-тесты, harness, отчёт | review (локально) | `evidence/E11-S8-gates.txt`; `epic11/endToEnd.test.ts` (8), `epic11Boundaries.test.ts` (5), `collaborationPolicy.test.ts`; `npm run ci`; **staging/Android — не выполнено** |

Порядок S1→S8 сохранён; новых экранов, маршрутов, пунктов таббара, зависимостей и
backend-изменений нет. `sprint-status.yaml` не создавался.

## 2. Что доказано и чем

1. **View-first и граница сохранённой версии.** Открытая заметка — просмотр; редактор и
   редакторские контролы монтируются только по явному входу с подтверждённым правом.
   Просмотр открывается только сохранённой версией (`openNoteDocument includeUnpublished:false`),
   локальный хвост/черновик применяется при входе в редакцию. Доказано тестами
   `noteSession`, `noteSession` S7-сценариями, `useChecklistEditor`, `noteViewState`,
   `notePageComposition` и harness `src/test/epic11`.
2. **Эксклюзивный lease/fence.** Acquire только явным действием и только онлайн; busy —
   disabled с причиной/гонка ровно с одним победителем; heartbeat сохраняет fence;
   старый fence после истечения/передачи отклоняется; `Done`/закрытие освобождают право;
   наблюдение включает действие без перезахода. Доказано `editLeaseController`,
   `noteSession`, `engine` и двухклиентским harness (races, heartbeat, stale fence).
3. **Save batch и автосохранение.** Правка durable в `yjs_updates`; в сеть уходит один
   `SAVE`-пакет префикса хвоста с `editSessionId/fence/baseSavedRevision/requestId`;
   `SAVE_RESULT SAVED` двигает `savedRevision` и помечает префикс опубликованным;
   наблюдатели получают только сохранённое (`SAVED_UPDATE`), без перезахода.
   Доказано `saveBatch`/`acceptSave`/`saveState`, `noteSession`, harness (A правит —
   B видит только `Saved`).
4. **Офлайн-черновик и конфликт без слияния (S7).** В явном `draft` нет acquire/outbox/
   публикации; правки durable с `draft = 1`; после рестарта — view-first, черновик доступен
   через «Редактировать». При связи применяется только после grant и совпавшей базы; при
   занятости/расхождении/потере права/неопределённом сохранении оригинал не меняется, а
   локальная версия становится обычной новой заметкой-копией через `CREATE_NOTE` в том же
   workspace; уведомление и «Open copy»; две версии не сливаются. Доказано
   `draftRepository.test.ts`, `draftCopy.test.ts`, S7-тестами `noteSession` и harness
   (offline apply, base mismatch → copy).
5. **Миграция локальных данных 1.1.0 (S7).** Одноразовая forward-миграция v10: unacked
   `yjs_updates` → явный черновик с базой `-1`; старые note-scoped outbox-команды
   (6 типов) → терминальное локальное `LEGACY_UNSENT` с сохранением payload/строк;
   acked/quarantined/снапшоты/схема v1 не переписываются; сетевых вызовов нет;
   повторный запуск идемпотентен; падение транзакции откатывает v10. Доказано
   `legacyMigration.test.ts` (seed v8/1.1.0).
6. **Снятие peer/awareness-политики (S8).** `resolveReorderPolicy`/`REORDER_BLOCKED_PEER`,
   `peerCount`/`checklistPeers`, продуктивные `getAwareness`/`subscribeAwareness` и
   публикация присутствия удалены; перестановка/все действия зависят от режима,
   подтверждённого права/fence и доменных причин (схема/предел/коллизия/read-only), а не
   от числа клиентов. Awareness остался только в протокольном кодеке и разборе кадра
   движком (без права/UI/SQLite/логов). Структурная проверка входящего документа и
   read-only при коллизии сохранены; коллизия снимается чистым апдейтом/закрытием.
   Доказано `collaborationPolicy.test.ts`, `epic10Boundaries.test.ts`,
   `epic11Boundaries.test.ts`, `checklistEditorState/useChecklistEditor/edit` тестами,
   `engine`/`epoch` тестами.
7. **Двухклиентский/двухдевайсный локальный сценарий (S8).** `src/test/epic11/support.ts`:
   два независимых клиента (своя SQLite, свой `Y.Doc`, свой `noteSession`, общий fake
   v2-сервер с lease/fence/savedRevision/outcome). `endToEnd.test.ts` (8 тестов):
   view-first/lease/busy/saved-only/Done/busy delete; гонка acquire + heartbeat + stale
   fence; офлайн-применение; конфликт → копия/уведомление/серверная версия; новая заметка
   `CREATING`/first-saved-version; отзыв доступа; edit context; ссылка на S7 seed.
8. **Измерения/отчёт.** Новый раздел `[E11]` в `measurements.md` (старые разделы не
   изменялись); `evidence/E11-S7-gates.txt`, `evidence/E11-S8-gates.txt`; `npm run ci` —
   exit 0; **276 файлов / 3800 тестов**.

## 3. Переписанные/удалённые старые ожидания (с причиной)

- **Удалён** `src/shared/lib/content/checklist/__tests__/policy.test.ts` — проверял
  удалённую peer-политику `resolveReorderPolicy`/`REORDER_BLOCKED_PEER` (E11-S8).
- **Удалён** `src/shared/lib/realtime/__tests__/awareness.test.ts` — продуктивный
  awareness-модуль удалён; кадр/кодек остаётся в протокольных тестах.
- **Переписан** `src/test/__tests__/collaborationPolicy.test.ts`: E10-проверки
  «политика объявлена один раз / peerCount как вход» заменены на доказательство
  отсутствия peer/awareness-токенов, сохранение единственной двери `moveItem` и
  структурной проверки/коллизии. Явная причина — замена модели E11-S8.
- **Обновлён** `epic10Boundaries.test.ts`: список файлов с `awareness` сокращён до
  протокольного кодекса/движка; проверки «getAwareness выше entities» и «checklistPeers
  живёт в entities» заменены на отсутствие токенов; тест поведения awareness-кадров
  больше не ожидает публикации присутствия; схема/таблица/миграции — v10/`note_drafts`/0010.
- **Удалены/переписаны** peer/awareness-блоки `noteSession.test.ts`: «видимые клиенты»,
  «порт перестановки отдаёт снимок клиентов», снятие коллизии пустым awareness; остались
  структурная коллизия, снятие чистым апдейтом/закрытием. Falso-зелёные доказательства
  старой модели не сохранены.
- **Переписаны** `checklistEditorState`, `useChecklistEditor`, `checklistActionState`,
  `content/checklist/edit` тесты: удалены `peerCount`/`reorder`/`REORDER_BLOCKED_PEER`;
  доступность перестановки проверяется по позиции/read-only; невалидный документ даёт
  типизированный код читателя, а не peer-отказ.
- **Обновлены** `engine`/`epoch`/`local-edit` тесты: публикация AWARENESS и
  y-protocols-таймер присутствия удалены; добавлена проверка «клиент не шлёт AWARENESS,
  входящий кадр игнорируется продуктом».
- **Обновлены** проверки схемы/таблиц/миграций: v9→v10, `note_drafts`, `0010_offline_drafts`;
  legacy-тест ожидает `LEGACY_UNSENT`/`draft=1`; DS-стражи фиксируют, что `draft`/0010 не
  вводят delete-set флаг/доказательство.
- **Обновлён** `notePageComposition`: два явных `router.push` (расписание — без изменений,
  «Open copy» — новый обычный переход `NOTE_ROUTE` на копию).

## 4. Что эпик НЕ доказывает / границы

- **Серверная реализация и контракт** — отдельный backend-поток. Релиз `2.0.0` закоммичен локально в `notespaces-backend` (`bd56abd…`, 2026-12-17); push в remote и deploy не выполнялись, production не развёрнут. Клиентский пин обновлён на этот commit hash и остаётся в рабочем дереве.
- **Staging/Android-приёмка S8 не выполнена**: нет развёрнутого staging backend 2.0.0,
  release-сборки Android и пары устройств/аккаунтов. Ручные сценарии §5.3 и evidence
  staging отсутствуют; это блокер закрытия S8, а не «принято глазами».
- **Локальный harness — не реальная сеть/WebView**: транспорт заменён вызовами портов;
  числа RTT/латентности на устройстве не измерялись. Шаг 9 AC4 (occurrence
  `PATCH_OCCURRENCE` вне lease) в harness отдельно не перепрогоняется — он опирается на
  существующие S5/occurrence-тесты; шаг 11 AC4 — на S7 seed-тест.
- **Нет UI/поверхности присутствия** — доказано статически (рендерера в стеке нет).
- **Нет merge/истории версий/серверного черновика** — по продуктовым решениям E11.
- Мобильная ручная приёмка S7 (офлайн/рестарт/конфликт/копия/миграция) также не
  выполнялась; S7-статус `review`.

## 5. Открытые вопросы

**Вопросов нет.** Продуктовые решения приняты Sprint Change Proposal/PRD E11; внешние
пункты (push/публикация backend-релиза, staging/Android-приёмка) — ограничения готовности,
а не открытые вопросы.

## 6. Evidence

- `_bmad-output/implementation-artifacts/evidence/E11-S1-gates.txt` … `E11-S7-gates.txt`
- `_bmad-output/implementation-artifacts/evidence/E11-S8-gates.txt`
- `_bmad-output/implementation-artifacts/measurements.md` — раздел `[E11]`
- Код/тесты: `src/test/epic11/{support,endToEnd.test}.ts`,
  `src/test/__tests__/{collaborationPolicy,epic10Boundaries,epic11Boundaries,notePageComposition}.test.ts`,
  `src/shared/lib/content/draft/**`, `src/shared/lib/sync/draftCopy.ts`,
  `src/shared/lib/storage/migrations/0010_offline_drafts.ts`.
