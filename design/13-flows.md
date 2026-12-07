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
  App->>Server: POST /v1/auth/email/start {email}
  Server->>DB: find_sign_in_user(email) · rate-limit check · insert auth_code (hash)
  Server-->>Mail: send code (River job, retried)
  Server-->>App: 202 (same answer for unknown emails)
  App->>Server: POST /v1/auth/email/verify {email, code}
  Server->>DB: check hash, expiry, attempts · mark used · insert auth_session (token hash)
  Server-->>App: 200 {token, user, tenant}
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
  S->>DB: T1: lock session · insert event seq=n · take lease for n
  S-->>App: 201 {position: pending}
  App->>S2: GET /v1/sessions/{id}/stream (Last-Event-ID)
  S2->>DB: LISTEN session_{id}
  loop tool use
    S->>C: messages (cached prefix + new events), tools
    C-->>S: tool_use (search_manual / read_pages / …)
    S->>DB: run tool (RLS-scoped)
    S->>DB: NOTIFY progress
    DB-->>S2: progress
    S2-->>App: event: progress
  end
  C-->>S: structured step card
  S->>S: domain.ValidateCard + safety rules
  S->>DB: T2: lease still n? insert step_card, clear lease, update state · NOTIFY card
  DB-->>S2: card
  S2-->>App: event: card
```

If S dies after T1, the lease expires; `sweep_pending_steps` re-runs generation for
seq n on any instance (07 §Interrupted operations).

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
  Lead->>Server: POST /v1/uploads {kind: manual}
  Server-->>Lead: {key, put_url}
  Lead->>R2: PUT PDF
  Lead->>Server: POST /v1/documents {id, key, models}
  Server->>DB: T4: insert document (or link existing sha256) + enqueue ingest_document
  W->>DB: claim ingest_document · create pages (pending) · enqueue process_page × N
  par per page
    W->>R2: render PNG, store
    W->>H: transcribe (if no text layer), classify, extract
    W->>DB: T5: page done + fault codes + parts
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
  Tech->>App: reading, photo, close-out (no signal)
  App->>Q: enqueue mutations with client ids (ordered)
  App-->>Tech: "Offline: 3 changes waiting"
  Note over App: signal returns
  App->>Server: PUT photo to presigned URL
  App->>Server: POST /v1/sync {mutations[1..3]}
  Server-->>App: per-item results
  App->>Q: delete 2xx items · move 4xx to "Needs attention"
  App-->>Tech: "All changes saved" or the attention list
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
  Server-->>App: 201 fix record (+ FSM summary text)
  Note over W: daily label_outcomes
  W->>DB: fix records at 30 / 90 days · later jobs on same asset
  W->>H: related? (symptom, cause, action vs later fault)
  W->>DB: T6: callbacks + outcome (unless lead override)
```
