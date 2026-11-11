# Review — Stack Reality Check

**Target:** `ARCHITECTURE-SPINE.md` (NoteSpaces Mobile), Stack table + technology claims in ADs and Design Paradigm
**Review date:** 2026-11-11
**Method:** live npm registry metadata (`https://registry.npmjs.org/<pkg>/latest`) + package sources/doc pages fetched at review time. No version was taken from memory.
**Verdict:** the stack is real and almost every pinned version matches `latest` exactly, but three capability claims are contradicted by package metadata/docs and two dependency-graph gaps exist.

---

## 1. Version verification — every package in the Stack table

URL fetched for each row. `latest` = what the registry returns today for `.../latest`.

| Spine name | Spine version | Registry URL fetched | `latest` returned | Status |
| --- | --- | --- | --- | --- |
| TypeScript | 7.0.2 | https://registry.npmjs.org/typescript/latest | 7.0.2 | ✅ exists, is `latest` |
| Expo SDK | 58 (`expo` 58.0.23) | https://registry.npmjs.org/expo/latest | 58.0.23 | ✅ exists, is `latest` |
| React Native | 0.88.1 | https://registry.npmjs.org/react-native/latest | 0.88.1 | ✅ exists, is `latest` |
| React | 19.3.0 | https://registry.npmjs.org/react/latest → 19.3.1; pinned major verified at https://registry.npmjs.org/react/19.3.0 | 19.3.1 | ✅ 19.3.0 exists; ⚠️ 19.3.1 is `latest` |
| Expo Router | 58.0.30 | https://registry.npmjs.org/expo-router/latest | 58.0.30 | ✅ exists, is `latest` |
| expo-sqlite | 58.0.15 | https://registry.npmjs.org/expo-sqlite/latest | 58.0.15 | ✅ exists, is `latest`; Expo docs also state "Recommended version: ~58.0.15" (https://docs.expo.dev/versions/latest/sdk/sqlite.md) |
| expo-secure-store | 58.0.2 | https://registry.npmjs.org/expo-secure-store/latest | 58.0.2 | ✅ exists, is `latest` |
| react-native-webview | 14.0.1 | https://registry.npmjs.org/react-native-webview/latest | 14.0.1 | ✅ exists, is `latest`; Expo docs "Recommended version: 14.0.1" (https://docs.expo.dev/versions/latest/sdk/webview.md) |
| Yjs | 13.6.33 | https://registry.npmjs.org/yjs/latest | 13.6.33 | ✅ exists, is `latest` |
| y-protocols | 1.0.7 | https://registry.npmjs.org/y-protocols/latest | 1.0.7 | ✅ exists, is `latest` |
| lib0 | 0.2.120 | https://registry.npmjs.org/lib0/latest | 0.2.120 | ✅ exists, is `latest` |
| y-prosemirror | 1.3.7 | https://registry.npmjs.org/y-prosemirror/latest | 1.3.7 | ✅ exists, is `latest` |
| prosemirror-model | 1.25.13 | https://registry.npmjs.org/prosemirror-model/latest | 1.25.13 | ✅ exists, is `latest` |
| prosemirror-view | 1.42.9 | https://registry.npmjs.org/prosemirror-view/latest | 1.42.9 | ✅ exists, is `latest` |
| prosemirror-state | 1.4.4 | https://registry.npmjs.org/prosemirror-state/latest | 1.4.4 | ✅ exists, is `latest` |
| ULID | 3.0.2 | https://registry.npmjs.org/ulid/latest | 3.0.2 | ✅ exists, is `latest`; ⚠️ runtime PRNG problem, see F-1 |
| Zod | 4.6.7 | https://registry.npmjs.org/zod/latest | 4.6.7 | ✅ exists, is `latest` |
| Sentry React Native | 8.34.0 | https://registry.npmjs.org/@sentry/react-native/latest | 8.34.0 | ✅ exists, is `latest`; real package name is `@sentry/react-native` (scoped) |
| Vitest | 5.1.0 | https://registry.npmjs.org/vitest/latest | 5.1.0 | ✅ exists, is `latest`; requires a `vite` peer, see F-6 |
| Node.js (tests, editor build) | 24.x | n/a (runtime, not a dependency) | — | ⚠️ see F-6 |

