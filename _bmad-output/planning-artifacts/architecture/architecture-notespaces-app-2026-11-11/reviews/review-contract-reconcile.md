# Review — Contract reconcile: ARCHITECTURE-SPINE vs. `notespaces-backend/contracts`

- **Artifact under review:** `../ARCHITECTURE-SPINE.md` (NoteSpaces Mobile, 2026-11-11, status draft)
- **Normative inputs (authoritative, read in full):** `contracts/README.md`, `contracts/openapi.yaml` (all path sections + all sync/lifecycle/realtime schemas), `contracts/asyncapi.yaml` (protocol, framing, limits, close codes, reconnect, document schema), `contracts/fixtures.yaml`, `contracts/environments.yaml`
- **Method:** every client obligation stated or implied by the five files was enumerated, then searched in the spine (AD rules, Consistency Conventions, ER/sequence/state diagrams, Capability map, Deferred). One row per obligation. "ЧАСТИЧНО" = the subject appears but the operative clause (what the client must *do*) is absent.
- **Verdict:** the spine carries the sync skeleton (cursor, outbox bytes, Y.Doc ownership, atomic page, generation barrier, compaction on durable SV) and is strong exactly where the contract is loud; it systematically drops the *quiet* clauses — result-level idempotency, pull page flags, retention/purge, close-code and `ProtocolError` semantics, and limit enforcement — and in six places states something the contracts contradict.

**Tally:** 124 obligations checked — 25 carried with their operative rule, 35 partial, 64 absent. Of the 98 rows with an assigned severity: **21 HIGH, 47 MEDIUM, 30 LOW**. Section I lists 11 spine statements the contracts contradict or under-specify; six are direct contradictions (I1, I2, I3, I4, I5, I6).
**Legend:** ДАНА = obligation carried with its operative rule · ЧАСТИЧНО = subject named, rule missing/contradicted · НЕТ = absent.
**Severity:** HIGH = silent data loss, wrong-machine state, or unbounded reconnect/retry · MEDIUM = missing decision the implementation must invent · LOW = edge case or clarification.

## A. Session order and reconnect (README §Offline synchronization rules)

| # | Obligation (source) | Carried? | Where in spine / what it says | Severity |
| --- | --- | --- | --- | --- |
| A1 | Reconnect proceeds: restore access token → push pending commands → pull all pages → fresh tickets for locally changed/open notes → Yjs state-vector exchange → compaction (README:102-109) | ЧАСТИЧНО | AD-30 (L139) fixes only push/pull; steps 1, 4, 5, 6 are outside the declared "фиксированный порядок сессии"; AD-33/AD-34/AD-36 hold fragments but no order | HIGH |
| A2 | Initial-sync case order: README says *push, then pull*; AD-30 says *snapshot → push → pull* (L139) | НЕТ (contradiction, see I2) | AD-30 L139 | HIGH |
| A3 | Pull runs until `hasMore:false` before declaring sync complete | ДАНА | AD-30 L139 | — |
| A4 | Fresh tickets are obtained *for locally changed/open notes* after metadata reconciliation (README:107) | ЧАСТИЧНО | AD-33 opens a socket per note/screen; no rule ties ticket issuance to the pull result or to locally changed notes | MEDIUM |
| A5 | Yjs exchange happens after metadata push/pull, not in parallel with it (README:108) | НЕТ | AD-33 sends sync-step-1 "после каждого успешного upgrade"; nothing orders realtime behind the metadata phase. Only the barrier of AD-28 ("контент не начинается до READY") constrains it | MEDIUM |
| A6 | Compact only after durable state vector covers pending updates (README:109) | ДАНА | AD-34 L163 | — |
| A7 | Cold start restores/refreshes access before any request | ДАНА | AD-36 L175 ("холодный старт всегда делает refresh"); AD-30 L139 ("нет курсора → initial snapshot") begins after that | — |

## B. Push, results and idempotency

