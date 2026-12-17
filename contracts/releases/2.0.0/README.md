# Contract release 2.0.0 — exclusive editing (single cutover)

Immutable, client-consumable release of the NoteSpaces contracts. Cut from the committed sources of this
repository; `checksums.sha256` is the pin. This directory is the publication unit: publishing it is a
commit, and it is frozen afterwards.

- REST base path: `/v2` for the note-scoped surface; retained note-unrelated APIs stay under `/v1`
  (`auth`, workspaces, members, invitations, `/me`)
- Realtime subprotocol: `notespaces-yjs-v2`
- Contract version: `2.0.0` (`info.version` in `openapi.yaml` and `asyncapi.yaml`)
- Change class: breaking major — exclusive edit lease/fence, saved-version save batches, creation
  barrier, retired 1.1.0 note-scoped surface and collaborative subprotocol (AD-56–AD-59)

## Single-cutover exception (AD-59)

Contract `2.0.0` explicitly uses the **approved single-cutover exception** to the default
`contracts/README.md` rule that a new realtime subprotocol be accepted alongside the old one during a
migration window:

- production is unprovisioned (`BLOCKED_PENDING_JURISDICTION`);
- the owner accepted that old collaborative clients will not write after the single staging cutover;
- accepting `notespaces-yjs-v1` writes alongside v2 would reintroduce two writers on one note;
- therefore the **1.1.0 note-scoped `/v1` surface (reads, writes and the collaborative realtime
  subprotocol) is retired** at cutover. Retired v1 note paths and `notespaces-yjs-v1` return a
  non-retryable **`426 UPGRADE_REQUIRED`** outcome (never mapped to a lease error).
- Note-unrelated `/v1` APIs remain compatible and are not duplicated under `/v2`.
- Release `1.1.0` and its fixtures/golden vectors remain immutable history and are not reinterpreted.
- Content document schema v1 is unchanged; existing Yjs documents need no document migration.
  Pending 1.1.0 local updates/commands are client-side data: clients must migrate/preserve them as
  drafts/copies. The server never accepts them as v2 writes.

Clients and testers must be rebuilt/upgraded to `2.0.0` before cutover. The environment manifest now
exposes `/v2` API and realtime origins (`apiV2Origin`, `realtimeOrigin` ending `/v2/realtime`) and pins
`contractVersion` / `minimumSupportedVersion` `2.0.0`.

## What is in this directory

| File | Contents | SHA-256 |
| --- | --- | --- |
| `openapi.yaml` | Released REST contract, **materialized** | in `checksums.sha256` |
| `asyncapi.yaml` | Released realtime protocol (`notespaces-yjs-v2`) | in `checksums.sha256` |
| `openapi.d.ts` | Generated TypeScript REST types, byte-identical to `contracts/generated/openapi.d.ts` | in `checksums.sha256` |
| `sync-core.json` | Supported `notespaces-yjs-v2` sync-core pin | in `checksums.sha256` |
| `checksums.sha256` | SHA-256 of the four artifacts above, `sha256sum` format | — |
| `README.md` | This file: cutover, subprotocol and client obligations | not checksummed (documentation) |

`fixtures.yaml` and `environments.yaml` are deliberately **not** copied: the release carries the contracts
only. The materialized `openapi.yaml` keeps its `x-contract-fixtures: ./fixtures.yaml` and
`x-environment-manifest: ./environments.yaml` pointers, which resolve in the source repository.

## Materialized OpenAPI

`contracts/openapi.yaml` is a route-source snapshot: it expresses the universal error envelope once, in
`x-notespaces-transport`, and deliberately omits a `default` response on every operation. This release
carries the **materialized** contract: every operation has

```yaml
default: { $ref: "#/components/responses/UniversalError" }
```

Never generate a client from `contracts/openapi.yaml` on a branch. Use the `openapi.yaml` in this
directory, verified against `checksums.sha256`.

## Contract surface in 2.0.0

Note-scoped REST under `/v2`:

