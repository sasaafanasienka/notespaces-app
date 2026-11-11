# Review — ARCHITECTURE-SPINE.md (good-spine rubric)

- **Artifact:** `ARCHITECTURE-SPINE.md` (NoteSpaces Mobile, draft, 2026-11-11)
- **Reviewer:** independent architecture review (adversarial rubric pass)
- **Read:** spine; initiative spine `notespaces-backend/_bmad-output/initiative-notespaces/architecture-notespaces/architecture-notespaces.md` (AD-1…AD-23); `notespaces-backend/contracts/{README.md, fixtures.yaml, environments.yaml, openapi.yaml, asyncapi.yaml}`; run-folder `ARCHITECTURE-RATIONALE.md`, `.memlog.md`.
- **Verdict:** terse, decision-shaped and mostly contract-conformant, but it is **not buildable as specified**: offline cold start has no legal behaviour, socket/compaction ownership is self-contradictory, and two “must be verified by fixture” claims name fixtures that do not exist. Fix that class of defect before the units one level down start.

Severity tags: **critical** = two units will build incompatible or mutually destructive behaviour; **high** = a stated rule cannot be implemented or verified as written; **medium** = a real divergence point is left to the units; **low** = hygiene/drift.

---

## 1. Does it fix the real divergence points for the units one level down (screens, sync engine, content store, realtime, editor) and miss none?

Mostly yes for ownership of state (three-state paradigm, AD-24/25/26/41) and for sync ordering/idempotency (AD-29/30/31). The gaps are at the seams between `content/`, `realtime/`, `features/` and `editor-web/` — exactly the units named.

1.1 **high — closed-note title/projection freshness is undecided.**
AD-26 only governs *local* writes: “`notes.title` — производная колонка; пишет только контентный слой, в той же транзакции, что и append Yjs-апдейта” (L115). Nothing says what happens when a remote Yjs update arrives for a note whose `Y.Doc` is not loaded (note not open). `realtime/` may hold no socket for closed notes, `content/` may never materialize their updates, yet `ui/` list reads only SQLite (AD-41 L205, AD-24 L103). Result: collaborator edits leave the list title stale forever, or every note’s document is loaded eagerly — two opposite, both “compliant” designs.

1.2 **high — socket and compaction ownership is contradicted three ways.**
- AD-27 L121: “`Y.Doc` живёт в Hermes, персистится через контентный слой **и держит сокет**.”
- AD-33 L157: “**Один сокет** на `(userId, noteId)` **на процесс**” (assigned to `realtime/`, which the graph makes the socket owner: `RT --> CO`, `RT --> PR`, L61–62).
- Structural seed contradicts itself: “`content/` — Y.Doc store, схема v1, title-проекция, карантин” (L285) vs “`realtime/` — тикеты, менеджер сокетов, **ack/компакция**” (L287), while the ER note says “`Y_SNAPSHOT` и `Y_UPDATE` — контент (AD-34)” (L311).
Two units can each implement the socket and the durable-SV compaction → double compaction, split ack state, or compaction that runs against a doc the other unit owns. AD-34 (`Binds: content/, realtime/`) does not break the tie.

1.3 **high — the realtime close-code matrix is unassigned.**
Contract defines `1000, 1002, 1008, 1009, 1011, 1013, 4001, 4002` (asyncapi `closeCodes`, L231–239). The spine rules only `4001` (“`4001` — ровно один повтор с новым тикетом”, L157) and inherits `1013` as backoff (AD-23 L95). `1008` is overloaded in the contract (“Invalid/expired ticket, access revoked or note deleted”) and maps to three different spine decisions — retry with a fresh ticket, AD-32 purge, AD-46 tombstone — but no AD says which. `4002` (“Content schema version unsupported”) is exactly AD-43’s read-only case, yet AD-43 triggers on the local `meta.schemaVersion` only. `realtime/` and `features/` will diverge on retry-vs-logout.

1.4 **high — the `REJECTED` terminal state has no semantics.**
The state diagram ends `IN_FLIGHT --> REJECTED: REJECTED` → `REJECTED --> [*]` (L341, L346) with no rule, and AD-31 covers only `CONFLICT`. A rejected `CREATE_NOTE` or `DELETE_NOTE` leaves a local `Y.Doc` created by AD-28 L127 plus a projection row; nothing says whether the note, its content, its schedule rows and its quarantine entries are rolled back, or how the user sees it. `AD-46` only covers purge.

