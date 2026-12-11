# 13 Workflows and sequences

## Today versus with DuctDelta

**Today (as observed in interviews; to be confirmed by ride-alongs, 01 §Baseline)**

```
Dispatch ─▶ Arrive ─▶ Read fault code ─▶ Search phone/OEM app for manual ─▶ Call senior tech
   │                                         (10–30 min, often wrong doc)      (waits for callback)
   ▼
Guess most likely part ─▶ Drive to supply house ─▶ Swap part ─▶ Unit runs? ─no─▶ Return visit
                                                        │yes
                                                        ▼
                                          Free-text job note in FSM ("replaced contactor")
                                          — no readings, no real cause, no link to outcome
```

**With DuctDelta**

```
Dispatch ─▶ Arrive ─▶ Photograph nameplate ─▶ Asset + manuals identified (seconds)
   ▼
Describe fault ─▶ Step cards: test → reading → next test (each cites the manual page)
   ▼
Conclusion with part number ─▶ Right part first time ─▶ Close-out: structured fix record
   ▼
30/90 days later: callback check labels the fix ─▶ held fixes rank first next time
```

## Sequences

### Sign in (UC1)

```mermaid
sequenceDiagram
  participant App
  participant Server
  participant DB as PostgreSQL
  participant Mail as Email provider
  App->>Server: POST /v1/auth/email/start {email, device_proof?}
  Server->>DB: find_sign_in_user(email) · rate-limit check · insert auth_code (hash)
  Server-->>Mail: send code (River job, retried)
  Server-->>App: 202 (same answer for unknown emails)
  App->>Server: POST /v1/auth/email/verify {email, code, device_proof?}
  Server->>DB: check hash, expiry, attempts · mark used · insert auth_session (token hash)
  Server-->>App: 200 {token, device_proof, user, tenant}
```

### Answer a step (UC6) — the core loop

```mermaid
sequenceDiagram
  participant App
  participant S as Server (instance 1)
  participant DB as PostgreSQL
  participant C as Claude
  participant S2 as Server (instance 2)
  App->>S: POST /v1/sessions/{id}/events {id, reading}
  S->>DB: T1: lock session · insert event seq=n · take lease (n, attempt)
  S-->>App: 201 {position: pending}
  App->>S2: GET /v1/sessions/{id}/stream (Last-Event-ID)
  S2->>DB: LISTEN session_{id} (first, before replay)
  S2->>DB: SELECT missed events WHERE seq > Last-Event-ID
  loop tool use (lease renewed every 20s)
    S->>C: messages (cached prefix + new events), tools
    C-->>S: tool_use (search_manual / read_pages / …)
    S->>DB: run tool (RLS-scoped)
    S->>DB: NOTIFY progress (thin envelope)
    DB-->>S2: progress
    S2-->>App: event: progress
  end
  C-->>S: structured step card
  S->>S: domain.ValidateCard + 6-stage safety pipeline
  S->>DB: T2: (n, attempt) matches? insert step_card, clear lease · NOTIFY {card, seq}
  DB-->>S2: {card, seq}
  S2->>DB: load stored step_card by seq
  S2-->>App: event: card
```

If S dies after T1, heartbeats stop and the lease expires in ≤ 60 s; `sweep_pending_steps`
(or the next stream connection) claims the session with a fresh `pending_step_attempt`
fencing token and re-runs generation for seq n on any instance (07 §Interrupted operations).

### Duplicate submit after a lost response (07 §Duplicates)

```mermaid
sequenceDiagram
  participant App
  participant Server
  participant DB as PostgreSQL
  App->>Server: POST …/events {id: E1, reading}
  Server->>DB: insert E1 (seq 8), lease
  Server--xApp: response lost (network)
  App->>Server: POST …/events {id: E1, reading} (retry, same id)
  Server->>DB: E1 exists, same payload hash
  Server-->>App: 200 {event: E1, position: card | pending}
  Note over Server: no second event, no second Claude call
```

### Nameplate identification (UC4)

```mermaid
sequenceDiagram
  participant Tech
  participant App
  participant Server
  participant R2 as Object store
  participant C as Claude
  participant DB as PostgreSQL
  Tech->>App: photograph unit nameplate
  App->>Server: POST /v1/uploads {kind: photo}
  Server-->>App: {key, put_url, required_headers}
  App->>R2: PUT photo directly
  App->>Server: POST /v1/assets/identify {photo_key, site_id}
  Server->>R2: fetch photo (EXIF location stripped)
  Server->>C: vision structured output (effort low)
  C-->>Server: {manufacturer, model, serial, refrigerant, voltage, confidence}
  Server->>DB: match equipment_models.model_pattern · check duplicate (manufacturer, serial)
  Server-->>App: 200 {fields, needs_confirmation, equipment_model, existing_asset}
  Tech->>App: review/edit fields and confirm
  App->>Server: POST /v1/assets {id, site_id, …} (or reuse existing_asset)
  Server-->>App: 201 Asset
```

