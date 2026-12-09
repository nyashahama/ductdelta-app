# 17 Mobile client, offline SQLite and design system (`apps/mobile`)

The field app is built with **Expo (React Native, TypeScript)** under `apps/mobile/`,
following Continuous Native Generation (CNG — never hand-editing `ios/` or `android/`)
and `apps/mobile/AGENTS.md`. All API types and runtime validation schemas are derived
from [openapi.yaml](openapi.yaml) (`zod`).

## 1. Navigation tree (`apps/mobile/src/app/`)

```text
src/app/
├── _layout.tsx                  Root providers (QueryClient, SQLite, SyncEngine, AuthGate)
├── (auth)/
│   └── sign-in.tsx              Email → 6-digit code (SMS/email autofill supported)
├── (tabs)/
│   ├── _layout.tsx              3 tabs: Jobs, Library, Me (48 dp+ targets)
│   ├── jobs.tsx                 Assigned open jobs first; "+ New job"; sync banner
│   ├── library.tsx              Search manuals + model filter + cached offline pages
│   └── me.tsx                   User/tenant info, sync queue & "Needs attention", devices, version, sign out
├── job/
│   ├── [id].tsx                 Job detail: asset card, history link, primary CTA, close without session
│   ├── [id]/identify.tsx        Nameplate camera frame → review/edit fields → confirm asset
│   └── [id]/close.tsx           Close without session (UC18)
├── session/
│   ├── [id].tsx                 Active step card + collapsible history + hold-to-talk + camera
│   └── [id]/close.tsx           Conclusion & fix-record close-out (UC7) + FSM summary copy
├── asset/
│   └── [id].tsx                 Asset detail + service history newest first (UC17)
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

## 3. On-device SQLite schema (`src/offline/db.ts`)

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

CREATE TABLE cached_pages (
  id                 TEXT PRIMARY KEY,
  document_id        TEXT NOT NULL,
  equipment_model_id TEXT NOT NULL,
  document_title     TEXT NOT NULL,
  number             INTEGER NOT NULL,
  kind               TEXT NOT NULL,
  text               TEXT NOT NULL,
  warnings_json      TEXT NOT NULL,
  local_image_uri    TEXT,                 -- file:// path in cacheDirectory/pages/<id>.png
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

CREATE TABLE sync_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
```

**Storage & RAM budget (reference ≤ 3 GB RAM Android device):**
- Cached manual page images capped at **250 MB** (`SUM(image_bytes)`). After each
  prefetch (`GET /v1/library/prefetch`), evict least-recently-accessed `cached_pages`
  files not belonging to currently open assigned jobs until under 250 MB.
- `FlatList` / `FlashList` used for all lists (jobs, library search, session history,
  asset history) with `windowSize` tuned for low-RAM devices.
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
     and triggers sync immediately.
   - **Discard:** requires explicit confirmation modal ("Discard unsaved change? This
     cannot be undone."), deletes row + local attachment file.
   - **Show lead:** displays full payload, timestamp, and server conflict details (`current`)
     in a readable card so the lead can resolve it on site or in `/admin`.

## 5. SSE session streaming on mobile (`src/features/step-card/useSessionStream.ts`)

- Opens `GET /v1/sessions/{id}/stream` with `Authorization: Bearer` and `Last-Event-ID`
  (last received `seq`) whenever `position == 'pending'`.
- **Heartbeat watchdog:** if no event (including `heartbeat`) arrives for **45 s**, close
  and reconnect with exponential backoff (1 s → 2 s → 4 s → 8 s, max 15 s) sending the
  last `seq` in `Last-Event-ID`.
- **Foreground resume:** when app resumes from background on an active session, call
  `GET /v1/sessions/{id}` to reconcile any cards generated while backgrounded, then
  re-open the stream only if `position == 'pending'`.
- **"Stop waiting" (after 10 s):** detaches the stream cleanly and shows "Still working in
  background — pull to refresh or send a new answer".

## 6. Sunlight-readable design system (`src/ui/tokens.ts`)

Designed for direct outdoor rooftop sunlight and gloved hands (`03-quality.md`, `09-interaction.md`):

| Token | Value | Purpose & contrast |
|---|---|---|
| `bg.canvas` | `#FFFFFF` | High-luminance outdoor surface |
| `bg.surface` | `#F3F5F7` | Cards and history rows |
| `text.primary` | `#0B1220` | Primary text (**18.4:1** on `#FFFFFF`, exceeds 7:1) |
| `text.secondary` | `#334155` | Supporting metadata (**10.3:1** on `#FFFFFF`) |
| `action.primary` | `#0B5CAD` (text `#FFFFFF`, **7.1:1**) | Primary submit / confirm buttons |
| `safety.bg` / `safety.border` / `safety.text` | `#FFF3CD` / `#B45309` / `#451A03` (**12.8:1**) | Safety LOTO/PPE banner, always top of card |
| `danger.bg` / `danger.text` | `#FEE2E2` / `#7F1D1D` (**9.4:1**) | Prohibited bypass / high-severity alert / error |
| `unverified.bg` / `unverified.border` / `unverified.text` | `#FEF3C7` / `#D97706` / `#78350F` (**8.9:1**) | Unverified citation chip & no-manual warning |
| `verified.bg` / `verified.text` | `#DCFCE7` / `#14532D` (**9.1:1**) | Verified manual / held-fix citation chip |
| `offline.bg` / `offline.text` | `#1E293B` / `#F8FAFC` (**14.2:1**) | Persistent offline / outbox status banner |
| `touch.minTarget` | `48` dp (`56` dp for primary step actions & hold-to-talk) | Gloved-hand usability |
| `font.body` / `font.reading` / `font.title` | `16` pt / `28` pt (tabular nums) / `20` pt | Respects OS dynamic text scaling (`allowFontScaling: true`, `maxFontSizeMultiplier: 1.5` on fixed chrome) |
| `radius.card` / `radius.button` | `12` dp / `10` dp | Clear visual boundaries without heavy shadows |
