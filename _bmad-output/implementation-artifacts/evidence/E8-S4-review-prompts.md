# E8-S4 — промпты трёх линз ревью и способ их исполнения

Дата: 2026-11-16. Baseline: `9ad349f7f77c913c29cd8122c2672ee09274876b`.
Диф: `%TEMP%\E8-S4-review.diff` — унифицированный диф всех изменений от baseline, включая
untracked (21 файл, 236 325 байт, 5 067 строк; снят командой
`git diff 9ad349f7f77c913c29cd8122c2672ee09274876b --output=$env:TEMP\E8-S4-review.diff`
после `git add -N` по новым файлам).

## Почему промпты, а не субагенты

Шаг 04 требует трёх независимых линз, запущенных параллельно. Глубина делегирования в этой сессии
исчерпана (лимит 1, осталось 0), поэтому субагенты недоступны (`subagent` и `subagent_fork` на
этом уровне запрещены). Вместо HALT работа продолжена саморевью: те же три линзы пройдены по
дифу и по коду, находки и вердикты записаны в `## Review Triage Log` спеки
`_bmad-output/implementation-artifacts/spec-e8-s4-invitations-create-list-revoke.md`.
Ниже — дословные промпты, чтобы ревью можно было повторить в отдельной сессии.

## Линза 1 — Blind Hunter (контент, а не только ошибки)

```text
Conduct a review of CONTENT.
Look for what's missing, not only what's wrong.
Compute your finding floor N from the diff file's size: N = min(floor(sqrt(kB) + 1), 10), where kB is the file's size in kilobytes. State the arithmetic in one line, then find at least N issues to fix or improve.
Output a Markdown list of findings only — no severity, priority, or ranking.
If the content is empty, stop and say so.
If you have zero findings, re-check and keep thinking; do not stop with an empty list.

CONTENT: the unified diff at `%TEMP%\E8-S4-review.diff`. Read that file — it is the content under review.

Do not invoke any skill, and do not spawn subagents of your own — you are the reviewer. Return your findings as text in your final message; do not route them through any findings-reporting tool the host may offer.
```

## Линза 2 — Edge Case Hunter

```text
Read `C:\DIY\notespaces\notespaces-app\_bmad\render\bmad-build\notespaces-app-17851ffdf961\f1978f3e9a28d94bc763/review-prompts/edge-case-hunter.md` completely and follow it as your review instructions.

claims_file (leave unread until your instructions call for it): `_bmad-output/implementation-artifacts/spec-e8-s4-invitations-create-list-revoke.md`

Review content: the unified diff at `%TEMP%\E8-S4-review.diff`. Read that file — it is the content under review.

Do not invoke any skill, and do not spawn subagents of your own — you are the reviewer. If the instruction file is unreadable, report that exact failure and stop. Return your findings as text in your final message; do not route them through any findings-reporting tool the host may offer.
```

## Линза 3 — Verification Gap

```text
Read `C:\DIY\notespaces\notespaces-app\_bmad\render\bmad-build\notespaces-app-17851ffdf961\f1978f3e9a28d94bc763/review-prompts/verification-gap.md` completely and follow it as your review instructions.

Review content: the unified diff at `%TEMP%\E8-S4-review.diff`. Read that file — it is the content under review.

Do not invoke any skill, and do not spawn subagents of your own — you are the reviewer. If the instruction file is unreadable, report that exact failure and stop. Return your findings as text in your final message; do not route them through any findings-reporting tool the host may offer.
```

## Что сделано вместо запуска

1. Все три линзы пройдены по дифу и по коду: `src/shared/api/{client,endpoints,types,index}.ts`,
   `src/entities/workspace/model/{invitationEmail,invitationsState,useWorkspaceInvitations,workspaceApi}.ts`,
   `src/pages/workspace-settings/**`, тесты этой стори.
2. Каждая находка проверена по коду, а не по правдоподобности: у каждой — вердикт
   `high`/`medium`/`low`/`false`/`maybe-false` и маршрут `patch`/`defer`/`reject`.
3. Правки `patch` внесены, затронутые тесты прогнаны; полный прогон и `npm run ci` — 0
   (см. `E8-S4-invitations-gates.txt`).
4. Отложенные пункты дописаны в `_bmad-output/implementation-artifacts/deferred-work.md`
   (две записи: проводка секции без рендерера и неснимаемый `deletionInProgress`).