**No package in the spine is missing or deprecated.** No `npm deprecate` marker appears on any package fetched above. Nothing was "renamed" in a way that would break installs; the only naming imprecision is human-readable labels (`Sentry React Native` → `@sentry/react-native`, `ULID` → `ulid`).

---

## 2. Task 3 — "Expo SDK 58 pairs with React Native 0.88.x and React 19.3.x"

**CONFIRMED.** From https://registry.npmjs.org/expo/latest (`expo@58.0.23`):

```json
"devDependencies": { "react": "19.3.0", "react-dom": "19.3.0", "react-native": "0.88.1", ... }
"peerDependencies": { "react": "*", "react-native": "*", "react-native-web": "*", "react-native-webview": "*", ... }
```

And https://registry.npmjs.org/react-native/latest (`react-native@0.88.1`):

```json
"peerDependencies": { "react": "^19.3.0", "@types/react": "^19.1.1" }
```

So the pairing claim holds on both sides: Expo 58.0.23 is developed against RN 0.88.1 / React 19.3.0, and RN 0.88.1 demands React `^19.3.0`. `expo` also declares `react-native-webview` as an *optional* peer, which is consistent with the spine's use of WebView.
Note: `expo`'s own `peerDependencies` are wildcards (`"react": "*"`), so Expo itself does **not** enforce the pairing — the devDependencies are the evidence, not a runtime constraint.

---

## 3. Task 2 — Yjs family mutual compatibility

Read from each package's own dependencies/peerDependencies JSON.

- `yjs@13.6.33` → `dependencies: { "lib0": "^0.2.99" }`
- `y-protocols@1.0.7` → `dependencies: { "lib0": "^0.2.85" }`, `peerDependencies: { "yjs": "^13.0.0" }`
- `y-prosemirror@1.3.7` → `dependencies: { "lib0": "^0.2.109" }`, `peerDependencies: { "yjs": "^13.5.38", "y-protocols": "^1.0.1", "prosemirror-view": "^1.9.10", "prosemirror-model": "^1.7.1", "prosemirror-state": "^1.2.3" }`
- `lib0@0.2.120` → `dependencies: { "isomorphic.js": "^0.2.4" }`

**Result: mutually compatible.** `lib0@0.2.120` satisfies `^0.2.85`, `^0.2.99` and `^0.2.109` simultaneously → one hoisted copy, no duplicate-lib0 decode hazard (duplicated `lib0` is the classic Yjs/Y-protocols failure mode, and it does not occur here). `yjs@13.6.33` satisfies `y-protocols`' `^13.0.0` and `y-prosemirror`'s `^13.5.38`. `y-protocols@1.0.7` satisfies `y-prosemirror`'s `^1.0.1`.

**Task 5c — `y-prosemirror` vs `yjs` 13.6.33 and `prosemirror-view` 1.42.x: COMPATIBLE per metadata.** `^13.5.38` covers 13.6.33; `^1.9.10` covers 1.42.9. Cross-checked with the ProseMirror side:
- `prosemirror-view@1.42.9` → `dependencies: { "prosemirror-model": "^1.25.12", "prosemirror-state": "^1.0.0", "prosemirror-transform": "^1.1.0" }` — 1.25.13 and 1.4.4 satisfy these.
- `prosemirror-state@1.4.4` → `dependencies: { "prosemirror-view": "^1.27.0", "prosemirror-model": "^1.0.0", "prosemirror-transform": "^1.0.0" }` — 1.42.9 satisfies it. No cycle-breaking version conflict.

Caveat (stated, not guessed): peer *ranges* are compatible; `y-prosemirror@1.3.7` was published 2025-07 and its own devDependencies test against `prosemirror-view ^1.26.2`. **Runtime behaviour against view 1.42.9 is peer-compatible but not empirically verified here** — its test suite does not pin 1.42.x. Treat "works in the WebView" as untested, not as contradicted.

---

## 4. Task 5a — `react-native-webview` binary / `postMessage` for `ArrayBuffer`

**CONTRADICTED.** Source: https://raw.githubusercontent.com/react-native-webview/react-native-webview/master/docs/Guide.md, section "The `window.ReactNativeWebView.postMessage` method and `onMessage` prop":

