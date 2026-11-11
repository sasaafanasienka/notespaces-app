# Pinned contract release — NoteSpaces client

Клиент пинит **иммутабельный релиз** контракта, а не ветку и не `HEAD` backend-репозитория
(AD-15, AD-45). Ничего в этом каталоге не редактируется руками: правка контракта — это новый
релиз в `notespaces-backend`, а здесь — новая копия и новая запись пина.

## Пин

| Что | Значение |
| --- | --- |
| Релиз контракта | **1.1.0** (`info.version` в `openapi.yaml`, аддитивная операция `getNoteContent`) |
| Backend-репозиторий | `C:\DIY\notespaces\notespaces-backend` |
| Commit релиза | `31585e603c6e614c3896a558318e50fa1f87c8be` (`git rev-list -1 HEAD -- contracts/releases/1.1.0`) |
| Дата пина | 2026-11-11 |
| `checksums.sha256` | `contracts/releases/1.1.0/checksums.sha256` (взят из релиза без изменений) |
| `fixtures.yaml` | `contracts/fixtures.yaml`, sha256 `521dfc3d116940edec5d9823f833039f2e4f20b35f22000ec959cdfb1ca3ff0a` (байты коммита того же `31585e6`, LF; в релиз намеренно не входит — AD-44 требует фикстуры в CI, а не в публикации) |
| Realtime sync-core | `notespaces-yjs-v1` 1.0.0, `yjs` 13.6.33, `y-protocols` 1.0.7 (`sync-core.json`) |

## Что лежит здесь

```text
contracts/
  generated/
    openapi.d.ts                 # копия contracts/generated/openapi.d.ts backend-а, байт-в-байт
  fixtures.yaml                  # фикстуры контракта (AD-44), байты коммита 31585e6 с LF
  releases/1.1.0/
    openapi.yaml                 # materialized релиз (с default: UniversalError на каждой операции)
    asyncapi.yaml                # realtime-протокол релиза (нужен следующему эпику, пин — единый)
    openapi.d.ts                 # сгенерированные типы релиза (эталон для generated/)
    sync-core.json               # пин sync-core
    checksums.sha256             # SHA-256 четырёх артефактов выше
    README.md                    # процедура релиза и обязательства клиента (из backend)
```

`contracts/generated/openapi.d.ts` — то, из чего импортирует типы `shared/api`. Он обязан быть
байт-идентичен `contracts/releases/1.1.0/openapi.d.ts`; это проверяет тест
`src/shared/config/__tests__/contractPin.test.ts` вместе с `checksums.sha256`.

## Проверка пина

```powershell
cd contracts\releases\1.1.0
Get-Content checksums.sha256 | ForEach-Object {
  $hash, $file = $_ -split '  ', 2
  $actual = (Get-FileHash -Algorithm SHA256 $file).Hash.ToLower()
  if ($actual -ne $hash) { throw "$file checksum mismatch" }
}
```

Тест в `npm run ci` делает то же самое и дополнительно сверяет `contracts/generated/openapi.d.ts`
с релизным `openapi.d.ts`, а `contracts/fixtures.yaml` — с зафиксированным выше sha256.

Почему у `fixtures.yaml` свой хеш, а не строка из `checksums.sha256`: релиз 1.1.0 намеренно не
публикует фикстуры, а fingerprint в шапке сгенерированного `openapi.d.ts`
(`fixtures.yaml=9e83eaa6…`) посчитан генератором backend-а над своим каноничным представлением и
на Windows-чекауте не воспроизводится ни из рабочих байтов, ни из `git cat-file blob` (там
`521dfc3d…`). Поэтому клиент пинит **собственную копию байтов коммита** — она воспроизводима на
любой платформе, а тест падает при любой ручной правке.

## Обновление

1. В `notespaces-backend` выходит новый релиз (`contracts/releases/<version>/`).
2. Скопировать в `contracts/releases/<version>/` все файлы релиза, а `openapi.d.ts` — ещё и в
   `contracts/generated/openapi.d.ts`.
3. Обновить таблицу пина и `CONTRACT_VERSION` в `src/shared/config/env.ts`.
4. Прогнать `npm run ci`: тест пина упадёт, если копия не совпадает с `checksums.sha256`.

Типы руками не переписываются и не «дорабатываются»: локальные надстройки живут в `shared/api`
как отдельные типы поверх `components['schemas'][...]`.

## Обязательства клиента 1.1.0

Из `contracts/releases/1.1.0/README.md` (сокращённо, важное для этого эпика):

- `Authorization: Bearer`; access token никогда не попадает в query string.
- `ETag` — непрозрачная строка; возвращается в `If-None-Match`; `W/"…"` допустим.
- `ETag` не переиспользуется между generation.
- `304` не доказывает доступ; отзыв приходит как `404`/`409` на следующем запросе.
- `404` и `409` обрабатываются одинаково: локальная копия контента отбрасывается.
- Ретраи — только сеть, `429`, `503`, с backoff и jitter; другие `4xx` не ретраятся.
- Non-canonical base64 и `update`, не применяющийся к пустому `Y.Doc`, отвергаются.
- Неизвестные поля сохраняются; неизвестный Problem `code` — `Unsupported`, не маппинг.
- `update` ≤ 699052 символов base64 (512 KiB документа).
