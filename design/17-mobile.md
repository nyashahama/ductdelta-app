# 17 Mobile client, offline SQLite and design system (`apps/mobile`)

The field app is built with **Expo (React Native, TypeScript)** under `apps/mobile/`,
following Continuous Native Generation (CNG — never hand-editing `ios/` or `android/`)
and `apps/mobile/AGENTS.md`. All API types and runtime validation schemas are derived
from [openapi.yaml](openapi.yaml) (`zod`).

## 1. Navigation tree (`apps/mobile/src/app/`)

```text
src/app/
├── _layout.tsx                  Providers (SafeArea, QueryClient, Session, Data, Toast) and a
│                                Stack whose Stack.Protected guards pick update, sign-in or the app
├── update.tsx                   Blocking 426 screen; links to EXPO_PUBLIC_UPDATE_URL when set
├── sign-in.tsx                  Email → 6-digit code (one-time-code autofill)
├── (tabs)/
│   ├── _layout.tsx              NativeTabs: Jobs, Library, Me; Me badge counts Needs attention
│   ├── index.tsx                Jobs: assigned open jobs first, "+ New job", sync banner
│   ├── library.tsx              Search with model filter; today's models; saved pages offline
│   └── me.tsx                   User/tenant, sync & "Needs attention", saved pages, devices, version, sign out
├── job/
│   ├── new.tsx                  Modal: reported fault (quick chips) → create, offline too
│   ├── [id]/index.tsx           Job: unit card, primary action by state, cancel while empty
│   ├── [id]/identify.tsx        Nameplate camera frame → review/edit fields → confirm asset
│   ├── [id]/start.tsx           Modal: confirm the symptom, then start the diagnosis
│   └── [id]/close.tsx           Close without session (UC18)
├── session/
│   ├── [id]/index.tsx           Step card, answer sheets, history, hold-to-talk, photo, notes
│   └── [id]/close.tsx           Conclusion & fix-record close-out (UC7) + FSM summary copy
├── fix/
│   └── [id].tsx                 Fix record with "Copy for FSM"
├── asset/
│   └── [id].tsx                 Unit detail + service history newest first (UC17)
├── page/
│   └── [id].tsx                 Pinch-zoomable citation/manual page viewer + warnings
└── sync/
    └── attention.tsx            "Needs attention" rejected offline mutations
```

## 2. Authentication, headers and Expo configuration

- **Token storage:** bearer token stored exclusively in OS hardware-backed keystore via
  `expo-secure-store` (never `AsyncStorage`, never SQLite). On `401 unauthenticated` or
  sign-out, wipe `SecureStore`, clear TanStack Query memory cache, and wipe tenant rows
  from local SQLite so a shared device cannot leak data between users.
- **Standard headers on every API call:** `Authorization: Bearer <token>`,
  `X-App-Version: <semver from expo-constants>`, `X-Request-ID: <uuidv7>`, and
  `Idempotency-Key: <uuidv7>` on all non-entity mutating actions (`cancel`, `reopen`,
  `close`, `review`, `PATCH`).
- **426 Upgrade Required:** global interceptor opens a blocking update screen linking to
  the App Store / Play Store listing; local unsynced outbox items are preserved untouched
  across app updates.
- **Permissions (`app.json` config plugins):**
  - Camera (`expo-camera`): nameplate & equipment photos.
  - Microphone (`expo-audio`): push-to-talk voice beside equipment.
  - Network state (`@react-native-community/netinfo` or `expo-network`): offline banner & sync trigger.
  - **Explicitly NOT requested:** location/GPS (`NSLocation*`, `ACCESS_FINE_LOCATION` omitted; `10-security.md`).
- **Build-time configuration (`src/config.ts`):** `EXPO_PUBLIC_API_URL` is the API origin
  for phone builds; the web build uses relative URLs, so it is served from the API's
  origin (the e2e harness proxies `/v1/` to the server).
  `EXPO_PUBLIC_UPDATE_URL` is the store listing the 426 screen opens; without it the
  screen asks the technician to update from their store.

## 3. On-device SQLite schema (`src/offline/database.ts`)

Opened via `expo-sqlite` with `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;`.
Schema versioned with `PRAGMA user_version` (forward-only migrations in `src/offline/migrations.ts`).