| # | Obligation (source) | Carried? | Where in spine / what it says | Severity |
| --- | --- | --- | --- | --- |
| B1 | Exact `(userId, commandId, RFC 8785 canonical payload)` retry returns the *original terminal result* with `duplicate:true` (README:113-115; openapi:710-713, fixtures:46-56) | ЧАСТИЧНО | AD-29 stores bytes and re-sends unchanged (the enabling rule), but the word `duplicate` appears nowhere in the spine; no rule says a result may be a replay | HIGH |
| B2 | `duplicate:true` on `APPLIED` = the write already happened: apply/heal projection, do **not** advance version again, do **not** emit a second UI effect (fixtures:50-51) | НЕТ | — | HIGH |
| B3 | `duplicate:true` on `CONFLICT` = replay of the same conflict: re-enter `PARKED` with the stored conflict, do not open a second conflict dialog (fixtures:52-54) | НЕТ | AD-31 parks on first `CONFLICT`; replay path undefined | MEDIUM |
| B4 | `duplicate:true` on `REJECTED` = terminal replay: never resurrect, never re-key the command | НЕТ | State diagram (L336-347) has `REJECTED → [*]` but no replay handling | MEDIUM |
| B5 | `COMMAND_ID_REUSED` arrives as `REJECTED` + `problem.code` (openapi:1261-1269, 1440; fixtures:55-56) and never mutates state | ЧАСТИЧНО | AD-29 (L132-133) only explains how to *avoid* it; no handling rule (park, surface, never resend with a new payload under the same ID) | MEDIUM |
| B6 | `IDEMPOTENCY_KEY_REUSED` + required `Idempotency-Key` header (openapi:828-833, 1439) on `createWorkspace` (207), `createNote` (519), `restoreNote` (573), `restoreWorkspace` (306), `createWorkspaceInvitation` (408) | НЕТ | `Idempotency-Key` and `IDEMPOTENCY_KEY_REUSED` do not appear in the spine at all; the Идемпотентность convention (L246) speaks only of `commandId` | HIGH |
| B7 | Online-only create path: REST `POST /workspaces/{id}/notes` (513-536) vs. offline `CREATE_NOTE` command (1161-1169); the spine must say which path the client uses online | НЕТ | AD-28 (L127-128) describes only the outbox path and is titled "Офлайн-создание"; AD-18's online-only list (L90) omits note creation. Two paths exist, the spine picks neither | HIGH |
| B8 | REST writes without an idempotency identity — `PUT /notes/{id}/schedule` (594-627), `DELETE /notes/{id}` (552-565), `PATCH /occurrences/{id}` (671-701), `POST /notes/{id}/realtime-ticket` (775-796) — are `nonIdempotentWrite`: never auto-retry (openapi:51-55) | НЕТ | AD-38 (L187) allows retry of "запись — только с тем же `commandId`"; these writes carry no `commandId`, so the rule is silent where it matters | MEDIUM |
| B9 | Results are one-to-one and in request order; map by `commandId`, never by index; in-batch dependencies reference stable entity IDs (openapi:706-713) | НЕТ | AD-29/AD-30 define outbox states but not result matching nor in-batch dependency order (e.g. `CREATE_NOTE` before `PUT_SCHEDULE`) | MEDIUM |
| B10 | Batch size 1..100 commands (openapi:726) | НЕТ | No batch bound anywhere; AD-30 says "батч" only | MEDIUM |
| B11 | `413 PAYLOAD_TOO_LARGE` on push (740-741) → split the batch, same bytes per command | НЕТ | Not mentioned; AD-38's "прочие 4xx не ретраятся" would strand the outbox | MEDIUM |
| B12 | `422 VALIDATION_FAILED` on push is a whole-batch failure with **no** per-command results (742-743) | НЕТ | Assumed per-command results only (state diagram) | MEDIUM |
| B13 | A rejected/conflicted command does not roll back independent commands in the batch (openapi:709) | ЧАСТИЧНО | Implied by per-command states; not stated as a projection rule | LOW |
| B14 | `CONFLICT` is successful transport, retained, resolution = new command against `currentVersion`, never auto-retried (README:111; AD-31) | ДАНА | AD-31 L145 | — |
| B15 | Dedup records live 90 days (README:115) — an outbox retried after that window re-applies | НЕТ | No TTL awareness; AD-29 implies indefinite safety | LOW |
| B16 | Payload identity is RFC 8785 canonical JSON UTF-8 (README:113; fixtures:47) | ЧАСТИЧНО | AD-29 stores `payloadJson` and re-sends bytes (sufficient), but canonicalization is never named, so "the same bytes" is not anchored to a canonical form | LOW |
| B17 | Push responses are `200` only; the transport default adds 401/429/500/503 (openapi:729-743, 44-50) | ЧАСТИЧНО | AD-38 GET-retry matrix covers 429/503 generically; push inherits retry-with-same-commandId (carried) | — |

## C. Pull page contract

