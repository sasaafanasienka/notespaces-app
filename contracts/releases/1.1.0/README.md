# Contract release 1.1.0 — note content bootstrap

Immutable, client-consumable release of the NoteSpaces contracts. Cut from the committed sources of this
repository; `checksums.sha256` is the pin. This directory is the publication unit: publishing it is a
commit, and it is frozen afterwards.

- REST base path: `/v1` (no `/v2`; the change is additive)
- Realtime subprotocol: `notespaces-yjs-v1`
- Contract version: `1.1.0` (`info.version` in `openapi.yaml`, minor bump from `1.0.0`)
- Change class: additive operation `getNoteContent` (`GET /v1/notes/{noteId}/content`)

## What is in this directory

| File | Contents | SHA-256 |
| --- | --- | --- |
| `openapi.yaml` | Released REST contract, **materialized** | in `checksums.sha256` |
| `asyncapi.yaml` | Realtime protocol, unchanged from `contracts/asyncapi.yaml` | in `checksums.sha256` |
| `openapi.d.ts` | Generated TypeScript REST types, byte-identical to `contracts/generated/openapi.d.ts` | in `checksums.sha256` |
| `sync-core.json` | Supported `notespaces-yjs-v1` sync-core pin | in `checksums.sha256` |
| `checksums.sha256` | SHA-256 of the four artifacts above, `sha256sum` format | — |
| `README.md` | This file: publication and pin procedure | not checksummed (documentation) |

`fixtures.yaml` and `environments.yaml` are deliberately **not** copied: the release carries the contracts
only. The materialized `openapi.yaml` keeps its `x-contract-fixtures: ./fixtures.yaml` and
`x-environment-manifest: ./environments.yaml` pointers, which resolve in the source repository.

## Why `openapi.yaml` here is materialized

`contracts/openapi.yaml` is a route-source snapshot: it expresses the universal error envelope once, in
`x-notespaces-transport`, and deliberately omits a `default` response on every operation. A client that
generates from that snapshot silently loses the universal error body.

This release therefore carries the **materialized** contract: every operation — `getNoteContent`
included — has

```yaml
default: { $ref: "#/components/responses/UniversalError" }
```

Never generate a client from `contracts/openapi.yaml` on a branch. Use the `openapi.yaml` in this
directory, verified against `checksums.sha256`.

## Cutting and reproducing this release

The artifact is a pure function of three committed files — `contracts/openapi.yaml`,
`contracts/asyncapi.yaml`, `contracts/generated/openapi.d.ts` — plus the release version constant in
`scripts/contract/release.mjs`. There are no timestamps, no commit ids and no environment values in it, and
every file is LF-terminated.

```text
npm run contract:release        # write contracts/releases/<version>/
npm run contract:release:check  # reproduce every byte, verify checksums, revalidate the artifact
```

`contract:release:check` fails when a released file no longer matches its source, when a checksum does not
match the bytes on disk, when the committed generated client has drifted from `contracts/openapi.yaml`, or
when the released `openapi.yaml` stops validating as OpenAPI 3.1.1 or loses the materialized default on any
operation. Regeneration reuses `materializeOpenApi()` from `scripts/contract/generate-client.mjs` and
deep-compares its output, so the release and the CI-checked client can never disagree.

Publication procedure:

1. run `npm run contract:release`;
2. run `npm run contract:release:check`; it must pass;
3. commit `contracts/releases/<version>/` together with the contract change it releases (one merge unit —
   `contracts/README.md`, "Ownership and generation");
4. push. Pushing is the contract owner's action, not an automatic step of the build;
5. never edit a released directory by hand. A correction is a new version directory; a released directory
   stays byte-stable, because clients pin it.

## Pinning from a client repository

Pin two things: the commit of `notespaces-backend` that contains this directory, and the SHA-256 of every
artifact you consume.

