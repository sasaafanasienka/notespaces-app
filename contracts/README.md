# Pinned contract release — NoteSpaces client

Клиент пинит **иммутабельный релиз** контракта, а не ветку и не `HEAD` backend-репозитория
(AD-15, AD-45). Ничего в этом каталоге не редактируется руками: правка контракта — это новый
релиз в `notespaces-backend`, а здесь — новая копия и новая запись пина.

## Пин

| Что | Значение |
| --- | --- |
| Релиз контракта | **2.0.0** (`info.version` в `openapi.yaml` и `asyncapi.yaml`) |
| Backend-репозиторий | `C:\DIY\notespaces\notespaces-backend` |
| Commit релиза | `bd56abd16390f76f50825bae60741b01c42c0b44` — локальный commit релиза `2.0.0` в `notespaces-backend`; push в remote ещё не выполнялся. Артефакты `contracts/releases/2.0.0/` и `contracts/fixtures.yaml` проверены по checksums. |
| Дата пина | 2026-12-17 |
| `checksums.sha256` | `contracts/releases/2.0.0/checksums.sha256` (взят из релиза без изменений) |
| `fixtures.yaml` | `contracts/fixtures.yaml`, sha256 `cefea074a2ae99026a24b710068038f1441c5e567259ecf7dca5daf95c685977` (содержимое рабочего дерева backend 2.0.0, нормализовано к LF; в релиз намеренно не входит — AD-44 требует фикстуры в CI, а не в публикации) |
| Realtime sync-core | `notespaces-yjs-v2` 2.0.0, `yjs` 13.6.33, `y-protocols` 1.0.7 (`sync-core.json`) |
| Cutover | breaking major: note-scoped `/v2`, `notespaces-yjs-v2`; retired 1.1.0 note-scoped `/v1` и `notespaces-yjs-v1` → `426 UPGRADE_REQUIRED`; `/v1` вне заметок остаётся |

## Что лежит здесь

```text
contracts/
  generated/
    openapi.d.ts                 # копия contracts/generated/openapi.d.ts backend-а, байт-в-байт
  fixtures.yaml                  # фикстуры контракта (AD-44), байты рабочего дерева backend с LF
  releases/2.0.0/
    openapi.yaml                 # materialized релиз (с default: UniversalError на каждой операции)
    asyncapi.yaml                # realtime-протокол notespaces-yjs-v2
    openapi.d.ts                 # сгенерированные типы релиза (эталон для generated/)
    sync-core.json               # пин sync-core
    checksums.sha256             # SHA-256 четырёх артефактов выше
    README.md                    # процедура релиза и обязательства клиента (из backend)
  releases/1.1.0/                # иммутабельная история; не импортируется и не переинтерпретируется
```

`contracts/generated/openapi.d.ts` — то, из чего импортирует типы `shared/api`. Он обязан быть
байт-идентичен `contracts/releases/2.0.0/openapi.d.ts`; это проверяет тест
`src/shared/config/__tests__/contractPin.test.ts` вместе с `checksums.sha256`.

## Проверка пина

```powershell
cd contracts\releases\2.0.0
Get-Content checksums.sha256 | ForEach-Object {
  $hash, $file = $_ -split '  ', 2
  $actual = (Get-FileHash -Algorithm SHA256 $file).Hash.ToLower()
  if ($actual -ne $hash) { throw "$file checksum mismatch" }
}
```

Тест в `npm run ci` делает то же самое и дополнительно сверяет `contracts/generated/openapi.d.ts`
с релизным `openapi.d.ts`, а `contracts/fixtures.yaml` — с зафиксированным выше sha256 и
проверяет секции `exclusiveEditing`/`realtimeV2Frames` фикстур 2.0.0.

Почему у `fixtures.yaml` свой хеш, а не строка из `checksums.sha256`: релиз `2.0.0` намеренно не
публикует фикстуры. Клиент пинит собственную копию байтов рабочего дерева backend — она
воспроизводима на любой платформе, а тест падает при любой ручной правке.

## Обновление

1. В `notespaces-backend` выходит новый релиз (`contracts/releases/<version>/`).
2. Скопировать в `contracts/releases/<version>/` все файлы релиза, а `openapi.d.ts` — ещё и в
   `contracts/generated/openapi.d.ts`; `contracts/fixtures.yaml` — из того же рабочего дерева.
3. Обновить таблицу пина и `CONTRACT_VERSION` в `src/shared/config/env.ts`.
4. Прогнать `npm run ci`: тест пина упадёт, если копия не совпадает с `checksums.sha256`.

Типы руками не переписываются и не «дорабатываются»: локальные надстройки живут в `shared/api`
как отдельные типы поверх `components['schemas'][...]`.

## Обязательства клиента 2.0.0

Из `contracts/releases/2.0.0/README.md` (сокращённо, важное для клиента):

- Note-scoped REST — только `/v2`; `/v1` остаётся для `auth`, `workspaces`, `members`,
  `invitations`, `/me`. Retired `/v1/notes…`, `/v1/sync…`, `/v1/occurrences…` и
  `notespaces-yjs-v1` не используются.
- Realtime-субпротокол `notespaces-yjs-v2`; тикет и комната дают только просмотр/обмен, не запись.
- `Authorization: Bearer`; access token никогда не попадает в query string; тикет не логируется.
- `ETag` — непрозрачная строка; `W/"…"` допустим; не переиспользуется между generation.
- `404`/`409` обрабатываются одинаково: локальная копия контента отбрасывается.
- Ретраи — только сеть, `429`, `503` с backoff и jitter, с той же идентичностью и payload.
- Note-scoped `/v1` и `notespaces-yjs-v1` дают `426 UPGRADE_REQUIRED` (не lease-ошибка).
- Просмотр по умолчанию; ввод только после успешного acquire права; heartbeat 10 с по
  авторитетному `expiresAt`; `LEASE_BUSY` не ретраится.
- Сохранение — пакетом `SAVE` с `fence`/`baseSavedRevision`; при `SAVED_REVISION_CONFLICT`
  никакого слияния: локальная версия сохраняется новой обычной заметкой-копией.
- `NOTE_BUSY` при удалении занятой заметки: строка остаётся, отказ показывается.
- `PATCH_OCCURRENCE` — вне права заметки; чек-лист/отметки/порядок — под правом.
- Неизвестные поля сохраняются; неизвестный `Problem.code` — `Unsupported`; не ветвиться по `detail`.
- Никогда не логировать контент, payload, base64, токены и realtime-тикеты; допустимы ID, коды,
  счётчики, размеры, время.
- Локальные данные `1.1.0` сохраняются как черновики/копии; сервер их как v2-запись не принимает.
- Retry только с той же idempotency-идентичностью (`requestId`/key/commandId) и payload.

## Иммутабельность истории 1.1.0

`contracts/releases/1.1.0/` остаётся неизменной историей: файлы и golden-векторы не
редактируются, не импортируются из `src/` и не переинтерпретируются под v2. Новые golden-векторы
2.0.0 — в `contracts/fixtures.yaml` (`exclusiveEditing.realtimeV2Frames`).