| # | Obligation (source) | Carried? | Where in spine / what it says | Severity |
| --- | --- | --- | --- | --- |
| C1 | Changes and `nextCursor` commit in one transaction; partial page forbidden | ДАНА | AD-30 L139 | — |
| C2 | Page required fields: `changes`, `nextCursor`, `hasMore`, `snapshot`, `watermark`, `authorizationGeneration` (openapi:1270-1284) | ЧАСТИЧНО | Spine knows `nextCursor`/`hasMore` (AD-30) and `authorizationGeneration` (AD-32, L311); `snapshot` and `watermark` are absent | HIGH |
| C3 | `snapshot:true` means the page belongs to a complete initial visible snapshot at one watermark — the client must not render it as a delta, must keep paginating, and must know when the snapshot ends (openapi:1280-1283, README:117) | НЕТ | The word `watermark` never appears; `snapshot` appears only as AD-30's "полный initial snapshot", which names one page, not a multi-page run | HIGH |
| C4 | `watermark` (opaque, per snapshot) is stored with the cursor/snapshot session | НЕТ | `SYNC_STATE` holds "курсор и `authorizationGeneration`" only (L311) | MEDIUM |
| C5 | Cursor is bound to principal, feed generation, authorization generation and watermark; not resumable by another identity (openapi:750-756, README:117-121) | ЧАСТИЧНО | Пагинация row (L247) forbids synthesizing/parsing/reusing for another identity; AD-37 scopes by `userId`; feed generation/watermark binding absent | LOW |
| C6 | `400` on pull = invalid, expired or wrong-user cursor → **restart initial sync** (openapi:770-774; fixtures:78-82) | НЕТ | AD-38 says any other 4xx is not retried; nothing says "drop cursor, redo initial snapshot". The client would either loop or die | HIGH |
| C7 | `INITIAL_SYNC_REQUIRED` problem code (openapi:1429) and its equivalence to the expired-cursor path | ЧАСТИЧНО | AD-32 (L151) names it only as "полный снапшот после purge manifest" | MEDIUM |
| C8 | "Purge manifest" is a concrete client artifact that precedes visible snapshots when the cursor expired (README:120; fixtures:82) | НЕТ | AD-32 uses the term without definition; openapi has no `purgeManifest` schema, so the client cannot know it is `ACCESS_REVOKED`/`TOMBSTONE` changes vs. a flag | MEDIUM |
| C9 | Change envelope: `changeId`, `kind`, `entityId`, `version`, `changedAt` — dedupe by `changeId`, order by version/`changedAt`, apply idempotently (openapi:1297-1305) | НЕТ | No change-application contract at all; `changeId` appears nowhere in the spine | HIGH |
| C10 | Change kinds the projection must handle: `WORKSPACE_UPSERT`, `WORKSPACE_LIFECYCLE`, `MEMBERSHIP_UPSERT`, `NOTE_UPSERT`, `SCHEDULE_UPSERT`, `OCCURRENCE_UPSERT`, `TOMBSTONE`, `ACCESS_REVOKED` (1295-1395) | ЧАСТИЧНО | AD-32 names `WORKSPACE_LIFECYCLE`/`ACCESS_REVOKED`; AD-46 implies tombstones; `SCHEDULE_UPSERT`/`OCCURRENCE_UPSERT`/`MEMBERSHIP_UPSERT` never named | MEDIUM |
| C11 | `limit` max 500, default 200 (openapi:761-763) | НЕТ | Not mentioned | LOW |
| C12 | `nextCursor` may be `null` = end of list (Page, openapi:1406-1414) | НЕТ | Пагинация row treats cursor as always present | LOW |
| C13 | Cursor is opaque: never parsed, synthesized, or reused across principals | ДАНА | Пагинация row L247; AD-15/AD-38 | — |

## D. Lifecycle, PURGING/410 and purge

| # | Obligation (source) | Carried? | Where in spine / what it says | Severity |
| --- | --- | --- | --- | --- |
| D1 | `Note.lifecycle` ∈ {`READY`, `TOMBSTONED`, `PURGING`} (openapi:986) | ЧАСТИЧНО | AD-46 L235 names all three **plus `PURGED`**, which the OpenAPI enum does not contain (see I3) | MEDIUM |
| D2 | `PURGING` is non-editable and excluded from normal lists | ДАНА | AD-46 L235 | — |
| D3 | `PURGED` (terminal, fixture-visible: fixtures:90-94) has a defined client rendering | НЕТ (unrepresentable) | AD-46 asserts `PURGED`; openapi rejects it. Under AD-38 an unknown enum is `Unsupported`, so the spine's own rule would make a purged note unrenderable | MEDIUM |
| D4 | `TOMBSTONE` change payload: `workspaceId`, `entityType` ∈ {NOTE, SCHEDULE, OCCURRENCE}, `deletedAt`, `purgeAfter` (openapi:1360-1376) | ЧАСТИЧНО | AD-46 covers notes and "серверное окно"; `purgeAfter` is never named and schedule/occurrence tombstones are not mentionable in the ER model (L301-308) | MEDIUM |
| D5 | `410 Gone` responses: `restoreNote` after retention (592-593), `restoreWorkspace` (329-330), `acceptInvitation` expired/consumed (479-480) | НЕТ | The spine never mentions 410; only the generic "прочие 4xx не ретраятся" (AD-38) applies, which is the wrong action (must stop offering restore and purge local content) | HIGH |
| D6 | Retention end → delete local content, keep only a deletion record | ДАНА | AD-46 L235 ("по purge-событию или истечении серверного окна локальный контент вычищается") | — |
| D7 | Trash is fed by pull `TOMBSTONE`/`NOTE_UPSERT(lifecycle=TOMBSTONED)` because `listNotes` returns non-deleted notes only (openapi:487-510) | НЕТ | AD-46 says "TOMBSTONED показывается в корзине" without a source; nothing says the trash list cannot be derived from `GET /notes` | MEDIUM |
| D8 | `DELETE /workspaces/{id}` is a `202` saga; client polls `GET /workspaces/{id}` until `TOMBSTONED` or restores, and must show `DELETING` (openapi:274-293) | НЕТ | AD-32 says "WORKSPACE_LIFECYCLE ... блокирует мутации"; AD-11 says "saga, клиент её не отменяет", but the 202 + poll contract is absent | MEDIUM |
| D9 | `WORKSPACE_DELETION_IN_PROGRESS` (openapi:1437; fixtures:101-105) during `DELETING` for invitation/restore calls | НЕТ | Not named; AD-38 typed-error rule has no mapping for it | MEDIUM |
| D10 | `realtime-ticket` returns `409` when workspace/note lifecycle forbids realtime (openapi:790-794; fixtures:100) | НЕТ | AD-33 says "тикет на каждую попытку"; a 409 there is not a transient retry and not covered | MEDIUM |
| D11 | `ACCESS_REVOKED.data.invalidates` scopes the purge to {WORKSPACE, MEMBERSHIP, NOTE, SCHEDULE, OCCURRENCE} (openapi:1377-1395) | НЕТ (contradicted, see I4) | AD-32 L151 purges the whole workspace unconditionally | MEDIUM |
| D12 | `ACCESS_REVOKED` ⇒ close the note room and purge workspace data (README:123) | ДАНА | AD-32 L151 | — |
| D13 | `WORKSPACE_LIFECYCLE` for owner: no local purge, mutations blocked until resolved | ДАНА | AD-32 L151 | — |
| D14 | Note delete/restore advances `noteGeneration`; stale-generation updates are quarantined (AD-9/AD-35) | ДАНА | AD-35 L169; `NOTE_GENERATION_STALE` handled | — |
| D15 | Owner sees `WORKSPACE_LIFECYCLE`, member sees `ACCESS_REVOKED` for the same saga (fixtures:106-109) | ЧАСТИЧНО | Both named separately in AD-32, but the per-role divergence is not stated | LOW |
| D16 | `WORKSPACE_UPSERT` refreshes `role`/`lifecycle` in projection; role is UX only | ЧАСТИЧНО | AD-11 L84 ("только UX-подсказки"); projection fields not specified | LOW |

