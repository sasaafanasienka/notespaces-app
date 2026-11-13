E4-S5 — промпты трёх слоёв ревью (не запускались субагентами)
===============================================================================
Дата: 2026-11-13. Спека: `_bmad-output/implementation-artifacts/spec-e4-s5-document-limit-visible.md`.
Диф: `/…/Temp/e4-s5-review.diff` (144 КБ, все изменения с baseline 506d3f7, включая
неотслеживаемые файлы).

Почему файл существует. Шаг 4 `bmad-build` требует три независимых слоя ревью в
отдельных субагентах. В этой сессии глубина делегирования исчерпана (как в S3 и S4
E4), поэтому слои не запускались, а их промпты выписаны здесь: сессия ревьюера
запускается на этой же машине, поэтому пути к диску и спеке — рабочие. Вместо
запуска сделан самопроверочный проход по тому же диффу; его находки и решения —
в `## Review Triage Log` спеки.

Порог находок (слой 1): N = min(floor(sqrt(kB) + 1), 10), kB = 144 ->
min(floor(12 + 1), 10) = 10.

--------------------------------------------------------------------------------
Слой 1 — Blind Hunter (контекст не нужен)
--------------------------------------------------------------------------------
Conduct a review of CONTENT.
Look for what's missing, not only what's wrong.
Compute your finding floor N from the diff file's size: N = min(floor(sqrt(kB) + 1), 10),
where kB is the file's size in kilobytes. State the arithmetic in one line, then find at
least N issues to fix or improve.
Output a Markdown list of findings only — no severity, priority, or ranking.
If the content is empty, stop and say so.
If you have zero findings, re-check and keep thinking; do not stop with an empty list.

CONTENT: the unified diff at `C:\Users\Sasa Afanasienka\AppData\Local\Temp\e4-s5-review.diff`.
Read that file — it is the content under review.

Do not invoke any skill, and do not spawn subagents of your own — you are the reviewer.
Return your findings as text in your final message.

--------------------------------------------------------------------------------
Слой 2 — Edge Case Hunter
--------------------------------------------------------------------------------
Read `C:\DIY\notespaces\notespaces-app\_bmad\render\bmad-build\notespaces-app-17851ffdf961\f1978f3e9a28d94bc763\review-prompts\edge-case-hunter.md`
completely and follow it as your review instructions.

claims_file (leave unread until your instructions call for it):
`C:\DIY\notespaces\notespaces-app\_bmad-output\implementation-artifacts\spec-e4-s5-document-limit-visible.md`

Review content: the unified diff at
`C:\Users\Sasa Afanasienka\AppData\Local\Temp\e4-s5-review.diff`. Read that file — it is
the content under review.

Do not invoke any skill, and do not spawn subagents of your own — you are the reviewer.
If the instruction file is unreadable, report that exact failure and stop. Return your
findings as text in your final message.

--------------------------------------------------------------------------------
Слой 3 — Verification Gap Reviewer
--------------------------------------------------------------------------------
Read `C:\DIY\notespaces\notespaces-app\_bmad\render\bmad-build\notespaces-app-17851ffdf961\f1978f3e9a28d94bc763\review-prompts\verification-gap.md`
completely and follow it as your review instructions.

Review content: the unified diff at
`C:\Users\Sasa Afanasienka\AppData\Local\Temp\e4-s5-review.diff`. Read that file — it is
the content under review.

Do not invoke any skill, and do not spawn subagents of your own — you are the reviewer.
If the instruction file is unreadable, report that exact failure and stop. Return your
findings as text in your final message.