> "`window.ReactNativeWebView.postMessage` only accepts one argument which must be a string."

The native→web direction is equally string-bound: `injectJavaScript(script: string)` / `injectedJavaScript` execute a **JavaScript source string**, and `onMessage` delivers `event.nativeEvent.data` as a string. There is no ArrayBuffer/Blob/binary channel in `react-native-webview` 14.0.1 — its `dependencies` are only `invariant` + `escape-string-regexp`, and messaging is implemented as base64/string over the JS bridge. Also relevant from the same guide: `injectedJavaScriptObject` is JSON-encoded (`ReactNativeWebView.injectedObjectJson()` returns a *string*).

**Impact on AD-27.** AD-27 says "обмен — только Yjs-апдейтами через postMessage" ("exchange — only via Yjs updates through postMessage"). Yjs updates are `Uint8Array`. They therefore cannot cross the bridge as bytes; they must be base64-encoded (+33% size) or hex (+100%), or split into many string messages. Combined with the inherited AD-5 frame limits (1 MiB frame / 900 KiB update), base64 pushes the effective ceiling on a 1 MiB frame down to ~768 KiB of update bytes, and one Yjs update that fits the limit before encoding can exceed it after encoding. This is a real constraint the spine does not state. **Severity: HIGH** — it is a load-bearing assumption in AD-27 and the synchronization path (R7), not a cosmetic detail.

Nothing in the spine is *false* about postMessage existing — postMessage does exist — but the implied "binary Yjs updates over postMessage" does not exist as a capability. Encoding must be part of the design (protocol/ codec, AD-42), and the frame-size math in AD-5 must be restated in base64 terms.

---

## 5. Task 5b — `expo-sqlite`: WAL and synchronous API