## E. Realtime frames, close codes and `ProtocolError`

| # | Obligation (source) | Carried? | Where in spine / what it says | Severity |
| --- | --- | --- | --- | --- |
| E1 | `SYNC` frame = varUint `frameType=0` + exactly one sync-v1 message; sync-step-1 after every upgrade | ДАНА | AD-42 L211; AD-33 L157 | — |
| E2 | Receivers must accept duplicate and out-of-order Yjs updates *at runtime* (asyncapi:127-128) | ЧАСТИЧНО | AD-44 (L223) requires it only as a convergence *test*; no runtime rule | MEDIUM |
| E3 | `AWARENESS` frame: ephemeral, may be dropped, never persisted, ≤`maxAwarenessBytes` 16384, no content/tokens (asyncapi:130-132, 227, 248) | НЕТ | Deferred (L369); AD-42 still implements awareness-v1 in the codec, so the 16384 bound and never-persist rule belong somewhere | LOW |
| E4 | `PING`/`PONG` frames (type 3, `varUint len + opaque`, server echoes) with hex vectors (asyncapi:139-140; fixtures:113-118) | НЕТ | AD-42's codec list (L211) stops at `DURABLE_STATE_VECTOR`, `ERROR`; no heartbeat, no liveness detection | MEDIUM |
| E5 | `DURABLE_STATE_VECTOR` is server-only and frames the compaction rule | ДАНА | AD-34 L163 | — |
| E6 | `ERROR` frame = `frameType 127` + `varUint` byteLength + UTF-8 `ProtocolError` JSON `{code,message,fatal}` (asyncapi:142-166) | ЧАСТИЧНО | AD-42 names the frame; no parse, no dispatch to typed handling | HIGH |
| E7 | `fatal:true` ⇒ server closes the socket; the client must stop the reconnect loop, surface, and not re-open without a state change | НЕТ | No `fatal` semantics anywhere; a fatal error is indistinguishable from a transient drop under AD-33's backoff | HIGH |
| E8 | `BAD_FRAME`, `UNSUPPORTED_PROTOCOL` ⇒ protocol bug: do not retry the same frame/socket blindly | НЕТ | Not named | MEDIUM |
| E9 | `SCHEMA_VERSION_UNSUPPORTED` / `DOCUMENT_SCHEMA_INVALID` ⇒ note read-only, update not persisted (asyncapi:152-156, 214-218) | ЧАСТИЧНО | AD-43 checks `meta.schemaVersion` pre-apply; the two error codes are not mapped to that state | MEDIUM |
| E10 | `UNAUTHORIZED` frame error ⇒ re-ticket and re-upgrade | НЕТ | AD-33 covers only close 4001 | MEDIUM |
| E11 | `NOTE_DELETED` frame error ⇒ stop editing, route to trash/saga state | ЧАСТИЧНО | AD-35 covers `NOTE_GENERATION_STALE` only; AD-46 covers lifecycle from metadata | MEDIUM |
| E12 | `MESSAGE_TOO_LARGE` ⇒ stop, do not resend the oversize frame | НЕТ | Not named | MEDIUM |
| E13 | `INTERNAL_ERROR` frame error (non-fatal) ⇒ reconnect with backoff, keep pending | НЕТ | Not named | LOW |
| E14 | Close `1000` Normal closure ⇒ do **not** auto-reconnect | НЕТ | AD-33 closes sockets in background; on return the generic backoff reconnects regardless of 1000 | HIGH |
| E15 | Close `1002` malformed frame/unsupported subprotocol ⇒ no blind reconnect | НЕТ | Silently falls into generic backoff | HIGH |
| E16 | Close `1008` invalid/expired ticket, access revoked or note deleted ⇒ three different actions (re-ticket once / purge / stop) | НЕТ | Only `4001` is handled (AD-33); 1008 is the code that actually carries revocation and deletion | HIGH |
| E17 | Close `1009` frame exceeds limit ⇒ do not retry the same payload; shrink or refuse locally | НЕТ | Silently ignored; AD-5's limits have no error path | HIGH |
| E18 | Close `1011` unexpected server failure ⇒ reconnect with backoff | ЧАСТИЧНО | Generic backoff of AD-33 covers it by accident; not named | LOW |
| E19 | Close `1013` overload ⇒ backoff, normal state not bug | ДАНА | Parent AD-23 L95 | — |
| E20 | Close `4001` ticket already consumed ⇒ exactly one retry with a fresh ticket | ДАНА | AD-33 L157 | — |
| E21 | Close `4002` content schema version unsupported ⇒ read-only, no reconnect loop (asyncapi:239) | НЕТ | The code exists in the contract and nowhere in the spine | MEDIUM |
| E22 | Backoff 250 ms–30 s full jitter, new ticket every attempt, sync-step-1 after upgrade (asyncapi:240-245) | ДАНА | AD-33 L157 | — |
| E23 | Ticket: 43 chars, ≤60 s, one note, one upgrade, never cached/logged (asyncapi:44-51, 84-88; openapi:1396-1405) | ДАНА | AD-6 L79; AD-33 L157 | — |
| E24 | `RealtimeTicket.noteGeneration` must be compared with the local generation before opening the doc (openapi:1399-1404; asyncapi:220-223) | НЕТ | AD-35 quarantines by generation but never says the ticket is the check point | MEDIUM |
| E25 | The upgrade URL is the ticket's `websocketUrl` (required, `^wss://`, openapi:1402) | НЕТ (contradicted, see I5) | AD-45 L229 says `realtimeOrigin` comes from `environments.yaml` | MEDIUM |
| E26 | `Sec-WebSocket-Protocol: notespaces-yjs-v1` is required on the upgrade (asyncapi:52-58) | ЧАСТИЧНО | AD-42 names the subprotocol as the codec identity, not as a handshake obligation | LOW |
| E27 | Ticket issuance can return `404`/`409`/`429` with `Retry-After` (openapi:788-796) | НЕТ | AD-33/AD-38 have no ticket-specific error handling | LOW |
| E28 | Client must not send server-only frame types (`DURABLE_STATE_VECTOR`, `ERROR`) (asyncapi:97-117) | НЕТ | AD-42 lists all types without direction constraints | LOW |