1.5 **medium — nobody owns “when sync runs”.**
AD-30 fixes the order only: “Есть курсор → push → pull” (L139). No AD says which unit may *initiate* a cycle (foreground, network regain, local mutation, pull-to-refresh, reconnect after realtime close), and only realtime has a backoff schedule (“backoff 250 мс–30 с full jitter”, L157); AD-38 says only “с jitter” (L187). `features/` and `sync/` both plausibly trigger cycles → overlapping pushes, which AD-30 forbids but cannot prevent.

1.6 **medium — occurrence horizon vs offline calendar.**
AD-40 L199 forbids recomputation (“устройство её не пересчитывает”), AD-24 L103 requires every screen to render from the DB offline. The contract exposes a range fetch (`GET /notes/{noteId}/occurrences`, “materialized/projected occurrences in a local-date range”), but no AD assigns range fetching to any unit, and no AD says what the calendar shows for dates beyond the materialized horizon (empty? computed? hidden?). `features/` and `sync/` will choose differently.

1.7 **medium — the editor bridge has no contract.**
AD-27 L121: “обмен — только Yjs-апдейтами через postMessage.” No envelope, no message-type/version discipline, no rule that the bridge protocol version is pinned together with the shipped asset (AD-43 versions only the *document* schema). `editor-web/` and `content/` can ship mismatched bridge framing after any asset swap.

1.8 **medium — the allowed-dependency graph cannot support the rules it states.**
Graph edges (L54–64) have no `realtime → session` or `sync → session`, yet AD-33 L157 needs an access token to request the ticket and AD-36 L175 funnels every 401 through one refresh. Likewise `protocol/` has no edge to `core/` although AD-42 puts shared types there. Units will invent a side channel into `session/`, defeating the “arrows are the allowed dependencies” claim (L67).

1.9 **low — transport envelope sizes are unnamed.** Contract: push `maxItems: 100`, pull `limit` max 500 default 200. AD-30 L139 says only “push → pull”, so batch/page sizing is per-implementation.

---

## 2. Is every AD’s Rule enforceable, and does it actually prevent the divergence stated in Prevents?

Rules are unusually concrete (strong points: AD-29, AD-30, AD-33, AD-34, AD-36, AD-37). But several fail on either enforceability or on the Prevents↔Rule link.

2.1 **critical — AD-36 makes offline cold start illegal.**
“холодный старт всегда делает refresh” (L175) plus “Вне окна или при отзыве семейства — logout, не retry” (L175) leaves *network failure during that refresh* uncovered. Offline, refresh cannot succeed, so the app is either logged out — and “Явный logout вычищает контент” (AD-37 L181) destroys the offline data AD-24/AD-18 promise — or the rule is silently violated. AD-37’s “Истечение сессии оставляет данные доступными только на чтение” (L181) is also uncomputable offline, because after process death the access token (memory-only) is gone and nothing records expiry. This is the one defect that blocks the product’s headline capability.

2.2 **high — AD-26 is internally contradictory.**
“пишет только контентный слой, **в той же транзакции, что и append Yjs-апдейта**, с **дебаунсом 300 мс**” (L115). A per-keystroke append cannot share a transaction with a 300 ms debounced write. Either the title write is per-append (no debounce) or it is debounced (not in the same transaction as every append), and no staleness bound is stated. Two implementers pick opposite horns; the list-vs-document mismatch AD-26 claims to prevent survives.

2.3 **high — AD-41 duplicates and weakens the layering rule, and its “Rule” is not the AD’s subject.**
AD-41 (“Три состояния, три владельца”) repeats verbatim the paradigm rule (“Экраны не импортируют `storage/`, `sync/`, `realtime/`, `content/` напрямую”, L205 = L67) while its Prevents is about a global store. Two ADs now own one rule, and the one with the stronger Prevents (AD-24 render-from-DB) is the unenforceable one.

2.4 **medium — AD-24’s cleanup allow-list is closed and wrong.**
“Очистка БД допустима только по AD-37 (смена пользователя) и AD-32 (отзыв доступа)” (L103), but AD-46 requires exactly another path: “локальный контент вычищается, остаётся только запись о факте удаления” (L235), and AD-35 quarantines content (L169). A closed enumeration that excludes the spine’s own later rules is unenforceable as written.