### Manual ingestion (UC2)

```mermaid
sequenceDiagram
  participant Lead as Lead (web)
  participant Server
  participant R2 as Object store
  participant DB as PostgreSQL
  participant W as Worker
  participant H as Claude Haiku
  participant V as Voyage
  Lead->>Server: POST /v1/uploads {kind: manual, sha256}
  Server-->>Lead: {key, put_url, required_headers (x-amz-checksum-sha256)}
  Lead->>R2: PUT PDF (R2 verifies SHA-256)
  Lead->>Server: POST /v1/documents {id, key, title, kind, equipment_model_ids}
  Server->>DB: T4: active sha256 exists? link document_models (200) · else insert + enqueue ingest_document (201)
  W->>DB: claim ingest_document · create pages (pending) · enqueue process_page × N
  par per page
    W->>R2: render PNG to t/{tenant}/pages/{doc}/{n}.png
    W->>H: transcribe (if no text layer), classify, extract
    W->>DB: T5: page done + fault_codes + parts (keyed by document_id, page_id)
    W->>V: embed
    W->>DB: store embedding
  end
  W->>DB: finish_document: ready / ready_with_gaps
```

### Offline capture and sync (UC8)

```mermaid
sequenceDiagram
  participant Tech
  participant App
  participant Q as SQLite outbox
  participant Server
  participant R2 as Object store
  Tech->>App: reading, photo, close-out (no signal)
  App->>Q: store local photo + enqueue ordered mutations with client ids
  App-->>Tech: "Offline: 3 changes waiting"
  Note over App: signal returns
  App->>Server: POST /v1/uploads {kind: photo}
  Server-->>App: {key, put_url, required_headers}
  App->>R2: PUT photo directly to object store
  App->>Q: replace local photo ref with key
  App->>Server: POST /v1/sync {mutations[1..3]}
  Server-->>App: per-item results (2xx, 4xx, or 424 dependency_failed)
  App->>Q: delete 2xx items · move 4xx/424 to "Needs attention"
  App-->>Tech: "All changes saved" or the attention list
```

### Voice input and degraded fallback (UC6, R1)

```mermaid
sequenceDiagram
  participant Tech
  participant App
  participant R2 as Object store
  participant Server
  participant D as Deepgram
  participant DB as PostgreSQL
  Tech->>App: hold to talk beside running unit
  App->>Server: POST /v1/uploads {kind: audio}
  Server-->>App: {key, put_url, required_headers}
  App->>R2: PUT audio clip
  App->>Server: POST /v1/sessions/{id}/events {kind: audio, key, for_card_seq}
  Server->>DB: commit audio event and reference to verified clip
  Server->>DB: claim transcription after reading audio
  Server->>D: transcribe with HVAC/OEM keyword boost (30s timeout)
  opt mobile request reaches its deadline
    Server-->>App: 503 degraded · replay original event ID or type
  end
  alt Deepgram succeeds
    D-->>Server: transcript + confidence
    Server->>DB: insert one transcript · take step lease if awaited
    Server-->>App: 201 on original request or 200 on replay
  else Deepgram fails or times out
    Server->>DB: release claim and keep the original audio event
    Server-->>App: 503 {code: degraded, degraded_features: ["typed_input"]}
    App-->>Tech: "Voice unavailable — type your reading or note"
  end
```

### Close-out and outcome labelling (UC7, UC10)

```mermaid
sequenceDiagram
  participant App
  participant Server
  participant DB as PostgreSQL
  participant W as Worker
  participant H as Claude Haiku
  App->>Server: POST /v1/sessions/{id}/close {fix_record}
  Server->>DB: T3: fix record + parts + refrigerant · session closed · job closed · audit
  Server-->>App: 201 fix record (incl. fsm_summary text)
  Note over W: daily label_outcomes
  W->>DB: fix records at 30 / 90 days · later jobs on same asset
  W->>H: related? (symptom, cause, action vs later fault)
  W->>DB: T6: callbacks + outcome (unless lead override)
```