## F. Limits and connection budget

| # | Obligation (source) | Carried? | Where in spine / what it says | Severity |
| --- | --- | --- | --- | --- |
| F1 | `maxInboundFrameBytes` 1048576 — client must measure and refuse before sending | ЧАСТИЧНО | AD-5 (L78) states "лимиты кадра 1 MiB … соблюдает клиент" as an inherited attribute; no measurement point, no local rejection, no `MESSAGE_TOO_LARGE`/1009 path | HIGH |
| F2 | `maxEncodedUpdateBytes` 921600 — split a large edit into several transactions before send | ЧАСТИЧНО | Same AD-5 line; splitting strategy absent | MEDIUM |
| F3 | `maxEncodedDocumentBytes` 524288 — document-size ceiling: what the client does when the doc approaches/exceeds it (refuse, compact, prompt) | ЧАСТИЧНО | Same AD-5 line; no behavior | MEDIUM |
| F4 | `snapshotChunkBytes` 524288 — inbound snapshot may arrive in chunks; reassemble and apply atomically | НЕТ | Not mentioned; AD-34's "открытие заметки = snapshot + tail" assumes one frame | MEDIUM |
| F5 | `maxAwarenessBytes` 16384 | НЕТ | Not mentioned (awareness deferred) | LOW |
| F6 | Awareness never persisted (`awarenessPersisted: false`) | НЕТ | Deferred section only | LOW |
| F7 | `maxConnectionsPerUserPerNote` 5 (asyncapi:230) | ЧАСТИЧНО | AD-33 L157 is stricter (one socket per note per process), which satisfies ≤5; the server limit and its rejection behavior are nevertheless unstated | LOW |
| F8 | Limits are enforced client-side *before* the frame exists (no oversize frame ever reaches the wire) | НЕТ | The spine states the numbers once, in an inherited-invariants table, and never as an enforceable pre-send rule | HIGH |

## G. Session, refresh, telemetry, typing