2.5 **medium — AD-29’s Prevents is factually wrong, so the rule is motivated by a non-existent failure.**
“**Prevents:** пересериализацию payload с другим порядком ключей, из-за которой сервер отвечает `COMMAND_ID_REUSED`” (L132). The contract’s dedup key is `(userId, commandId, RFC 8785 **canonical JSON** UTF-8 payload)` (`contracts/README.md` L113–115), so key order cannot produce `COMMAND_ID_REUSED`. Byte-exact retry is still a good rule, but the real hazard — mutating *semantics* between retries (null vs omission, version bump, locale-dependent numbers) — is the one not stated.

2.6 **medium — AD-31’s resolution path contradicts AD-29 and the state diagram.**
AD-31 L145: “Резолюция создаёт новую команду против `currentVersion`.” Diagram L344: “PARKED --> PENDING: резолюция создаёт новую команду.” The parked row cannot become `PENDING` without editing its payload, which AD-29 L133 forbids (“payload существующей команды не редактируется”). Nothing says the parked row is deleted, superseded, or kept as history.

2.7 **medium — AD-38’s unknown-field preservation has no owner or destination.**
“Неизвестные поля ответа сохраняются” (L187). Which table, which column, which type? `storage/` and `sync/` can each implement or drop it, and AD-41 means `features/` never sees the raw response. Forward compatibility (the stated purpose) depends entirely on this unassigned detail.

2.8 **medium — AD-45’s compatibility obligation has no mechanism.**
“Обновление приложения обязано сохранять совместимость с предыдущим мажором контракта” (L229). No pinned contract major/minor is named anywhere in the spine (structural seed says only “закреплённый релиз контракта”, L293), no gate compares the app’s pinned release to the deployed server, no minimum-supported-version or forced-update state exists. As written this AD cannot fail a build or a review.

2.9 **low — residue is asserted but unspecified.** “маркер «доступ отозван» без данных” (L151) and “остаётся только запись о факте удаления” (L235): which rows/columns survive is unstated, so two implementations differ observably (and a screen can leak a deleted title).

2.10 **low — AD-27’s closure claim is untested.** “Замена редактора не затрагивает `storage/`, `sync/`, `realtime/`” (L121) — no boundary check (e.g. an import rule or a coupled build) enforces it.

**Positive:** AD-30, AD-33, AD-34, AD-36, AD-37, AD-43, AD-46 each prevent a real, named divergence and are phrased as checkable rules.

---

## 3. Could anything under Deferred let two units build incompatibly?

The list is short and mostly genuinely inert (background sync, push notifications, search, attachments, E2EE, note move, tablet/deep links). One item is load-bearing and one interacts with a contradiction.

3.1 **high — “Web/PWA-клиент … потребляет `protocol/` и ядро синхронизации. Пока границу держит AD-42, а не общий пакет” (L368).**
AD-42 isolates only the codec (“Никаких импортов React Native и Expo”, L211). It says nothing about the *sync core*: the structural seed embeds outbox, cursor and pull into `sync/` next to storage/transport, with no port or package boundary. A future web client and the mobile client can therefore implement divergent sync semantics (ordering, conflict parking, purge) with nothing to converge on — the very drift AD-15/AD-44 exist to prevent. Either name the sync-core boundary now or defer it explicitly with a rule that keeps `sync/` platform-free.

3.2 **medium — awareness deferral is fine on its own, but it defers the unresolved ownership.**
“Курсоры соавторов (awareness): протокол поддерживает, UI не делает … Мост awareness через WebView — отдельная работа” (L369). AD-42 already requires the awareness codec and AD-27 requires the WebView bridge, so the deferred piece sits exactly on the `content/`↔`realtime/` seam that is already contradictory (1.2). When awareness lands, the socket/compaction ambiguity resurfaces rather than being resolved by the deferral.

3.3 **low — “Локализация и доступность: интерфейс стартует на русском” (L377)** with no rule that user-visible strings live outside logic. `ui/` and `features/` can hardcode text into domain code, making the deferral expensive but not incompatible.

3.4 **low — no Deferred entry for the app-side operational envelope** (build/CI/OTA/versioning). Absence is not a deferral; units will assume (see 4.1). An explicit “later” would be safer than silence.

---

## 4. Is every structural dimension the altitude owns decided, deferred, or an open question — especially the operational/environmental envelope (build, environments, release, telemetry) and the data model?

The envelope is half-decided: environment pinning (AD-45), redaction (AD-39), conformance (AD-44). Build, release and the app’s versioning story are neither decided nor deferred; the data model is decided at entity level only.