```sql
-- Ordered queue of mutations created offline (or during transient disconnect).
CREATE TABLE outbox_mutations (
  seq              INTEGER PRIMARY KEY AUTOINCREMENT,
  id               TEXT NOT NULL UNIQUE,   -- UUIDv7 mutation id
  resource_id      TEXT NOT NULL,          -- target entity id (used for 424 dependency skipping)
  method           TEXT NOT NULL CHECK (method IN ('POST', 'PATCH')),
  path             TEXT NOT NULL,          -- e.g. /v1/jobs, /v1/sessions/{id}/events
  if_match         TEXT,                   -- optional quoted version
  idempotency_key  TEXT,                   -- optional UUIDv7
  body_json        TEXT NOT NULL,          -- JSON body; local attachment placeholders replaced before sync
  status           TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'syncing', 'needs_attention')),
  attempts         INTEGER NOT NULL DEFAULT 0,
  last_status_code INTEGER,
  last_error       TEXT,
  server_current   TEXT,                   -- JSON of server's current record on 409/412
  created_at       TEXT NOT NULL           -- RFC 3339 UTC
);

-- Local photo/audio files awaiting presigned R2 upload before their mutation replays.
CREATE TABLE local_attachments (
  local_ref      TEXT PRIMARY KEY,         -- e.g. "local://<uuidv7>" referenced inside outbox_mutations.body_json
  mutation_id    TEXT NOT NULL REFERENCES outbox_mutations (id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('photo', 'audio')),
  content_type   TEXT NOT NULL,
  local_uri      TEXT NOT NULL,            -- file:// path in documentDirectory/pending/
  bytes          INTEGER NOT NULL,
  uploaded_key   TEXT,                     -- populated after POST /v1/uploads + PUT to R2 succeeds
  created_at     TEXT NOT NULL
);
CREATE INDEX local_attachments_mutation ON local_attachments (mutation_id);

-- Offline read cache for assigned jobs, their assets, and pre-fetched manual pages.
CREATE TABLE cached_jobs (
  id             TEXT PRIMARY KEY,
  payload_json   TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

CREATE TABLE cached_assets (
  id             TEXT PRIMARY KEY,
  payload_json   TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

-- The last session state seen, so a step card and its history open without signal.
CREATE TABLE cached_sessions (
  id             TEXT PRIMARY KEY,
  payload_json   TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

CREATE TABLE cached_pages (
  id                 TEXT PRIMARY KEY,
  document_id        TEXT NOT NULL,
  equipment_model_id TEXT NOT NULL,
  document_title     TEXT NOT NULL,
  number             INTEGER NOT NULL,
  kind               TEXT NOT NULL,
  text               TEXT NOT NULL,
  warnings_json      TEXT NOT NULL,
  local_image_uri    TEXT,                 -- file:// path in Paths.cache/pages/<id>.png
  image_bytes        INTEGER NOT NULL DEFAULT 0,
  last_accessed_at   TEXT NOT NULL
);
CREATE INDEX cached_pages_model ON cached_pages (equipment_model_id);
CREATE INDEX cached_pages_lru   ON cached_pages (last_accessed_at ASC);

CREATE TABLE cached_fault_codes (
  id                 TEXT PRIMARY KEY,
  equipment_model_id TEXT NOT NULL,
  code               TEXT NOT NULL,
  meaning            TEXT NOT NULL,
  probable_causes_json TEXT NOT NULL,
  page_id            TEXT NOT NULL,
  document_title     TEXT NOT NULL,
  page_number        INTEGER NOT NULL
);
CREATE INDEX cached_fc_lookup ON cached_fault_codes (equipment_model_id, code);

-- A saved page or fault-code citation can belong to multiple equipment models.
CREATE TABLE cached_model_pages (
  equipment_model_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  PRIMARY KEY (equipment_model_id, page_id)
);

CREATE TABLE sync_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
```

**Storage & RAM budget (reference ≤ 3 GB RAM Android device):**
- Cached manual page images capped at **250 MB** (`SUM(image_bytes)`). After each
  prefetch (`GET /v1/library/prefetch`), download missing page images, then evict
  least-recently-accessed `cached_pages` images (ties by `id`) not belonging to currently
  open assigned jobs until under 250 MB. The web build keeps page text only.