**CONFIRMED for both** (source: https://docs.expo.dev/versions/latest/sdk/sqlite.md, package `expo-sqlite@58.0.15`).

- **WAL: supported.** The docs' basic example opens with `PRAGMA journal_mode = WAL;`, and a dedicated section states: `await db.execAsync('PRAGMA journal_mode = WAL')` with the tip *"Enable WAL journal mode when you create a new database to improve performance in general."* AD-25's "one SQLite file in WAL mode" is implementable.
- **Synchronous API: exists.** Documented sync surface: `SQLite.openDatabaseSync()`, `db.prepareSync()`, `statement.executeSync()`, `executeSync().getAllSync()/getFirstSync()/resetSync()`, `db.runSync`, `db.execSync`, plus tagged-template `sql\`\``.allSync()/.firstSync()/.eachSync()/.valuesSync()`, and `backupDatabaseSync`/`getFirstSync`. Docs explicitly warn: *"Running heavy tasks with this function can block the JavaScript thread and affect performance."*

**However — a capability nuance that bites AD-25 (MEDIUM).** The docs state that with `withTransactionAsync()`: *"any query that runs while the transaction is active will be included in the transaction. This includes query statements that are outside of the scope function"*, with a worked example where an unrelated `UPDATE` gets swallowed by the open transaction. `withExclusiveTransactionAsync()` fixes that but *"runs on a new database connection, so connection settings made on your original database, such as `PRAGMA foreign_keys = ON`, do not apply inside it."*

AD-25 says "a write touching more than one table goes in one transaction" and AD-30 says "page and `nextCursor` are applied in one transaction". With the async API, a concurrent `execAsync` from another coroutine can silently join the transaction — and after a WebView reload / sync pump overlap, that is exactly the "partially applied page" AD-30 forbids. The spine must name which transaction primitive it means (`withExclusiveTransactionAsync` + explicit PRAGMA re-application, or a single-writer queue over the sync API). As written, "one transaction" is under-specified against a documented footgun.

**Bonus, unverified:** WAL on the web build (wa-sqlite/WASM) is not claimed anywhere in the docs page read; the spine only targets iOS/Android, so this is informational only.

---

## 6. Task 4 / 6 — Findings against the spine

### F-1 — HIGH — `ulid@3.0.2` cannot generate IDs on device without a crypto polyfill the Stack does not list

`ulid@3.0.2`'s `detectPRNG()` (source: https://raw.githubusercontent.com/ulid/javascript/master/source/ulid.ts) resolves a PRNG from `globalThis.crypto` / `window.crypto` / `msCrypto` / `node:crypto` and, if none exposes `getRandomValues` or `randomBytes`, **throws** `ULIDError(PRNGDetectFailure, "Failed to find a reliable PRNG")`. It is called on every `ulid()` and `monotonicFactory()` invocation unless a PRNG is injected.

React Native 0.88.1 does **not** install a `crypto` global. Verified by reading the initialization chain at tag `v0.88.1`:
- https://raw.githubusercontent.com/facebook/react-native/v0.88.1/packages/react-native/Libraries/Core/InitializeCore.js → `require('../../src/setup-env')`
- https://raw.githubusercontent.com/facebook/react-native/v0.88.1/packages/react-native/src/setup-env.js → `setUpDefaultReactNativeEnvironment()`
- https://raw.githubusercontent.com/facebook/react-native/v0.88.1/packages/react-native/src/private/setup/setUpDefaultReactNativeEnvironment.js → requires `setUpGlobals`, `setUpDOM`, `setUpPerformance`, `polyfillPromise`, `setUpTimers`, `setUpErrorHandling`, `setUpRegeneratorRuntime`, `setUpXHR`, `setUpAlert`, `setUpNavigator`, `setUpBatchedBridge`, `setUpSegmentFetcher`, `setUpIntersectionObserver`, `setUpMutationObserver`, `setUpResizeObserver` — **no `setUpCrypto`.**
- https://raw.githubusercontent.com/facebook/react-native/v0.88.1/packages/react-native/Libraries/Core/setUpGlobals.js only defines `window`, `self`, `process` — no `crypto`.

So on Hermes, `ulid()` throws unless something installs `crypto.getRandomValues` (e.g. `react-native-get-random-values`, `expo-crypto`'s `getRandomValues`, or passing an explicit PRNG into `ulid(seedTime, prng)`). The spine's Stack does not include any such package, and AD-24/AD-28/AD-29 depend on device-generated ULIDs for offline creation ("ID генерируется на устройстве для всего, что создаётся офлайн"). **Either add the polyfill/`expo-crypto` to the Stack, or pin a ULID implementation with an injectable PRNG and inject one.** This directly threatens R8 (offline creation).

### F-2 — HIGH — `postMessage` is string-only; "Yjs updates over postMessage" needs an encoding decision

See §4. AD-27 and AD-42 assume binary Yjs updates cross the WebView bridge. They cannot be passed as bytes. The spine must state the encoding (base64 recommended), account for the +33% in the AD-5 limits, and own the encode/decode in `protocol/` (AD-42 already forbids RN imports there, so this fits, but the codec must include the bridge codec, not just the `notespaces-yjs-v1` envelope).

### F-3 — MEDIUM — Stack omits three *required* (non-optional) peers of `expo-router@58.0.30`

From https://registry.npmjs.org/expo-router/latest:

```json
"peerDependencies": {
  "expo": "*", "react": "*", "react-dom": "*", "react-native": "*", "react-native-web": "*",
  "expo-linking": "^58.0.16", "expo-constants": "^58.0.15", "@expo/log-box": "^58.0.15",
  "@expo/metro-runtime": "^58.0.17", "expo-symbols": "^58.0.4", "@expo/ui": "^58.0.27",
  "react-native-screens": "^4.30.1 || ^5.0.0-alpha.3",
  "react-native-safe-area-context": ">= 5.4.0",
  "react-native-worklets": "*", "react-native-reanimated": "*",
  "react-server-dom-webpack": "...", "react-native-gesture-handler": "*",
  "@testing-library/react-native": ">= 14.0.0"
},
"peerDependenciesMeta": { /* optional: @expo/ui, react-dom, expo-symbols, react-native-web, react-native-worklets, react-native-reanimated, react-server-dom-webpack, react-native-gesture-handler, @testing-library/react-native */ }
```

`expo-linking`, `react-native-screens` and `react-native-safe-area-context` are **not** in `peerDependenciesMeta` → required. None of the three appears in the spine's Stack, and none is a dependency of `expo` (checked expo@58.0.23's dependency list: `expo-constants` ✅, `@expo/log-box` ✅, `@expo/metro-runtime` comes via expo-router's own deps ✅ — but `expo-linking` is absent everywhere). A clean install of the Stack as written cannot satisfy `expo-router@58.0.30`.

### F-4 — MEDIUM — TypeScript 7.0.2 is the native Go port; its npm root export is not the classic compiler API

TypeScript 7.0.2 is real and is `latest` (announced 2026-07-08 as "a 10x faster native port of TypeScript", https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/). But the package metadata shows a changed surface — https://registry.npmjs.org/typescript/latest:

```json
"bin": { "tsc": "bin/tsc" },
"exports": {
  ".": "./lib/version.cjs",
  "./unstable/ast": "./dist/ast/index.js",
  "./unstable/ast/*": "./dist/ast/*.js",
  "./unstable/sync": "./dist/api/sync/api.js",
  "./unstable/async": "./dist/api/async/api.js",
  "./unstable/fs": "./dist/api/fs.js",
  "./unstable/proto": "./dist/api/proto.js"
}
```

`import ts from 'typescript'` therefore resolves to `lib/version.cjs`, and the programmatic API lives only under `./unstable/*`. Consequence for this spine: `tsc` type-checking is fine, but tooling that consumes the classic compiler API — `ts-jest`, typescript-eslint parsers, `api-extractor`, dts-bundling Vite plugins — is not covered by this pin, and the spine also says types come from `contracts/generated/openapi.d.ts` (bare `tsc` handles that, so the core path is fine). **Verify the actual toolchain before committing; the spine should record TS 7's API status.** Not a false claim — a silent-risk claim. (Direct consumer verification of the `unstable` API shape was not possible from metadata alone; the `exports` map above is the evidence, so treat the *impact* as strongly indicated rather than proven.)

### F-5 — MEDIUM — "one transaction" (AD-25/AD-30) collides with a documented `expo-sqlite` behaviour

See §5: `withTransactionAsync()` admits outside queries into the open transaction; `withExclusiveTransactionAsync()` uses a *new connection* where PRAGMAs (`foreign_keys`) do not apply. Name the primitive.

### F-6 — LOW — Pin/precision issues

- **React 19.3.0 vs 19.3.1.** 19.3.0 exists (`https://registry.npmjs.org/react/19.3.0`) and matches `expo@58.0.23`'s `devDependencies`, but 19.3.1 is now `latest`. Exact-pinning React *below* the version Expo tests against is defensible; pinning it *at* 19.3.0 while the rest of the Stack is "== latest" is inconsistent. Whichever policy wins, it should be explicit.
- **`node` is not a dependency.** "Node.js (тесты, сборка редактора) 24.x" is a runtime, not a package; `npm i node` installs an unrelated wrapper (currently `27.0.0-alpha.0.0.0`). `expo@58.0.23` `engines.node` is `"^22.13.0 || ^24.3.0 || ^26.0.0 || >=27.0.0"` → "24.x" must be read as **≥24.3.0**; `vitest@5.1.0` `engines.node` is `"^22.12.0 || ^24.0.0 || >=26.0.0"`. Neither is violated by "24.x", but the floor should be stated as 24.3+.
- **`vite` is unversioned but required.** `vitest@5.1.0` has a **non-optional** `peerDependencies: { "vite": "^6.4.0 || ^7.0.0 || ^8.0.0" }`. The structural seed says `editor-web/` is built with Vite (AD-43), yet the Stack lists Vitest and not Vite. Pin Vite and confirm it lands in that range, or the editor build and the test runner will need two different Vite majors.
- **Naming.** Registry names are `@sentry/react-native` (scoped), `ulid`, `expo`, `typescript`, `zod`, `yjs`. Human labels in the Stack ("Sentry React Native", "ULID", "Expo SDK") are readable but are not installable strings; that is fine for a spine as long as `package.json` uses the real names.

### F-7 — INFO — claims that are correct and worth keeping

- Expo 58 ↔ RN 0.88.x ↔ React 19.3.x pairing: **verified** from `devDependencies` on both sides (§2).
- `expo-sqlite` WAL + sync API: **verified** from docs (§5).
- `y-prosemirror` / `yjs` / `y-protocols` / `lib0` / ProseMirror family: **mutually compatible** per peer ranges, single `lib0` copy (§3).
- `y-protocols@1.0.7` really does ship `sync`, `awareness` and `auth` subpath exports (per its `exports` map), so AD-42's "lib0 varUint frameType, sync-v1, awareness-v1" plan is buildable on it; `DURABLE_STATE_VECTOR` and `ERROR` are *not* y-protocols symbols and must be defined in `protocol/` as AD-42 says. No contradiction — just confirm nobody expects them from `y-protocols`.
- Every pinned version equals the registry's current `latest` (except React 19.3.0 → 19.3.1, and `expo`/`expo-sqlite`'s own docs matching the pins). This is unusually clean for a spine and should be treated as a snapshot with an expiry date, not a permanent truth.

---

## 7. Ranked summary

| # | Severity | Finding | Affect |
| --- | --- | --- | --- |
| F-1 | **HIGH** | `ulid@3.0.2` throws `PRNGDetectFailure` under Hermes; RN 0.88.1 installs no `crypto` global; no polyfill in Stack | AD-24/28/29, R8 (offline creation) |
| F-2 | **HIGH** | `react-native-webview` `postMessage`/`injectJavaScript` are string-only; binary Yjs updates need base64 (+33%) and chunking vs AD-5's 1 MiB frame | AD-27, AD-42, R7 |
| F-3 | MEDIUM | Required peers `expo-linking`, `react-native-screens`, `react-native-safe-area-context` absent from Stack | install/CI of `expo-router@58.0.30` |
| F-4 | MEDIUM | TS 7.0.2 root export is `lib/version.cjs`; classic compiler API only under `./unstable/*` — tooling risk | build/test toolchain |
| F-5 | MEDIUM | `withTransactionAsync` admits outside queries; `withExclusiveTransactionAsync` drops connection PRAGMAs | AD-25, AD-30 |
| F-6 | LOW | React 19.3.0 vs 19.3.1; Node floor ≥24.3; `vite` required by Vitest but unlisted; display names vs real package names | hygiene |

**Nothing in the Stack table is fabricated, misnamed beyond recognition, deprecated, or version-drifted.** The failures are in *capability characterisation* (F-1, F-2, F-5) and *dependency completeness* (F-3, F-6), not in the version numbers.

---

## 8. Reproduction log (URLs fetched)

```
https://registry.npmjs.org/expo/latest
https://registry.npmjs.org/react-native/latest
https://registry.npmjs.org/react/latest
https://registry.npmjs.org/react/19.3.0
https://registry.npmjs.org/expo-router/latest
https://registry.npmjs.org/expo-sqlite/latest
https://registry.npmjs.org/expo-secure-store/latest
https://registry.npmjs.org/react-native-webview/latest
https://registry.npmjs.org/yjs/latest
https://registry.npmjs.org/y-protocols/latest
https://registry.npmjs.org/lib0/latest
https://registry.npmjs.org/y-prosemirror/latest
https://registry.npmjs.org/prosemirror-model/latest
https://registry.npmjs.org/prosemirror-view/latest
https://registry.npmjs.org/prosemirror-state/latest
https://registry.npmjs.org/ulid/latest
https://registry.npmjs.org/zod/latest
https://registry.npmjs.org/@sentry/react-native/latest
https://registry.npmjs.org/vitest/latest
https://registry.npmjs.org/typescript/latest
https://registry.npmjs.org/node/latest
https://registry.npmjs.org/expo/58.0.23
https://docs.expo.dev/versions/latest/sdk/sqlite.md
https://docs.expo.dev/versions/latest/sdk/webview.md
https://raw.githubusercontent.com/react-native-webview/react-native-webview/master/docs/Guide.md
https://raw.githubusercontent.com/ulid/javascript/master/source/ulid.ts
https://raw.githubusercontent.com/facebook/react-native/v0.88.1/packages/react-native/Libraries/Core/InitializeCore.js
https://raw.githubusercontent.com/facebook/react-native/v0.88.1/packages/react-native/src/setup-env.js
https://raw.githubusercontent.com/facebook/react-native/v0.88.1/packages/react-native/src/private/setup/setUpDefaultReactNativeEnvironment.js
https://raw.githubusercontent.com/facebook/react-native/v0.88.1/packages/react-native/Libraries/Core/setUpGlobals.js
https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/
```