| # | Obligation (source) | Carried? | Where in spine / what it says | Severity |
| --- | --- | --- | --- | --- |
| G1 | Refresh body requires a stable `requestId` (ULID); same token+`requestId` within 30 s returns the cached pair (openapi:112-136; README:144-146) | ДАНА | AD-36 L175 | — |
| G2 | Changing `requestId` revokes the family even inside the window (fixtures:63-66) | ЧАСТИЧНО | AD-36 says "создаётся один раз и повторяется только внутри окна", which implies it; family revocation on a changed ID is not explicit | LOW |
| G3 | Retry after 30 s or family revocation ⇒ logout, never retry | ДАНА | AD-36 L175 | — |
| G4 | `409` on `/auth/refresh` = `TOKEN_REUSE_DETECTED` / `TOKEN_RETRY_WINDOW_EXPIRED` (openapi:146-151, 1441-1442) ⇒ terminal logout, no refresh loop | НЕТ | AD-36 speaks of a 30 s window and family revocation but names neither status nor code; AD-38 has no mapping, so a naive implementation applies its "прочие 4xx не ретраятся" and keeps a half-dead session | HIGH |
| G5 | Universal `401` carries two codes: `UNAUTHORIZED` (refresh) vs `SESSION_REVOKED` (logout) (openapi:49-50, 1431-1432) | НЕТ | AD-36 L175: "Все 401 ждут один single-flight refresh" — `SESSION_REVOKED` would be refreshed forever | MEDIUM |
| G6 | Malformed refresh body ⇒ `422 VALIDATION_FAILED`, not a token error (openapi:123-125) | НЕТ | Unclassified | LOW |
| G7 | Access token TTL 15 min (openapi:803) | НЕТ | AD-36 keeps it in memory but no proactive expiry rule; a cold start always refreshes, so this is mostly moot | LOW |
| G8 | Refresh token is 43..512 bytes and must not be parsed | ЧАСТИЧНО | "Не парсить" is stated for cursors (L247) only | LOW |
| G9 | `POST /auth/logout` is 204 and idempotent (openapi:154-163) | НЕТ | Not mentioned; AD-37 covers explicit logout only locally | LOW |
| G10 | The only source of `userId` is `GET /me` (TokenPair carries no user id, openapi:926-935, 164-177), yet storage is scoped by `userId` | НЕТ | AD-37 (L181) requires `userId` on every row; how it is obtained is unstated | MEDIUM |
| G11 | Access/refresh/verification/invitation/realtime tokens never in logs, analytics, crash reports (README:127-128) | ДАНА | AD-39 L193; AD-36 L175 | — |
| G12 | Realtime ticket query values redacted before access logs, traces, analytics and crash reports (README:133; asyncapi:88) — and the ticket *is* inside `websocketUrl` | ЧАСТИЧНО | AD-6 L79 covers "значения query"; AD-39 L193 lists `ticket` but not URLs/query strings as a redaction surface | MEDIUM |
| G13 | Request bodies are not collected at all; `traceparent` propagated; problem `traceId` usable in diagnostics | ДАНА | AD-39 L193 | — |
| G14 | Treat unknown enum values as unsupported, preserve unknown response fields, never remap a code | ДАНА | AD-38 L187 | — |
| G15 | Clients must not parse cursors, tickets or refresh tokens (README:64) | ЧАСТИЧНО | Cursor only (L247) | LOW |
| G16 | Consume only a materialized release in which every operation carries `UniversalError` as `default`; never generate from the unmaterialized source (README:19-23, 38-43) | НЕТ | AD-15 pins an immutable release; the materialization precondition is not stated, so typed 401/429/500/503 handling may be generated from an incomplete artifact | MEDIUM |
| G17 | Verify the downloaded checksum before use (README:58-59) | НЕТ | Not stated | LOW |
| G18 | Breaking changes: `/v2` or new subprotocol, explicit idempotent document migration, clients never rewrite an unknown document (README:78-93) | ЧАСТИЧНО | AD-43 L217 (read-only on unknown schema), AD-45 L229 ("совместимость с предыдущим мажором"); no migration/no-rewrite rule | LOW |
| G19 | CI must run shared fixtures: token rotation, sync pagination, metadata conflict, tombstone, Yjs convergence with duplicate/reorder/delay | ДАНА | AD-44 L223 | — |
| G20 | Email is canonicalized server-side with ASCII lowercasing and no provider rewriting (fixtures:2-14) | ЧАСТИЧНО | AD-44 runs the `email` fixture; no client-side rule says the client must not pre-normalize (e.g. case-fold or trim) before sending | LOW |
| G21 | Production is `BLOCKED_PENDING_JURISDICTION` with placeholder hosts (`api.notespaces.example`), staging is `ACTIVE` on workers.dev (environments.yaml:34-70; README:10) | НЕТ | AD-45 assumes a pinned release per environment but says nothing about production being unprovisioned, so a "production" build could bind a non-existent host | MEDIUM |
| G22 | `apiOrigin`, `realtimeOrigin`, `jwtIssuer`, `jwtAudience` from the manifest; no runtime environment switch; staging has a separate application id | ДАНА | AD-45 L229; AD-17 L89 | — |

## H. Schedule and occurrence projection

