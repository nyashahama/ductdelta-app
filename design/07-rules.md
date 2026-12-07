# 07 Rules and algorithms

## Where rules live

| Kind of rule | Lives in | Example |
|---|---|---|
| State transitions, validation, safety, card checks | `internal/domain` (pure functions, no I/O, exhaustively unit-tested) | `job.Close()`, `safety.Apply(card)`, `step.Validate(card, sources)` |
| Invariants the database can hold | Constraints in migrations | unique serial per tenant, one active session per job, `quantity > 0` |
| Tenant isolation | Postgres RLS (and the handler layer) | policy on every tenant table |
| Authorization | `internal/auth` policy table, checked in handlers | matrix in 10 |
| Orchestration (load, call domain, save, enqueue) | `internal/app` services | `sessions.Answer()` |
| Model behaviour | Prompts in `internal/brain/prompts`, always followed by domain validation | the server never trusts the model's output unchecked |

Handlers parse and authorize; they contain no business rules.

## State machines

```
Job:      open ──start session──▶ in_progress ──close──▶ closed
          open/in_progress (no session) ──close without session (UC18)──▶ closed
          open (no session) ──cancel──▶ cancelled
          closed ──lead reopens (audited)──▶ in_progress
Session:  active ──conclude card accepted──▶ concluded ──fix record confirmed──▶ closed
          active/concluded ──tech abandons, or 7 days idle──▶ abandoned
          concluded ──tech rejects conclusion, or corrects an answer──▶ active
Document: uploaded ──▶ processing ──▶ ready | ready_with_gaps | failed
          ready_with_gaps/failed ──retry──▶ processing
Fix outcome: pending ──labeller──▶ held | callback | unknown
             any ──lead override (audited, outcome_source=lead)──▶ any
```

Any other transition is rejected by the domain function with `ErrInvalidTransition`
(HTTP 409).

## What happens together (transactions)

| # | Operation | One transaction contains |
|---|---|---|
| T1 | Tech answers a step | Lock session row (`SELECT … FOR UPDATE`); insert event with `seq = next_seq`; `next_seq += 1`; set `pending_step_for_seq = seq`, `pending_step_lease_until = now() + 60s` |
| — | Brain generates the card | **No transaction is open** during Claude calls |
| T2 | Store the card | Lock session; if `pending_step_for_seq` still equals the answer's seq: insert the card event, clear the lease, update `state`; otherwise store the card as `superseded` (kept for analysis) and do nothing else |
| T3 | Close-out | Insert fix record, parts, refrigerant; session → closed; job → closed; audit entry |
| T4 | Upload manual | Insert document; enqueue `ingest_document` (River, same transaction) |
| T5 | Process a page | Update page; delete and re-insert that page's fault codes and parts; mark page done; if it was the last page, enqueue `finish_document` |
| T6 | Label an outcome | Insert callback rows; update outcome unless `outcome_source = 'lead'` |
| T7 | Deactivate user | Set inactive; revoke all auth sessions; audit entry |

## Duplicates

- Every create and every session event carries a client-generated UUID. The insert is
  `ON CONFLICT (id) DO NOTHING`, then the existing row is returned with 200.
- The same ID with a different payload returns 409 `idempotency_mismatch`
  (payload hash compared via `idempotency_keys` for non-entity actions such as close-out).
- **Submitted twice, first response lost:** the client retries with the same event ID.
  The server finds the event, returns it with the session's current position: the
  card if it is ready, or `pending` so the client opens the stream. No second answer,
  no second Claude call.
- Asset duplicates: the same manufacturer + serial in a tenant is offered for reuse at
  identification (UC4) and blocked by a unique index.
- Document duplicates: the same SHA-256 links to the existing document (UC2).

## Simultaneous edits

| Case | Behaviour |
|---|---|
| Two devices answer the same session | T1's row lock orders them; both events are kept in seq order; the lease moves to the later one, so the earlier card is superseded and the brain plans from the full history |
| A tech corrects an answer while a card is generating | Same as above: the correction takes the lease |
| Two people edit a fix record | `If-Match: <version>`; the loser gets 412 with the current record; the UI shows both |
| Lead override versus the labeller | The labeller never overwrites `outcome_source = 'lead'` (T6) |
| Offline close-out arrives after the job was closed elsewhere | 409; shown in the device's "Needs attention" list with both versions; a lead resolves it |

## Interrupted operations

| Interruption | Recovery |
|---|---|
| Server dies during a Claude call | The lease expires after 60 s; a River periodic job (`sweep_pending_steps`, every 30 s) or the next stream connection re-runs the step for that seq |
| Client disconnects during generation | Generation continues; the card is stored; the client gets it on reconnect (`Last-Event-ID`) |
| Worker dies mid-job | River retries the job (leases); page processing is idempotent (T5) |
| Phone killed mid-sync | The outbox item stays until a 2xx; replay is idempotent |
| Upload interrupted | The object is not referenced until the event naming its key is accepted; unreferenced objects older than 24 h are deleted by a sweep |
| Deploy during a step | Graceful shutdown waits up to 30 s for in-flight Claude calls; anything longer is recovered by the lease sweep |

## Safety rules (enforced in `domain/safety` and `domain/step`, not only in prompts)

1. Every factual claim on a step card cites a library page or fix record that a tool
   returned in this session. Anything else is marked **unverified** and styled differently.
2. A step that involves energized circuits, refrigerant under pressure, capacitors,
   rotating parts or stored energy shows the lockout/tagout and PPE note **before**
   the instruction. Trigger words and units (V, A, capacitor, contactor, compressor,
   fan, belt, refrigerant, psig, discharge, high side …) are matched by the domain
   package, which adds the standard note and the cited pages' warnings if the model
   left them out.
3. A `conclude` card without a citation becomes an `ask` card suggesting escalation.
4. Warnings stored on a cited page are always shown on the card.
5. An instruction to bypass or jumper a safety control (pressure switch, limit,
   interlock, flame sensor) is allowed only when the cited page describes it as a
   test; otherwise the card is rejected and regenerated once, then replaced with an
   escalation card.

Every safety rule has table-driven unit tests and bench cases (brain.md §6).

## Algorithms

- **Retrieval** and **nameplate matching**: brain.md §2 and §4.
- **Callback relatedness**: brain.md §5.
- **Unit handling:** readings are stored as value + unit; conversions (°F↔°C, psig↔kPa)
  happen in `domain/reading`; comparisons to expected values use the card's tolerance.
