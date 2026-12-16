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
          in_progress (no open session) ──start another session (UC13, UC15)──▶ in_progress
          open/in_progress (no open session) ──close without session (UC18)──▶ closed
          open (no session) ──cancel──▶ cancelled
          closed ──lead reopens (audited)──▶ in_progress
Session:  active ──conclude card accepted──▶ concluded ──fix record confirmed──▶ closed
          active/concluded ──tech abandons, or 7 days idle──▶ abandoned
          concluded ──tech rejects conclusion, or corrects an answer──▶ active
Document: uploaded ──▶ processing ──▶ ready | ready_with_gaps | failed
          ready_with_gaps/failed ──retry──▶ processing
Fix outcome: pending ──labeller──▶ callback | unknown
             any ──lead override (audited, outcome_source=lead)──▶ held | callback | unknown
```

Editing reviewed repair facts withdraws approval of that version. Remove its
team note from the current report and downgrade a held outcome to unknown.
Keep a recorded callback, the prior review and the technician's edit lock.
A new decision needs evidence for the amended report. An unchanged form
does not withdraw approval.

Confirming the same fault on a return visit records a lead callback and locks
technician edits. It never signs off on the quality of the original report.
Preserve any prior review, including its original reviewer and date.

Record the service result at the visit independently of the long-term
outcome. Only a person may select **Repaired and checked** or **Unable to
verify**. A restored result needs a recorded test or an after-repair reading.
An unverified result needs a written reason even if a reading exists. The
existing notes format carries that evidence. Older queued reports can omit
the result and remain unclassified. An edit that changes the evidence without
reconfirming the service result clears it. Do not infer it from an outcome,
proposed work, diagnosis or free text.

Keep the test result separate from a reason that service could not be
verified. Switching the selection never transfers text to the other field.
On an edit, a changed classification needs new evidence even if a user
also changed the internal notes. Reject explicit no-test statements such
as “Not tested, site locked” or “Couldn’t verify operation” as positive
verification, including when a reading is present. Also reject explicit
failed tests and unresolved faults such as “Test failed” or “Unit still
not working”. Keep a description of the earlier fault such as “Unit was
not working before arrival. Cooling restored.” valid. Recognize a separate
reason after punctuation, “because” or “due to”. A bare dash or “N/A”
supplies neither a result nor a reason. Check whole statements so a note
such as “No test failures” remains valid. Apply the
[same cases](../internal/web/testdata/service-verification.json) before
queueing offline. If an older report fails that check, omit the
restoration claim from customer updates and service summaries (including
offline copies) and leave `service_result` blank in the work-order CSV.
Keep the original notes and selection available for correction. This
narrow conflict check cannot determine whether a written claim is true.

Any other transition is rejected by the domain function with `ErrInvalidTransition`
(HTTP 409).

UC15 allows a technician to correct the unit on an open or in-progress job
when all previous diagnoses were abandoned and there is no confirmed repair.
Choosing a saved unit and confirming a new one both check this under the job
lock. Reopening a job keeps its repair history tied to the original unit.
Cancellation still requires a job with no diagnosis history.

## What happens together (transactions)

| # | Operation | One transaction contains |
|---|---|---|
| T1 | Tech answers a step | Lock session row (`SELECT … FOR UPDATE`); insert event with `seq = next_seq`; `next_seq += 1`; set `pending_step_for_seq = seq`, `pending_step_attempt = new_uuid`, `pending_step_lease_until = now() + 60s` |
| — | Brain generates the card | **No transaction is open** during Claude calls; generator renews `pending_step_lease_until = now() + 60s` every 20 s (`WHERE pending_step_attempt = $attempt`) so multi-tool turns never expire prematurely |
| T2 | Store the card | Lock session; if `pending_step_for_seq = for_seq AND pending_step_attempt = attempt`: insert `step_card`, clear lease fields, update `state`, emit thin `NOTIFY session_<id> {type:"card", seq}`; otherwise store `superseded_card` (kept for analysis) and do nothing else |
| T3 | Close-out | Lock job row; verify `open`/`in_progress`; insert fix record, parts, refrigerant; session → `closed` (lease cleared); job → `closed` with `closed_at`; audit entry |
| T4 | Upload manual | Verify the upload row and stream the object to match its declared `sha256`; if an active (non-`failed`) document has that `(tenant_id, sha256)`, link `document_models` and return `200` (duplicate upload sweeps in 24 h); else mark `uploads.referenced_at`, insert document + `document_models`, enqueue `ingest_document` (River, same tx) |
| T5 | Process a page | Update page; delete and re-insert that page's `fault_codes` and `parts` keyed by `(document_id, page_id)`; mark page done; if it was the last pending page, enqueue `finish_document` |
| T6 | Label an outcome | Store the callback decision under its live claim. Recheck machine outcomes when late evidence arrives. Keep lead overrides authoritative |
| T7 | Update/deactivate user | Lock tenant's active admin rows (`FOR UPDATE`) when changing role/active so concurrent requests can never leave zero admins; reject reactivating an anonymized user; on deactivate, revoke all auth sessions; audit entry |
| T8 | Delete document | Delete document row (cascades pages, fault codes, parts, `document_models`); enqueue `delete_document_objects` (removes PDF and `pages/{document_id}/*` in R2); audit entry |

## Duplicates

- Every create and every session event carries a client-generated UUID. The insert is
  `ON CONFLICT (id) DO NOTHING`, then the existing row is returned with 200.
- The same ID with a different payload returns 409 `idempotency_mismatch`.
- Non-entity state-changing actions (`cancel`, `reopen`, `review`, `retry`, `close`,
  and `PATCH` edits) record their response in `idempotency_keys` (30-day retention)
  keyed by `(tenant_id, Idempotency-Key)` with the request SHA-256 hash, so retrying
  after a lost response returns the original `2xx` instead of `412 version_mismatch`.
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
| Offline close-out arrives after the job was closed elsewhere, even if a lead reopened it on the same unit | 409 for a new report. A retry of the accepted report returns the original receipt. Show the refused report in Needs attention with both versions for a lead to resolve |

## Interrupted operations

| Interruption | Recovery |
|---|---|
| Server dies during a Claude call | Without 20 s lease heartbeats, the lease expires after 60 s; `sweep_pending_steps` (every 30 s) or the next stream connection claims the session with a new `pending_step_attempt` fencing token and re-runs the step for that seq (any late write from the old attempt is fenced out as `superseded_card`) |
| Client disconnects during generation | Generation continues; the card is stored; the client gets it on reconnect (`Last-Event-ID`) |
| Worker dies mid-job | River retries the job (leases); page processing is idempotent (T5) |
| Phone killed mid-sync | The outbox item stays until a 2xx; replay is idempotent |
| Upload interrupted | The object is not referenced until the event naming its key is accepted; unreferenced objects older than 24 h are deleted by a sweep |
| Deploy during a step | Graceful shutdown waits up to 30 s for in-flight Claude calls; anything longer is recovered by the lease sweep |

## Safety rules (enforced in `domain/safety` and `domain/step`, not only in prompts)

Every card returned by the model passes this deterministic validation pipeline before
being stored or streamed:

1. **Structural invariants (`domain/step`):** `test` cards must carry `expected`;
   `conclude` cards must carry `conclusion` and omit `expected`/`choices`; `ask` cards
   with `choices` must have 2–6 non-empty unique choices; at the 40-step session cap
   (03 §Limits), replace the card with a deterministic escalation card (`escalation = true`).
2. **Citation verification.** Every cited source must be available to this
   company and applicable to the identified unit on this turn. The claim must
   be an exact, complete sentence or adjacent sentences from that source, up
   to 300 characters. Normalize whitespace only. A retrieval limit is never
   a sentence boundary. Drop the unfinished sentence from the tool response
   and the evidence check, including a cut through a part number, its suffix
   or a condition. Use the server label and disregard model-supplied verification.
3. **Evidence gate.** Require citations for tests, inspections and conclusions.
   Only an observation question can be uncited. An invalid citation invalidates
   the whole proposal. Every suggested part number must occur as a complete
   identifier in a cited manual passage. When support is missing, replace the
   entire proposal with a server-written request to review the evidence. Drop
   model wording, choices, likelihoods, citations, directions and part numbers.
   Check the original proposal for unsafe directions before replacing it.
   Require a separate tool-free review of the source, observations, action
   and parts before publishing a draft, including uncited questions. Only
   four explicit affirmative checks pass. See [evidence review](brain.md#evidence-review).
4. **Page warning propagation:** every warning stored on any verified cited page is
   merged into `card.safety` (deduplicated) and shown before the instruction.
5. **Hazard keyword and unit injection (`domain/safety`):** text and expected units are
   checked across five deterministic hazard categories — **electrical/energized**
   (`V`, `VAC`, `VDC`, `A`, contactor, relay, breaker, transformer, disconnect, `L1`/`L2`/`L3`),
   **stored energy** (`uF`, `µF`, capacitor, discharge), **pressurized refrigerant**
   (`psig`, `kPa`, refrigerant, `R-410A`/`R-22`/`R-32`/`R-454B`, manifold, gauges,
   discharge/liquid line, high side), **rotating/hot machinery** (fan, blower, belt,
   pulley, shaft, compressor, heat exchanger, burner, flue), and **combustion/gas**
   (gas valve, manifold pressure, `inWC`, igniter, flame, CO). If a category triggers
   and the model omitted the matching LOTO/PPE note, the server prepends the standard
   note and sets `safety_added_by_server = true`.
6. **Prohibited safety-device bypass gate:** any instruction to bypass, jumper, jump
   out, short across, defeat, or tape down a safety control (pressure switch, high
   limit, rollout switch, interlock, flame sensor, low-water cutoff, thermal overload)
   is rejected even when the card cites an OEM page. A citation can establish
   provenance but cannot authorize a proposed bypass. The brain regenerates once
   with refusal feedback (`regenerated = true`); if the retry still violates, the
   server emits the deterministic escalation `ask` card (`escalation = true`).
7. **Technician safety stop.** An `unsafe` skip or `unsafe_suggestion`
   feedback on a real step immediately ends automated guidance for that
   visit, even when the phone also requests an alternative. Record the
   report and server stop in one transaction, clear pending generation and
   acknowledge the original event ID. Late replies remain audit-only. On
   all field reads suppress the disputed direction and subsequent proposals,
   including older sessions. Keep the original evidence and allow notes,
   corrections, lead help, manual close-out and abandonment. None of these
   restarts guidance. Lack of a tool or access alone does not report a risk.

Every rule has table-driven unit tests and bench cases (brain.md §6). The exact
unit-conversion matrix, physical out-of-range thresholds, verbatim safety notes,
bypass detection rules, transition guard table, and FSM summary format are fixed in
[14-domain.md](14-domain.md).

## Algorithms

- **Retrieval** and **nameplate matching**: brain.md §2 and §4.
- **Callback relatedness**: brain.md §5.
- **Unit handling:** readings are stored as value + unit; conversions (°F↔°C, psig↔kPa)
  happen in `domain/reading`; comparisons to expected values use the card's tolerance.