1. Resolve the release commit: `git -C notespaces-backend rev-list -1 -- contracts/releases/1.1.0`.
2. Download or check out the four artifacts from that commit.
3. Verify each one against `checksums.sha256`:

   ```sh
   # POSIX
   cd contracts/releases/1.1.0 && sha256sum -c checksums.sha256
   ```

   ```powershell
   # Windows PowerShell
   Get-Content contracts/releases/1.1.0/checksums.sha256 | ForEach-Object {
     $hash, $file = $_ -split '  ', 2
     $actual = (Get-FileHash -Algorithm SHA256 (Join-Path 'contracts/releases/1.1.0' $file)).Hash.ToLower()
     if ($actual -ne $hash) { throw "$file checksum mismatch" }
   }
   ```

   ```sh
   # from the git object database, independent of a working-copy checkout
   git cat-file blob HEAD:contracts/releases/1.1.0/openapi.yaml | sha256sum
   ```

   Checksums cover the LF bytes as committed. `contracts/releases/** text eol=lf` in `.gitattributes`
   keeps a Windows checkout from rewriting them to CRLF, so a pinned hash verifies on every platform.
4. Record the pinned hash in the client repository (lockfile, constant or build config) and fail the client
   build when a re-download does not match it.
5. Generate or fetch the typed REST client from this `openapi.yaml`, compile with unknown enum handling, and
   run the shared contract fixtures (`contracts/fixtures.yaml` at the same commit) and the Yjs convergence
   fixtures.

## Sync-core pin

`sync-core.json` names the sync-core the backend supports in this release:

```json
{
  "contractVersion": "1.1.0",
  "syncCore": {
    "package": "notespaces-yjs-v1",
    "version": "1.0.0",
    "distribution": "protocol-contract",
    "transport": "websocket-binary",
    "yjs": "13.6.33",
    "yProtocols": "1.0.7",
    "syncProtocol": "y-protocols/sync-v1",
    "awarenessProtocol": "y-protocols/awareness-v1",
    "documentSchemaVersion": 1,
    "maxEncodedDocumentBytes": 524288,
    "maxEncodedUpdateBytes": 921600
  }
}
```

`distribution: protocol-contract` is deliberate: no installable `notespaces-yjs-v1` package is published
yet, so the sync-core is pinned as the protocol contract identity — subprotocol name plus the asyncapi
protocol version (`1.0.0`) — together with the exact encoder libraries a client codec must match
byte-for-byte. Every value is derived from `contracts/asyncapi.yaml` (`x-notespaces-protocol`), never typed
in by hand. When a distributable package exists, it becomes an additional pin in a later release; it does
not change this contract.

## Compatibility

Class: additive operation (minor `1.0.0` → `1.1.0`). `/v2` is not introduced. No existing `operationId`
changes, and the `Note` and `RealtimeTicket` schemas are untouched. `asyncapi.yaml` is byte-identical to
`contracts/asyncapi.yaml`, so the realtime protocol version, frames and close codes do not move. The full
reasoning and the dated compatibility note live in `contracts/README.md` ("Compatibility notes",
2026-11-11).

Client obligations for 1.1.0:

1. Send `Authorization: Bearer` and never place the access token in a query string.
2. Store `ETag` as an opaque string and send it back in `If-None-Match`; the weak `W/"…"` form is allowed.
3. Never reuse an `ETag` across generations: a changed `noteGeneration` invalidates the validator.
4. Do not treat `304` as proof of access; revocation arrives as `404`/`409` on the next request.
5. Handle `404` and `409` identically: drop the local copy and re-read metadata through `/sync/pull`.
6. Retry only network failures, `429` and `503`, with backoff and jitter; never retry another `4xx`.
7. Reject non-canonical base64 (RFC 4648 section 4, padded) and any `update` that does not apply to an
   empty `Y.Doc`.
8. Preserve unknown response fields, and treat an unknown Problem `code` as unsupported instead of mapping
   it onto a known one; do not branch on `detail`.
9. Keep the prefetch budget bounded (visible list window) and remember the 512 KiB per-note ceiling:
   `update` is at most 699052 base64 characters.

Obligations 1–7 are the normative list in SPEC §15. Obligations 8–9 come from
`_bmad-output/initiative-notespaces/specs/note-content-bootstrap/api-contract.md` §14.
