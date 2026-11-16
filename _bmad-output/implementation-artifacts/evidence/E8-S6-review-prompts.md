# E8-S6 — промпты ревью (саморевью вместо субагентов)

Шаг 04 скилла `bmad-build` запускает три линзы ревью субагентами. В этом запуске глубина
делегирования исчерпана (осталось 0), поэтому, по указанию задачи, HALT не делался: три линзы
исполнены самостоятельно, их находки, вердикты и маршруты записаны в «## Review Triage Log»
спеки `spec-e8-s6-active-workspace-and-notes-filter.md`.

Диф для ревью: `git diff` от `eac6d1963832c176c14cdbf0f2264e6f7eb32458` (untracked-файлы включены).
Файл утверждений (claims) — сама спека.

## Линза 1 — Blind Hunter (`blind-hunter`)

```text
Conduct a review of CONTENT.
Look for what's missing, not only what's wrong.
Compute your finding floor N from the diff file's size: N = min(floor(sqrt(kB) + 1), 10), where kB is the file's size in kilobytes. State the arithmetic in one line, then find at least N issues to fix or improve.
Output a Markdown list of findings only — no severity, priority, or ranking.
If the content is empty, stop and say so.
If you have zero findings, re-check and keep thinking; do not stop with an empty list.

CONTENT: the unified diff at <diff_file>. Read that file — it is the content under review.
```

Исполнено самостоятельно: прочитан диф целиком, найдено 6 находок (строки 1, 2, 3, 7, 9, 10
таблицы ниже).

## Линза 2 — Edge Case Hunter (`edge-case-hunter`)

```text
Read the review instruction file `edge-case-hunter.md` completely and follow it as your review instructions.
claims_file (leave unread until your instructions call for it): <spec_file>
Review content: the unified diff at <diff_file>. Read that file — it is the content under review.
```

Файл инструкции в этом запуске недоступен как отдельный ресурс; линза исполнена по её смыслу:
проверены все ветки входа/выхода изменённых функций (пустой список, один/два `PERSONAL`,
`DELETING`/`TOMBSTONED`, `DEGRADED`, исчезнувшая область, устаревший вход, отсутствие выбора) —
находки 3, 4, 8, 11.

## Линза 3 — Verification Gap Reviewer (`verification-gap`)

```text
Read the review instruction file `verification-gap.md` completely and follow it as your review instructions.
Review content: the unified diff at <diff_file>. Read that file — it is the content under review.
```

Исполнено самостоятельно: сопоставлены AC стори с тестами, проверено, какие тесты реально
запускаются (`npx vitest run` — 215 файлов / 2889 тестов), найдены непроверенные проводки —
находки 5, 6, 12.