- Lists that can grow without bound (jobs, unit service history) use `FlatList` with
  `windowSize` 7 for low-RAM devices. Library search (the API returns at most 20 hits)
  and a session's step history, which stays short in practice, render in a `ScrollView`.
- Photos compressed on capture to max 2048 px long edge (JPEG quality 0.85, ≤ 3 MB typical)
  before saving to `documentDirectory/pending/`.

## 4. Offline sync engine state machine (`src/offline/sync.ts`)

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> UploadingBlobs: online + pending mutations > 0
  UploadingBlobs --> ReplayingBatch: all local_attachments uploaded
  UploadingBlobs --> Backoff: network or 5xx error
  ReplayingBatch --> Reconciling: 200 per-item results
  ReplayingBatch --> Backoff: network or 5xx error
  Reconciling --> Idle: queue empty or only needs_attention
  Reconciling --> UploadingBlobs: more pending batches remain
  Backoff --> UploadingBlobs: timer expires or connectivity restored
```

**Exact rules:**
1. **Triggers:** network transitions offline → online, app returns to foreground, new
   mutation enqueued while online, or user taps "Sync now". Single-flight lock prevents
   overlapping sync runs.
2. **Attachment phase:** for each `local_attachments` row where `uploaded_key IS NULL`
   belonging to the next batch of up to 25 `pending` mutations:
   - `POST /v1/uploads {kind, content_type, bytes}` → `PUT` file directly to R2 with
     `required_headers` (120 s timeout) → save `uploaded_key` in SQLite → replace
     `local_ref` inside `outbox_mutations.body_json` with `uploaded_key` in a single
     SQLite transaction.
3. **Batch replay phase:** send up to 25 `pending` mutations in `seq` order to
   `POST /v1/sync`. When a mutation can generate a card and the batch has a later
   write to the same diagnostic session, the server commits the batch's successful
   items together before generating the next card. It uses a savepoint for each
   item. The batch follows the 15-second mutation deadline. If it rolls back,
   retry with the same IDs. The previous committed card stays available during
   replay. Other batches commit each successful item as it runs.
   Keep pending observations for one card in the same request when they and any
   intervening mutations fit within 25 items. If the limit would split that group,
   send the preceding items first. The server can publish the next card after an
   acknowledged request. A later request for an older card follows the usual
   conflict rules.

   The server allows 14 seconds for replay and upload verification within the
   mobile mutation deadline. If a mutation needs a photo or audio check, it releases
   its database transaction before reading the file. The check can finish after
   the caller disconnects. A successful check stores the original SHA-256 in
   PostgreSQL. The event or asset references the file only when its own write
   commits. After a timeout, send the same IDs and upload key.

   Each server can verify two uploads at once for up to 120 seconds each.
   Concurrent requests from the same technician on that server share a check.
   The server can keep up to 256 recent results for five minutes. A rejected
   file returns its validation error, and a dependent item receives 424.
   If the bytes have yet to arrive, retrying after the PUT checks storage again.
4. **Per-item result handling:**
   - `2xx`: delete `outbox_mutations` row (cascading `local_attachments`), delete local
     temp file from `documentDirectory/pending/`, update TanStack Query cache with the
     returned authoritative server object.
   - `4xx` or `424 dependency_failed`: mark `status = 'needs_attention'`, store
     `last_status_code`, `last_error`, and `problem.current` (if present); increment badge
     on the sync banner. Never silently drop.
   - `5xx` or network timeout: reset `status = 'pending'`, increment `attempts`, enter
     `Backoff` (`min(2^attempts, 60)` seconds with ±20% jitter).
   - The server records audio before calling the transcription provider. A
     `503` can mean the check is still running or the provider failed. Retry
     with the same event ID. A grouped response can acknowledge the other
     committed items while returning `503` for audio. If that session can
     no longer transcribe the clip, its receipt includes
     `transcript_status: unavailable`. A completed transcript stays available
     for replay after the original audio is purged.
5. **"Needs attention" actions (`src/app/sync/attention.tsx`):**
   - **Retry:** resets `status = 'pending'` (and for dependent `424` items resets them too)
     and triggers sync immediately. Not offered for `409`/`412`: the same `If-Match`
     would conflict again, so a conflict is shown to the lead or discarded.
   - **Discard:** requires explicit confirmation modal ("Discard unsaved change? This
     cannot be undone."), deletes row + local attachment file.
   - **Show lead:** displays full payload, timestamp, and server conflict details (`current`)
     in a readable card so the lead can resolve it on site or in `/admin`. Fields are
     labelled in words; identifiers, versions and blank values are omitted, times are
     formatted, and the server's message is shown without its machine code.

## 5. SSE session streaming on mobile (`src/features/session/useSessionLive.ts`)

- Opens `GET /v1/sessions/{id}/stream` with `Authorization: Bearer` and `Last-Event-ID`
  (last received `seq`) whenever `position == 'pending'`.
- **Heartbeat watchdog:** if no event (including `heartbeat`) arrives for **45 s**, close
  and reconnect with exponential backoff (1 s → 2 s → 4 s → 8 s, max 15 s) sending the
  last `seq` in `Last-Event-ID`.
- **Foreground resume:** when app resumes from background on an active session, call
  `GET /v1/sessions/{id}` to reconcile any cards generated while backgrounded, then
  re-open the stream only if `position == 'pending'`.
- **"Stop waiting" (after 10 s):** detaches the stream cleanly and shows "Still working in
  the background. Pull down to refresh, or add a note or photo from the menu." Pull to
  refresh reattaches and fetches the session; a card that arrived meanwhile replaces the
  notice.

## 6. Sunlight-readable design system (`src/ui/tokens.ts`)

Designed for direct outdoor rooftop sunlight and gloved hands (`03-quality.md`, `09-interaction.md`):

| Token | Value | Purpose & contrast |
|---|---|---|
| `bg.canvas` / `bg.surface` / `bg.sunken` | `#FFFFFF` / `#F3F6F4` / `#E9EFEB` | Outdoor surface; cards and rows; the desk behind manual pages |
| `text.primary` | `#14201A` | Primary text (**16.8:1** on `#FFFFFF`) |
| `text.secondary` / `text.muted` | `#34453B` / `#3F5147` | Supporting text (**10.2:1**); metadata (**8.5:1**, **7.8:1** on `bg.surface`) |
| `action.primary` | `#214939` (text `#FFFFFF`, **10.1:1**) | Primary buttons; the workspace green, so field and office read as one product |
| `action.secondaryBg` / `action.onSecondary` | `#E0EEE5` / `#0E2A1F` (**12.8:1**) | Secondary buttons, chips, the active tab |
| `safety.bg` / `safety.border` / `safety.text` | `#FFF3CD` / `#B45309` / `#451A03` (**13.5:1**) | Safety LOTO/PPE banner, always top of card (step and conclusion) |
| `danger.bg` / `danger.text` / `danger.solid` | `#FEE2E2` / `#7F1D1D` (**8.2:1**) / `#9F1D17` (white **7.9:1**) | Errors, Needs attention, destructive buttons, badges |
| `unverified.bg` / `unverified.border` / `unverified.text` | `#FEF3C7` / `#D97706` / `#78350F` (**8.1:1**) | Unverified citation chip & no-manual warning |
| `verified.bg` / `verified.text` | `#DCFCE7` / `#14532D` (**8.3:1**) | Verified manual / held-fix citation chip, conclusion card |
| `offline.bg` / `offline.text` | `#13201A` / `#F8FAFC` (**16.1:1**) | Offline banner, toasts, "Waiting to send" tags |
| `info.bg` / `info.text` | `#F2F8F4` / `#0E2A1F` (**14.2:1**) | Informational banners |
| `touch.min` / `touch.primary` / `touch.key` / `touch.shutter` | `48` / `56` / `64` / `76` dp | Gloved-hand targets: controls, primary actions, keypad keys, camera shutter |
| `type.body` / `type.reading` / `type.title1` | `17` pt / `28` pt tabular / `28` pt | Respects OS text scaling; fixed chrome stops at `1.5×` (`chromeScale`) |
| `radius.card` / `radius.button` / `radius.sheet` | `14` / `12` / `24` dp | Clear boundaries with light shadows |