- creation barrier: `POST /v2/workspaces/{workspaceId}/notes`, `POST /v2/notes/{noteId}/first-saved-version`;
- edit lease: `GET /v2/notes/{noteId}/lease`, `POST .../lease/acquire`, `POST .../lease/renew`,
  `POST .../lease/release`;
- saved content: `GET /v2/notes/{noteId}/content`, `POST /v2/notes/{noteId}/content/save`;
- lifecycle: `GET/DELETE /v2/notes/{noteId}`, `POST /v2/notes/{noteId}/restore`,
  `GET /v2/workspaces/{workspaceId}/notes`;
- schedules: `PUT/DELETE /v2/notes/{noteId}/schedule` (lease/fence request context in
  `X-Edit-Session`/`X-Edit-Fence`), `GET /v2/notes/{noteId}/occurrences`,
  `PATCH /v2/occurrences/{occurrenceId}` (outside the note lease);
- sync: `POST /v2/sync/push` (with `editContexts` request context outside the immutable command body),
  `GET /v2/sync/pull`;
- realtime ticket: `POST /v2/notes/{noteId}/realtime-ticket` for `notespaces-yjs-v2`.

Required outcome classes (stable `code`, `traceId`, typed `details`; never branch on `detail` text):
`LEASE_BUSY` (holder/expiry in `details.currentHolder`), `LEASE_NOT_HELD`, `LEASE_EXPIRED`,
`LEASE_RELEASED`, `LEASE_STALE_FENCE`, `SAVED_REVISION_CONFLICT`, `NOTE_BUSY` (delete while leased),
`ACCESS_REVOKED`, `SESSION_REVOKED`, `NOTE_DELETED`, `NOTE_GENERATION_STALE`,
`DOCUMENT_SCHEMA_INVALID`, `MESSAGE_TOO_LARGE`, `UPGRADE_REQUIRED` / `UNSUPPORTED_PROTOCOL`,
`SERVICE_UNAVAILABLE` (retryable with `Retry-After`), and existing `IDEMPOTENCY_KEY_REUSED` /
`COMMAND_ID_REUSED`.

## Realtime protocol `notespaces-yjs-v2`

Binary frames use lib0 unsigned varUint; see `asyncapi.yaml` for the normative encoding.

- `0x00 SYNC` — view sync only. Server answers step-1 with saved state and `DURABLE_STATE_VECTOR`.
  Client `SYNC` update/step-2 is **not** a write and is rejected with non-fatal `WRITE_REQUIRES_SAVE`.
- `0x01 AWARENESS` — ephemeral, never authorization input, never persisted.
- `0x02 DURABLE_STATE_VECTOR` — server to client, durable state vector of saved content.
- `0x03 PING` / `PONG`.
- `0x04 SAVE` — client to server, JSON `SaveBatchRequest` (`editSessionId`, `fence`,
  `baseSavedRevision`, `requestId`, `update` base64).
- `0x05 SAVE_RESULT` — server to client, `SAVED` (new `savedRevision` + durable `stateVector`) or
  `REJECTED` with typed stable error code. Rejections are non-fatal and not automatically retried.
- `0x06 LEASE_STATE` — server to client free/busy observation with holder identity, expiry,
  `savedRevision`, `noteGeneration`; sent on connect and on lease install/renew/release/revoke.
- `0x07 SAVED_UPDATE` — server broadcasts the saved update to viewers only after durable commit and
  `savedRevision` advancement.
- `0x7f ERROR` — typed protocol error; fatal errors close the socket.

Lease constants have one source: initial TTL **30 s**, heartbeat/renew cadence **10 s**, server time
only; responses carry authoritative `expiresAt`. Fencing: each new grant gets a strictly newer fence;
D1 and the note actor install it durably before returning and reject any old fence after handover,
release, expiry or revocation.

## Client obligations for 2.0.0

1. Upgrade to contract `2.0.0`, use `/v2` note routes and `notespaces-yjs-v2` only; stop treating
   `GET/POST /v1/notes…`, `/v1/sync…`, `/v1/occurrences…` or `notespaces-yjs-v1` as usable.