4.1 **high — build/release/update channels are absent, not deferred.**
Only AD-45 L229 states the pinning and “Staging-сборка имеет отдельный application id и канал распространения”. Undecided: who runs CI and what it gates (the contract-drift gate “дрейф ломает сборку”, L88, has no implementation named for this repo); whether the editor bundle build is wired into the app build and how a stale committed asset is caught; OTA/expo-updates policy (which collides with AD-43’s locally shipped asset and AD-45’s “Обновление приложения обязано сохранять совместимость”); app version/semver; minimum OS; min-supported-server-contract and forced-update state.

4.2 **high — the data model is a sketch, and the gaps are the ones two units need.**
The ER is entity-level (L300–309) with no columns for `NOTEREC`/`SCHEDULE`/`OCCURRENCE`, no `seq` definition although AD-34 L163 says “Открытие заметки = snapshot + tail по `seq`”, no table for the generation quarantine of AD-35 (L169), no place for AD-38’s unknown fields (2.7), no retention/size rule for the `yjs_updates` tail, no index/query shape for list and calendar. `storage/` (schema owner) and `features/` (query owner) must guess, i.e. exactly the pair that cannot afford to.

4.3 **medium — telemetry content is undecided.**
AD-39 forbids and allows (“Разрешены ID сущностей и коды ошибок”, L193) but names no event set, no sampling, no Sentry project/DSN per environment (AD-45 lists only `apiOrigin`/`realtimeOrigin`/`jwtIssuer`/`jwtAudience`, L229), and no statement whether product analytics exists at all. “Наблюдаемость” here is redaction policy only.

4.4 **medium — environment mapping is incomplete for a client.**
AD-45 pins four values; the contract also returns `websocketUrl` in the ticket, `jwksUrl` exists in `environments.yaml`, and production is `BLOCKED_PENDING_JURISDICTION` — so the spine should state the consequence for the app (no production/store build until jurisdiction is chosen, and which manifest entry a debug build uses). Unstated → three builds, three assumptions.

4.5 **medium — local-at-rest protection is neither decided nor deferred.**
AD-36 puts the refresh token in SecureStore (L175) but nothing protects SQLite/Yjs plaintext: no iOS file-protection class, no Android backup/`allowBackup` exclusion, no “exclude from iCloud backup”, no device-lock requirement. `storage/` and `platform/` will choose differently, and AD-37’s wipe guarantee (“полный wipe”, L181) is weaker than it reads once OS backups exist.

4.6 **low — sync scheduling policy** (periodicity, foreground/resume triggers, battery rules) belongs to this altitude and is absent (see 1.5).

4.7 **low — no “minimum supported contract major” / forced-update dimension** in either the envelope or Deferred (see 2.8).

---

## 5. Is anything asserted without being checkable (e.g. “must be verified by fixture” without saying which fixture)?

Yes — two claims name fixtures that do not exist, and one convergence harness is undefined. These are the cheapest defects to fix and the most damaging to leave.

5.1 **high — AD-42: “Покрыт conformance-тестами на hex-векторах из `fixtures.yaml`” (L211).**
`fixtures.yaml` → `realtimeFrames.vectors` contains exactly three vectors: `ping abc`, `pong abc`, `empty durable state vector`. There are **no** hex vectors for sync-step-1, sync-step-2, update, awareness-v1 (frameType 1), or `ERROR` (frameType 127) — i.e. none for the frames the codec exists to encode. AD-44’s “Realtime-кодек сверяется с hex-векторами” (L223) therefore cannot fail.

5.2 **high — AD-28: “`meta.schemaVersion` и `meta.noteType` пишут обе стороны, и совпадение проверяется фикстурой” (L127).**
No such fixture exists. `yjsSchema` holds only deterministic empty-document artifacts with `Y.Doc clientID = 1`, explicitly “not byte-equal to an actor bootstrap”, and one duplicate-item-ID rejection trace — no local+canonical merge pair, no meta-divergence case. Worse, no rule covers the case the fixture would test: if the merge yields differing `meta.noteType`/`schemaVersion`, Y.Map key conflict resolves silently by clientID, and nothing says which value wins or that the note must be rejected.

5.3 **high — AD-44: “Convergence-тест поднимает два клиента” (L223).**
Undefined: which two clients (two app instances? app + actor? the deferred web client?), on what harness, asserting what. The web client is deferred (L368), so the “two clients” of the stated design do not exist in this repo. The rest of AD-44 is checkable; this clause is not.

