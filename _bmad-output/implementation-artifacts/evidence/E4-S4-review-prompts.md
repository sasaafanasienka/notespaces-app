# E4-S4 — промпты слоёв ревью (для отдельной сессии)

Шаг 4 `bmad-build` требует три независимых слоя ревью, каждый — в отдельном
субагенте. В этой сессии субагенты недоступны (глубина делегирования исчерпана:
это делегированный исполнитель на последнем уровне). Останавливаться на передаче
промптов человеку нельзя — стори шла в автономном режиме, — поэтому ниже лежат
готовые промпты, а самопроверочный проход по тем же трём линзам выполнен в
сессии и записан в `## Review Triage Log` спеки
`spec-e4-s4-schema-boundary-read-only.md`.

Отличие от буквы шага: шаг требует вклеить в промпт **содержимое** файлов
(диффа, спеки, инструкций ревьюера), потому что «та сессия не делит файловую
систему с этой». Здесь это не так: сессия ревьюера запускается на этой же машине
и в этом же репозитории, поэтому файлы указаны путями — вклеивать 75 КиБ диффа и
дублировать его в репозитории смысла нет. Если ревьюер запускается на другой
машине, файлы нужно передать вместе с промптом.

Общие данные для всех трёх слоёв:

- diff_file: `C:\Users\SASAAF~1\AppData\Local\Temp\e4s4-schema-boundary.diff`
  (пересоздаётся командой
  `git diff -- . > <temp>` после `git add -N` новых файлов; база —
  `64797ce8375367c6da48d7f7de0339eb1bda7224`)
- claims_file: `_bmad-output/implementation-artifacts/spec-e4-s4-schema-boundary-read-only.md`

## 1. Blind Hunter

```text
Conduct a review of CONTENT.
Look for what's missing, not only what's wrong.
Compute your finding floor N from the diff file's size: N = min(floor(sqrt(kB) + 1), 10),
where kB is the file's size in kilobytes. State the arithmetic in one line, then find at
least N issues to fix or improve.
Output a Markdown list of findings only — no severity, priority, or ranking.
If the content is empty, stop and say so.

CONTENT: the unified diff at
C:\Users\SASAAF~1\AppData\Local\Temp\e4s4-schema-boundary.diff. Read that file — it is the
content under review.

Do not invoke any skill, and do not spawn subagents of your own — you are the reviewer.
Return your findings as text in your final message.
```

## 2. Edge Case Hunter

```text
Read C:\DIY\notespaces\notespaces-app\_bmad\render\bmad-build\notespaces-app-17851ffdf961\f1978f3e9a28d94bc763\review-prompts\edge-case-hunter.md
completely and follow it as your review instructions.

claims_file (leave unread until your instructions call for it):
C:\DIY\notespaces\notespaces-app\_bmad-output\implementation-artifacts\spec-e4-s4-schema-boundary-read-only.md

Review content: the unified diff at
C:\Users\SASAAF~1\AppData\Local\Temp\e4s4-schema-boundary.diff. Read that file — it is the
content under review.

Do not invoke any skill, and do not spawn subagents of your own — you are the reviewer.
If the instruction file is unreadable, report that exact failure and stop.
Return your findings as text in your final message.
```

## 3. Verification Gap Reviewer

```text
Read C:\DIY\notespaces\notespaces-app\_bmad\render\bmad-build\notespaces-app-17851ffdf961\f1978f3e9a28d94bc763\review-prompts\verification-gap.md
completely and follow it as your review instructions.

Review content: the unified diff at
C:\Users\SASAAF~1\AppData\Local\Temp\e4s4-schema-boundary.diff. Read that file — it is the
content under review.

Do not invoke any skill, and do not spawn subagents of your own — you are the reviewer.
If the instruction file is unreadable, report that exact failure and stop.
Return your findings as text in your final message.
```

## Что уже проверено самопроверкой (не заменяет ревью, но экономит время)

- порядок «отказ по схеме → `Y.applyUpdate` → `commitLocalUpdate`»: отказ стоит
  первым, поэтому 0 строк и 0 кадров доказуемы журналом, а не комментарием;
- `readDocumentShape` не ослаблен и не продублирован: предикат сравнивает версию
  с `DOCUMENT_SCHEMA_VERSION`, скан по `src` даёт 0 сравнений с числом;
- `pages`/`widgets` не импортируют `shared/lib` (Steiger зелёный), а тип причины
  переиздан через `entities/note`;
- новые коды отказов не логируются и не попадают в SQLite (AD-39, AD-41).