| # | Obligation (source) | Carried? | Where in spine / what it says | Severity |
| --- | --- | --- | --- | --- |
| H1 | `Note.schedule` is an embedded `Schedule` or `null` (openapi:990-993) | НЕТ | The ER model gives NOTES — SCHEDULE as a separate relation (L301-308); no rule says a `NOTE_UPSERT` can carry the schedule and must not duplicate it | MEDIUM |
| H2 | `Schedule` projection fields: `id`, `noteId`, `generation`, `startDate`, `timezone`, `recurrence` {`frequency` DAILY/WEEKLY/MONTHLY, `interval`, `weekdays`, `end` untilDate/count} (1014-1102) | ЧАСТИЧНО | AD-40 (L199) fixes `localDate`/timezone semantics; AD-14 forbids recomputation; the projected field set (incl. `generation`) is nowhere | MEDIUM |
| H3 | `Occurrence` required fields: `id`, `noteId`, `scheduleId`, `noteType`, `scheduleKind`, `localDate`, `status` ∈ {ACTIVE, SKIPPED}, `version` (1103-1124) | НЕТ | ER names OCCURRENCE; no field-level projection contract, so `scheduleKind`/`status`/`version` are silently invented | MEDIUM |
| H4 | `checklistState` — map itemId → boolean, required exactly for CHECKLIST+RECURRING (1117-1137) | НЕТ | AD-20 (L92) says "читается overlay occurrence" but the overlay field is never named; an implementer cannot build the projection from the spine | HIGH |
| H5 | `checklistState` is forbidden for TEXT and one-time CHECKLIST; absent overlay entries read `false` (1125-1137; asyncapi:207-209) | ЧАСТИЧНО | AD-20 covers recurring-vs-not authority only | MEDIUM |
| H6 | Schedule mutations carry `noteBaseVersion` **and** `baseSchedule` (PutScheduleCommand, 1188-1201) | ЧАСТИЧНО | AD-21 (L93) carries `noteBaseVersion`; `baseSchedule` (the optimistic base needed for the conflict payload) is absent | MEDIUM |
| H7 | `PATCH_OCCURRENCE` carries `base`, `changes`, `baseVersion` (1211-1234) | НЕТ | AD-20/AD-40 describe reading the overlay, never writing it | MEDIUM |
| H8 | `DELETE_NOTE` / `RESTORE_NOTE` carry `baseVersion` (1170-1187) | НЕТ | AD-9 tombstone and AD-31 conflict speak of `baseVersion` generally but no command carries it explicitly; spine's AD-21 mentions only schedule commands | MEDIUM |
| H9 | REST schedule/occurrence/delete endpoints require the version: `noteBaseVersion` query/body (556-583, 633-636, 1032-1043) | НЕТ | Not stated; AD-21's "команды" wording excludes REST | LOW |
| H10 | `Occurrence.id` is opaque (`occ:v1:<ULID>:<generation>:<date>`), server-formed, never parsed or synthesized | ДАНА | AD-14 L87; also enforced by the Пагинация-style row | — |
| H11 | Occurrence list is queried by required `from`/`to` local-date range, ordered by `localDate` (642-670) | НЕТ | AD-40 defines "сегодня" but not the projection window/order | LOW |
| H12 | `422` on occurrence patch when the overlay is forbidden for the kind or contains unknown item IDs (697-701) | НЕТ | Not mapped; AD-38 would treat it as a generic validation failure | LOW |
| H13 | Occurrence overlay edits are optimistic and conflict via `MetadataConflict` (openapi:675-696; AD-8/AD-31) | ЧАСТИЧНО | AD-31's conflict machinery is entity-generic; occurrences are never named | LOW |

## I. Spine statements the contracts contradict