5.4 **medium — AD-24: “Любой экран обязан отрисоваться из БД без сетевого запроса” (L103).** No screen inventory, no test, no definition of “без сетевого запроса” for the auth and workspace screens that AD-18 makes online-only — and it is contradicted by AD-36 (2.1).

5.5 **medium — AD-39: “Тела запросов не собираются вообще” (L193).** No allowlist/denylist artifact, no test hook, and “Разрешены ID сущностей и коды ошибок” is not enumerable from the document. A one-line `beforeSend` unit test is implied but never named.

5.6 **medium — residue assertions** (L151, L235) are not checkable because the surviving rows are unspecified (2.9).

5.7 **low — AD-45: “Секретов в бандле нет” (L229)** presumes a scanner that is not named; “переключателя среды в рантайме нет” is greppable but no gate is named for it either.

5.8 **low — `companions: [ARCHITECTURE-RATIONALE.md]` (L21)** duplicates rationale properly (good), so the spine itself is checkable against “no rationale” — but nothing states which document is normative if they disagree. One line (“spine wins”) would close it.

---

## 6. Does the spine stay terse (decisions, not rationale) or does it drift into prose?

Largely terse: each AD is Binds / Prevents / Rule, rationale lives in `ARCHITECTURE-RATIONALE.md`, and the tables (Stack, Capability → Architecture Map, Consistency Conventions) are decisions, not essays. Minor drift and duplication only.

6.1 **medium — the layering rule is stated twice and owned by neither.** L67 (“`ui/` не импортирует `storage/`, `sync/`, `realtime/` и `content/` напрямую”) and AD-41 L205 (“Экраны не импортируют … напрямую”). One of them should own it; the duplicate makes a future amendment ambiguous.

6.2 **low — inherited-table glosses duplicate parent text.** E.g. AD-5 row repeats the parent’s limits (“лимиты кадра 1 MiB / апдейта 900 KiB / документа 512 KiB”, L78), AD-6 row repeats “43 символа, ≤60 с” (L79) — numbers also present in `asyncapi.yaml`. Duplication is a drift source; a pointer would do.

6.3 **low — two ADs bundle 3–4 independent decisions.** AD-32 (L151: page/generation ordering, socket close, projection purge, mutation block, purge-manifest snapshot) and AD-27 (L121: doc ownership, mirror clientID, transport, reload recovery, editor replaceability). Each clause has a different failure mode; splitting would make `Binds`/`Prevents` honest and reviewable.

6.4 **low — diagram/seed drift.** The paradigm flowchart omits `editor-web/` entirely, and the seed’s comments contradict AD-33/AD-34 on `content/` vs `realtime/` duties (L285 vs L287). Not prose, but the substrate units actually read.

6.5 **low — consistency table duplicates AD content** (“Ошибки”, “Идемпотентность”, “Миграции” restate AD-38/AD-29/AD-25). Acceptable as a lookup table; note the risk of two normative homes.

---

## Summary of the blocking set

| # | Sev | Defect | Spine line |
| --- | --- | --- | --- |
| 2.1 | critical | Cold start always refreshes; offline cold start undefined, logout would wipe offline data | L175, L181, L103 |
| 1.2 | high | Socket/compaction ownership contradictorily assigned | L121, L157, L285, L287 |
| 1.3 | high | Close codes 1008/4002/1002/1009 unassigned | L157 |
| 2.2 | high | Title write must be both same-transaction and 300 ms debounced | L115 |
| 5.1 | high | Codec “hex vectors from fixtures.yaml” — those vectors do not exist | L211 |
| 5.2 | high | Meta agreement “checked by fixture” — no fixture; divergence undefined | L127 |
| 1.4 | high | `REJECTED` terminal outcome has no rollback/UX semantics | L341, L346 |
| 4.1 | high | Build/OTA/release dimension absent (not even deferred) | L229 |
| 4.2 | high | Data model has no columns, no `seq`, no quarantine table, no retention | L300–311 |

**Overall:** keep the paradigm, AD-25/29/30/33/34/36/43/46 as-is; fix the blocking set above (essentially: one session/offline rule, one owner for socket+compaction, one close-code table, one title-write rule, real fixtures or drop the claim, and an explicit build/release paragraph) and the spine is ready to bind the units one level down.