2. Open notes in view mode; request input only after an explicit acquire that succeeds.
3. On `LEASE_BUSY`, show the current holder/expiry and keep the note read-only; no auto-retry loop.
4. Run the 10 s heartbeat while editing using the authoritative `expiresAt`; stop writing when the
   lease is expired, released, revoked or taken over.
5. Save explicit batches with the current `fence` and `baseSavedRevision`; on
   `SAVED_REVISION_CONFLICT` never merge — preserve the local document as a new ordinary note copy and
   notify the user.
6. On delete refusal while leased (`NOTE_BUSY`), keep the note visible and surface the refusal.
7. After lease/fence loss an uncertain save is preserved as a draft/copy and not silently retried.
8. Keep `PATCH_OCCURRENCE` outside the note lease; note checklist/marks/order are content under lease.
9. Preserve unknown response fields and treat unknown `Problem.code` values as `Unsupported`; never
   branch on `detail`.
10. Never log note content, payloads, tokens or realtime tickets; carry `traceId` for support.
11. Respect the 1.1.0 → 2.0.0 client migration: preserve pending 1.1.0 local updates/outbox commands
    as drafts/copies; they are not accepted as v2 writes.
12. Retry only network failures, `429` and `503` with backoff/jitter, and only retry writes with the
    same idempotency identity (`requestId`/key/commandId) and payload.

## Cutting and reproducing this release

The artifact is a pure function of three committed files — `contracts/openapi.yaml`,
`contracts/asyncapi.yaml`, `contracts/generated/openapi.d.ts` — plus the release version constant in
`scripts/contract/release.mjs`. There are no timestamps, commit ids or environment values in it, and
every file is LF-terminated.

```text
npm run contract:release        # write contracts/releases/<version>/
npm run contract:release:check  # reproduce every byte, verify checksums, revalidate the artifact
```

Publication procedure:

1. run `npm run contract:release`;
2. run `npm run contract:release:check`; it must pass;
3. commit `contracts/releases/<version>/` together with the contract change it releases;
4. push (contract owner action);
5. never edit a released directory by hand.

## Pinning from a client repository

1. Resolve the release commit: `git -C notespaces-backend rev-list -1 -- contracts/releases/2.0.0`.
2. Download the four artifacts from that commit.
3. Verify each against `checksums.sha256` (`sha256sum -c checksums.sha256` or
   `Get-FileHash -Algorithm SHA256`).
4. Pin the verified hashes in the client repository and fail the build on mismatch.
5. Generate/fetch the typed REST client from `openapi.yaml`, compile with unknown enum handling, and
   run the shared fixtures (`contracts/fixtures.yaml` at the same commit), including
   `exclusiveEditing` outcomes/vectors and Yjs convergence fixtures.
6. Set the client minimum supported contract version to `2.0.0`; do not ship a client that writes via
   v1 after cutover.

## Sync-core pin

`sync-core.json` names the sync-core the backend supports in this release:

```json
{
  "contractVersion": "2.0.0",
  "syncCore": {
    "package": "notespaces-yjs-v2",
    "version": "2.0.0",
    "minimumContractVersion": "2.0.0",
    "distribution": "protocol-contract",
    "transport": "websocket-binary",
    "yjs": "13.6.33",
    "yProtocols": "1.0.7",
    "syncProtocol": "y-protocols/sync-v1",
    "awarenessProtocol": "y-protocols/awareness-v1",
    "documentSchemaVersion": 1,
    "maxEncodedDocumentBytes": 524288,
    "maxEncodedUpdateBytes": 921600,
    "editLeaseTtlSeconds": 30,
    "editLeaseHeartbeatSeconds": 10,
    "saveFrame": "SAVE",
    "saveResultFrame": "SAVE_RESULT",
    "leaseStateFrame": "LEASE_STATE",
    "savedUpdateFrame": "SAVED_UPDATE"
  }
}
```

`distribution: protocol-contract` means the sync-core is pinned as protocol identity plus the exact
encoder libraries a client codec must match byte-for-byte. Every value is derived from the contracts
(`contracts/asyncapi.yaml` `x-notespaces-protocol`, `openapi.yaml` version), never typed by hand.