| # | Statement in the spine | Contract says | Verdict |
| --- | --- | --- | --- |
| I1 | AD-36 (L175): "Токены, тикеты и пароли не попадают в … URL" | The ticket is a required WS query parameter (`ticket`, 43 chars) and is also returned inside `websocketUrl` (asyncapi:44-51, 84-88, 1396-1405) | **Contradiction.** The rule must be "tickets are never logged/persisted and are redacted in every URL/telemetry surface", not "absent from URLs". As written, no compliant client can connect. |
| I2 | AD-30 (L139): no cursor → *initial snapshot → push → pull* | README:102-109: push → pull → tickets → Yjs → compact | **Contradiction in ordering.** README is normative; AD-30 must be reordered (and extended with the realtime steps it omits). |
| I3 | AD-46 (L235): "`PURGING` и `PURGED` не редактируются" | `Note.lifecycle` enum = [READY, TOMBSTONED, PURGING] (openapi:986); `PURGED` exists only in fixtures:90-94 | **Contract is internally inconsistent, spine duplicates the wrong side.** Either the OpenAPI enum gains `PURGED` (minor contract change, clients treat unknown as `Unsupported` meanwhile) or the spine must not assert a state the API cannot express. |
| I4 | AD-32 (L151): `ACCESS_REVOKED` ⇒ purge the whole workspace projection and content | `ACCESS_REVOKED.data.invalidates` narrows the scope to a subset of {WORKSPACE, MEMBERSHIP, NOTE, SCHEDULE, OCCURRENCE} (openapi:1377-1395) | **Over-purge.** The spine ignores the contract's blast-radius field; a membership-only revocation would destroy readable workspace data. |
| I5 | AD-45 (L229): `realtimeOrigin` comes from the pinned `environments.yaml` | `RealtimeTicket.websocketUrl` is required, `wss://`, per-note (openapi:1396-1405) | **Two sources of truth for one URL.** The spine must say which wins (contract implies the ticket's URL for the upgrade, manifest origin only as a fallback/validation). |
| I6 | AD-38 (L187)/Идемпотентность (L246): write retry only with the same `commandId` | Five REST writes use an `Idempotency-Key` header, not `commandId`, with `IDEMPOTENCY_KEY_REUSED` on mismatch (openapi:828-833, 1439) | **Incomplete rule read as exclusive.** The spine has no idempotency-identity concept for REST writes at all. |
| I7 | AD-38 (L187): "прочие 4xx не ретраятся" | Pull `400` requires the *recovery action* "restart initial sync" (openapi:770-774) | **Under-specified, not wrong.** "Do not retry" ≠ "do nothing"; the spine needs the recovery branch. |
| I8 | AD-42 (L211): codec implements sync-v1, awareness-v1, `DURABLE_STATE_VECTOR`, `ERROR` | Frame types also include `PING`/`PONG` (0x03) with fixtures (asyncapi:97-117, 139-140; fixtures:113-118) | **Omission** of the only liveness mechanism the protocol defines. |
| I9 | AD-33 (L157): one socket per `(userId, noteId)` per process | `maxConnectionsPerUserPerNote: 5` (asyncapi:230) | Not a contradiction (client is stricter), but the server limit is never acknowledged, so the invariant cannot be verified against the contract. |
| I10 | AD-5 (L78): "лимиты кадра 1 MiB / апдейта 900 KiB / документа 512 KiB соблюдает клиент" | Limits exist **and** have consequences: 1009 close, `MESSAGE_TOO_LARGE`, `PAYLOAD_TOO_LARGE` (asyncapi:224-230, 236; openapi:1445) | **Statement without a mechanism.** Numbers agree; enforcement point and failure path do not exist. |
| I11 | AD-13 (L86)/AD-18 (L90): invitations are online-only and work | `acceptInvitation` requires the caller's *verified* email, `EMAIL_NOT_VERIFIED` exists, and no verification endpoint exists in the contract (454-480, 1433) | **Unreachable path.** The spine promises an online invitation flow the contract cannot complete for a password-only account. Needs a backend decision, recorded as a spine risk. |

## J. What "landed" well (for calibration)

- AD-1/AD-24/AD-25/AD-41: three owners, one SQLite file, screens read only the projection — matches the contract's split between metadata (REST) and content (Yjs).
- AD-26/AD-29/AD-34: title as a Yjs derivative, outbox as bytes, compaction only on `DURABLE_STATE_VECTOR` — these are the hardest clauses and they are carried verbatim.
- AD-30's atomic page + cursor, AD-31's `CONFLICT`-is-not-a-failure, AD-32's generation barrier, AD-35's quarantine, AD-36's single-flight refresh, AD-38's typed errors/unknown-enum rule, AD-39's `beforeSend` redaction, AD-44's fixture CI: all faithful.
- Missing surfaces are not random: they cluster where the contract is expressed as *field-level*, *code-level* or *numeric* detail — exactly the layers an AD-style spine tends to compress into one inherited sentence.

## K. Minimal spine patches (ordered by risk)

1. **AD-30 — reorder and complete the session:** access token → push (≤100/batch, split on 413) → pull all pages (honoring `snapshot`/`watermark`/`hasMore`, restarting on 400) → fresh tickets for changed/open notes → Yjs exchange → compaction. Fixes A1/A2, C3/C4/C6, B10/B11.
2. **New AD — result handling:** three result variants, `duplicate:true` semantics per status, `COMMAND_ID_REUSED`/`IDEMPOTENCY_KEY_REUSED`, REST `Idempotency-Key` identity, non-retryable non-idempotent REST writes. Fixes B1-B8, I6.
3. **New AD — realtime termination:** close-code table (1000/1002/1008/1009/1011/1013/4001/4002 → action), `ProtocolError` parsing with `fatal`, frame-direction rules, PING/PONG. Fixes E4-E17, E21, I8.
4. **New AD — limits as a pre-send gate:** measure frame/update/document before send; local refusal; 1009/`MESSAGE_TOO_LARGE` behavior; chunked snapshot reassembly; awareness 16384 if ever enabled. Fixes F1-F8, I10.
5. **AD-32/AD-46 — purge and retention:** `invalidates` scoping, `purgeAfter`, `PURGED` reconciliation, 410 on restore, trash fed by tombstone changes, workspace 202/poll saga, `WORKSPACE_DELETION_IN_PROGRESS`. Fixes D1-D11, I3, I4.
6. **New AD — projection field contract:** one table for `NOTE_UPSERT`, `SCHEDULE_UPSERT`, `OCCURRENCE_UPSERT` (incl. `scheduleKind`, `checklistState`, `version`, embedded `schedule`), change dedupe by `changeId`. Fixes C9/C10, H1-H4.
7. **AD-36 — refresh error taxonomy:** `409` + `TOKEN_REUSE_DETECTED`/`TOKEN_RETRY_WINDOW_EXPIRED` ⇒ logout; `401 SESSION_REVOKED` ≠ `401 UNAUTHORIZED`; `userId` from `GET /me`. Fixes G4/G5/G10.
8. **AD-45 — release gate:** consume only materialized releases (default `UniversalError`), verify checksum, ticket `websocketUrl` vs manifest origin, production blocked. Fixes G16/G17/G21, I5.
9. **AD-36 wording fix:** tickets are redacted in URLs, not absent from them. Fixes I1.
10. **AD-13 — record the invitation/verified-email dead end** as an explicit open dependency on the backend. Fixes I11.
