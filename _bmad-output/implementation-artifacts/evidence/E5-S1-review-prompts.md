E5-S1 — промпты трёх слоёв ревью (не запускались субагентами)
===============================================================================
Дата: 2026-11-13. Спека: `_bmad-output/implementation-artifacts/spec-e5-s1-structural-compaction-delete-set-row.md`.
Диф: `%TEMP%\e5-s1-review.diff` (309 КБ, все изменения с baseline `ca1dd61`, включая неотслеживаемые файлы).

Почему файл существует. Шаг 4 `bmad-build` требует три независимых слоя ревью в отдельных субагентах. В этой
сессии глубина делегирования исчерпана (как в S3–S5 эпика E4), поэтому слои не запускались, а их промпты
выписаны здесь: сессия ревьюера запускается на этой же машине, поэтому пути к диску и спеке — рабочие.
Вместо запуска сделан самопроверочный проход по тому же диффу; его находки и решения — в
`## Review Triage Log` спеки.

Порог находок (слой 1): N = min(floor(sqrt(kB) + 1), 10), kB = 309 ->
min(floor(17,57 + 1), 10) = 10.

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

CONTENT: the unified diff at `<TEMP>\e5-s1-review.diff`.
Read that file — it is the content under review.

Do not invoke any skill, and do not spawn subagents of your own — you are the reviewer.
Return your findings as text in your final message.

--------------------------------------------------------------------------------
Слой 2 — Edge Case Hunter
--------------------------------------------------------------------------------
Read `C:\DIY\notespaces\notespaces-app\.agents\skills\bmad-build\review-prompts\edge-case-hunter.md`
completely and follow it as your review instructions.

claims_file (leave unread until your instructions call for it):
`C:\DIY\notespaces\notespaces-app\_bmad-output\implementation-artifacts\spec-e5-s1-structural-compaction-delete-set-row.md`

Review content: the unified diff at `<TEMP>\e5-s1-review.diff`. Read that file — it is the
content under review.

Do not invoke any skill, and do not spawn subagents of your own — you are the reviewer.
If the instruction file is unreadable, report that exact failure and stop.
Return your findings as text in your final message.

--------------------------------------------------------------------------------
Слой 3 — Verification Gap Reviewer
--------------------------------------------------------------------------------
Read `C:\DIY\notespaces\notespaces-app\.agents\skills\bmad-build\review-prompts\verification-gap.md`
completely and follow it as your review instructions.

Review content: the unified diff at `<TEMP>\e5-s1-review.diff`. Read that file — it is the
content under review.

Do not invoke any skill, and do not spawn subagents of your own — you are the reviewer.
If the instruction file is unreadable, report that exact failure and stop.
Return your findings as text in your final message.

--------------------------------------------------------------------------------
Что смотреть в этом диффе в первую очередь (подсказки для человека-ревьюера)
--------------------------------------------------------------------------------
1. `compaction/durableStateVector.ts` — `readUpdateCoverage`: два ответа из **одного**
   `Y.diffUpdate`. Проверить, что `deleteSetCovered` не может стать `true` для апдейта с удалением.
2. `compaction/coverage.ts` — `computeCoverage`: DS-строка не в `maxSeq`, не в `covered`.
   Именно здесь ошибка вернула бы самоблокировку `DV_DOES_NOT_COVER`.
3. `compaction/compaction.ts` — порядок шагов: `ack` → `snapshot:state` → `snapshot:applied` →
   `delete-set` → `delete` (поглощённые) → `delete` (подтверждённые) → `budget`, всё в одной
   транзакции; и `compacted = structural`, поэтому свод DS-строк без структурной работы честно
   отвечает `false` / `ALREADY_COMPACTED`.
4. `tail/tailRepository.ts` — `writeDeleteSetRowInTransaction`: носитель по наибольшему `seq`,
   `Y.mergeUpdates`, UPDATE под `acked = 0 AND quarantined = 0`, INSERT через `nextSequence`.
5. `document/open.ts` — `appliedSeq` не поднимается DS-строкой, но строка применяется.
6. Тесты: `deleteSetGuard.test.ts` (переписанный страж), `deleteSetRow.test.ts` (новый),
   `tailWithDeletions.test.ts` (переписанные ожидания с причиной).
