E8-S1 — промпты трёх слоёв ревью (не запускались субагентами)
===============================================================================
Дата: 2026-11-16. Спека: `_bmad-output/implementation-artifacts/epic-8-workspaces/stories/E8-S1-workspace-list-create-and-roles.md`.
Диф: `%TEMP%\e8s1-review-706d0e30.diff` (183,5 КБ; все изменения с baseline `358185ffc78827df947f022d6dfa4e6502eb10f5`, включая неотслеживаемые файлы).
Ветка: рабочее дерево на входе было чистым.

Почему файл существует. Шаг 4 `bmad-build` требует три независимых слоя ревью в отдельных
субагентах. В этой сессии глубина делегирования исчерпана (лемит 1, осталось 0), поэтому слои не
запускались, а их промпты выписаны здесь: сессия ревьюера запускается на этой же машине, поэтому
пути к диску и спеке — рабочие. Вместо запуска сделан саморевью-проход по тому же диффу; находки,
вердикты и маршруты — в `## Review Triage Log` спеки.

Порог находок (слой 1): N = min(floor(sqrt(kB) + 1), 10), kB = 183,5 ->
min(floor(13,55 + 1), 10) = min(14, 10) = 10.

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

CONTENT: the unified diff at `<TEMP>\e8s1-review-706d0e30.diff`.
Read that file — it is the content under review.

Do not invoke any skill, and do not spawn subagents of your own — you are the reviewer.
Return your findings as text in your final message; do not route them through any
findings-reporting tool the host may offer.

--------------------------------------------------------------------------------
Слой 2 — Edge Case Hunter
--------------------------------------------------------------------------------
Read `C:\DIY\notespaces\notespaces-app\_bmad\render\bmad-build\notespaces-app-17851ffdf961\f1978f3e9a28d94bc763\review-prompts\edge-case-hunter.md`
completely and follow it as your review instructions.

claims_file (leave unread until your instructions call for it):
`C:\DIY\notespaces\notespaces-app\_bmad-output\implementation-artifacts\epic-8-workspaces\stories\E8-S1-workspace-list-create-and-roles.md`

Review content: the unified diff at `<TEMP>\e8s1-review-706d0e30.diff`.
Read that file — it is the content under review.

Do not invoke any skill, and do not spawn subagents of your own — you are the reviewer.
If the instruction file is unreadable, report that exact failure and stop. Return your
findings as text in your final message; do not route them through any findings-reporting
tool the host may offer.

--------------------------------------------------------------------------------
Слой 3 — Verification Gap Reviewer
--------------------------------------------------------------------------------
Read `C:\DIY\notespaces\notespaces-app\_bmad\render\bmad-build\notespaces-app-17851ffdf961\f1978f3e9a28d94bc763\review-prompts\verification-gap.md`
completely and follow it as your review instructions.

Review content: the unified diff at `<TEMP>\e8s1-review-706d0e30.diff`.
Read that file — it is the content under review.

Do not invoke any skill, and do not spawn subagents of your own — you are the reviewer.
If the instruction file is unreadable, report that exact failure and stop. Return your
findings as text in your final message; do not route them through any findings-reporting
tool the host may offer.