`tokens.test.ts` fails the build if any text pair drops below 7:1. Motion uses
Reanimated with `ReduceMotion.System`, so it stops when the OS asks.

### Field screens

Sign-in uses the system email and one-time-code fields. The address stays visible
beside Change email. The sixth digit submits the code. A connection failure keeps
the entered digits available for retry. A local phone review can prefill its synthetic
address with `EXPO_PUBLIC_PREVIEW_EMAIL`; authentication still uses the ordinary API.

Jobs groups work by In progress, Open and Finished. Each job is one Material 3
list item. The reported fault leads, followed by the site and equipment when known.
The fault wraps. Finished jobs show Closed or Cancelled, and the timestamp describes
when the job opened. Diagnosis progress and pending sync remain on the affected row.
A labeled New job button stays above the tabs as the list scrolls. The app uses the
MIT-licensed [React Native Paper list and FAB](https://github.com/callstack/react-native-paper/tree/v5.15.5/src/components).
The sign-in photo is bundled for offline display and comes from the [marketing photo sources](../apps/site/src/assets/photos/SOURCES.md).

Manual results align fault codes and page numbers in the first column. Model filters
apply to both online and saved results. Opening a page offline uses its local image
or readable text, including when the online page was recently open. Safety notes use the full text column above
the step and the conclusion. On the active step, the technician sees what to do before
the assistant's likely cause. A source row includes the claim and opens its manual page
or past fix. Unconfirmed sources say so.

The reading editor starts blank. The unit selector sits beside the digits. Twelve
keys occupy four fixed rows of three, with at least 64 dp per key. The expected
value and an available range comparison stay beside the reading. Opening a source
and going back restores the unsubmitted digits, unit and confirmation for that step.
Only the Record button submits the reading.

## 7. Web verification build

`npx expo export --platform web` produces a single-page build that exercises the same
screens against a real server in Chromium. It is a verification target, not a product.

- One bundle: `expo-router` `asyncRoutes.web` is off, so every screen is in the first
  download and works offline after it loads, as on a phone.
- `expo-sqlite` runs as WebAssembly, which needs cross-origin isolation:
  `metro.config.js` sends `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: credentialless`, and a server hosting the build must too.
- The bearer token is kept in `localStorage` (`src/auth/credentials.web.ts`), page images are
  not saved for offline use, and hold-to-talk is hidden because browsers record WebM,
  which the API does not accept.
- Expo Router’s JavaScript tabs place Jobs, Library and Me at the bottom of the web viewport. Phone builds use native tabs.

## 8. How to verify

- `just mobile-check`: frozen install, `tsc --noEmit`, `expo lint` with no warnings, and
  the Jest suites (offline cache and outbox against SQLite, sync engine, SSE parsing,
  step model, units, formatting, OpenAPI contract).
- `just mobile-e2e`: exports the web build and runs `TestMobileFieldFlow`
  (`cmd/server/mobile_e2e_test.go`). It starts a disposable PostgreSQL 18 cluster and the
  real server with a scripted model provider and an in-memory object store, seeds one
  synthetic tenant, then `scripts/mobile-e2e.py` drives Chromium through a field day:
  sign in with an emailed code; identify a unit from a fake-camera nameplate; diagnose
  with a reading and a question to a conclusion; close out with the drafted fix record
  and copy the FSM summary; look up a fault code and zoom its page; read the unit's
  history; create a job and cancel another with no signal; settle the resulting conflict
  under Needs attention; check Me and sign out. Every screen is checked with axe
  (WCAG 2.2 A/AA), and any console or page error fails the run. It needs Chromium
  (`google-chrome` or `CHROME_BIN`), Playwright, Pillow, `AXE_CORE_JS` and `PG_BINDIR`;
  set `MOBILE_E2E_SHOTS` to keep a screenshot of each step and `MOBILE_E2E_WIDTH` /
  `MOBILE_E2E_HEIGHT` to choose the viewport. CI runs it on every pull
  request and keeps the screenshots as an artifact.
- Native builds are checked on devices with `npx expo run:ios` / `run:android`; the
  e2e run does not cover the camera, haptics, secure storage or hold-to-talk on phones.
