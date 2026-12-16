# 12 Session events and state

A session is its event log (`session_events`, append-only, ADR-10). This document
fixes every event kind, its payload, who may write it, when it is valid, and how
events fold into the session state. Wire schemas for tech-written payloads are in
[openapi.yaml](openapi.yaml) (`*Payload`); this document is the authority for the
rest. Go types live in `internal/domain/events.go` and `internal/domain/reducer.go`.

## Envelope

| Field | Notes |
|---|---|
| `id` | UUIDv7; client-generated for tech events, server-generated otherwise |
| `seq` | 1, 2, 3 … per session, assigned under the session row lock (07 T1/T2) |
| `actor` | `tech` (with `actor_user_id`), `brain`, or `system` |
| `kind` | One of the kinds below (database CHECK) |
| `payload` | JSON object; always has `v` (payload version) |
| `client_created_at` | Device time for tech events (offline ordering display only; `seq` is the truth) |

**Payload versioning:** within a `v`, changes are additive (new optional fields).
A breaking change introduces `v: 2`; the reducer and the model-input builder keep
handling every older version for as long as events of that version exist (forever,
since events are never rewritten).

## Kinds

| Kind | Actor | Payload (v1) | Valid when | Written by |
|---|---|---|---|---|
| `symptom` | tech | `text`, `source` (`typed`/`voice`), `audio_key?`, `photo_keys[]` | First event of every session (seq 1) | `POST /v1/sessions` |
| `photo` | tech | `key`, `for_card_seq?`, `caption?` | Session `active`, or `concluded` for standalone visit evidence | `POST …/events` |
| `audio` | tech | `key`, `duration_ms`, `for_card_seq?` | Session `active` | `POST …/events` |
| `transcript` | system | `audio_seq`, `text`, `confidence`, `provider` | After an `audio` event | Transcription (Deepgram after the `audio` event commits; fallback to typing on temporary failure) |
| `reading` | tech | `for_card_seq`, `quantity{value,unit}`, `confirmed_out_of_range` | `for_card_seq` is the awaited card and its kind is `test`; unit compatible with `expected.unit` | `POST …/events` |
| `answer` | tech | `for_card_seq`, `choice?`, `text?` (one required) | Awaited card of kind `ask` or `inspect`; `choice` must be one of the card's `choices` when it has them | `POST …/events` |
| `skip` | tech | `for_card_seq`, `reason`, `note?` | Awaited card except `conclude`. Allow an offline `unsafe` report on an earlier check of this open visit. | `POST …/events` |
| `correction` | tech | `corrects_seq`, `replacement` (a reading or answer payload). An offline request can supply `corrects_event_id` in place of `corrects_seq`. Resolve it under the session lock to an original reading or answer. Resolve optional `expected_result_id` to `expected_result_seq` in the same session before deduplication and storage. | `corrects_seq` is a `reading` or `answer` in this session; replacement type matches; session `active` or `concluded` (a correction after conclusion reopens it to `active`) | `POST …/events` |
| `feedback` | tech | `for_card_seq`, `reason`, `note?`, `request_alternative` | `for_card_seq` is a `step_card` in this session; session `active` or `concluded` (if `request_alternative` is true while `concluded`, reopens to `active`) | `POST …/events` |
| `note` | tech | `text` | Any status except `closed`, `abandoned` | `POST …/events` |
| `step_card` | brain or system | `card` (`StepCard`, with server-enriched `citations[].verified`/`label` and injected safety notes), `for_seq`, `step_number`, `sources_seen[]`, `source_refs[]?`, `llm_call_ids[]`, `validation{unverified_claims, safety_added_by_server, escalation, regenerated, evidence_reviewed?, technician_stopped?}` | Fencing lease `(for_seq, attempt)` still held (07 T2), or a deterministic stop on the technician's safety report | Brain or safety stop |
| `superseded_card` | brain | Same as `step_card` plus `superseded_by_seq` | Lease lost to a newer tech event or newer attempt | Brain |
| `conclusion_accepted` | tech | `card_seq` | Latest card is `conclude`; status `concluded`. Mobile sends its `card_seq` to prevent a queued decision applying to a new proposal. Older clients can omit it | `POST …/conclusion` |
| `conclusion_rejected` | tech | `card_seq`, `reason` | Same | `POST …/conclusion` |
| `error` | system | `for_seq`, `code` (`brain_unavailable`, `budget_exceeded`, `invalid_card`, `internal`), `message` | Generation failed after retries | Brain / sweeper |
| `abandoned` | tech or system | `reason` (`fixed_without_app`, `wrong_asset`, `escalated`, `idle_timeout`, `other`), `note?` | Status `active` or `concluded` | `POST …/abandon`, idle sweep (7 days) |
| `resumed` | tech | — | Status `active` after an `error`; asks the brain to try again | `POST …/events` |

Any tech event that fails these rules is rejected with 409 `invalid_transition` and
nothing is written. Tech events that trigger a new step (`symptom`, `reading`,
`answer`, `skip`, `correction`, `feedback` with `request_alternative = true`,
`conclusion_rejected`, `resumed`, and a `transcript` that answers an awaited card)
take the step lease (07 T1). `photo`, `audio`, `note` and `feedback` with
`request_alternative = false` do not, unless `photo` is the answer to an `inspect`
card (`for_card_seq` set to the awaited card).

Safety reports override the lease rules above. Save the first `unsafe`
skip or `unsafe_suggestion` feedback and an immediate `step_card` with
`technician_stopped = true` in the same transaction. Do not dispatch
a new model request. Return the report as the event receipt. Keep the
visit active, clear pending generation and proposals, and await the fixed
stop. A correction updates findings without replacing that stop.

**Offline capture boundary (UC8):** while offline, a tech can queue an answer
(`reading`, `answer`, `skip`) for the single currently awaited card, attach `photo`
or `note` events, or close the job without a session (UC18). They cannot advance to
subsequent cards until online, because the brain does not run on-device.

## Session state (the reducer)

`domain.Reduce(events) → (State, error)` is a pure function. It expects the log
in contiguous ascending `seq` order and returns an error for unsupported payload
versions or an invalid history. The close-out transaction separately applies
`Session.Close` because no close event is written. The column `sessions.state` caches its
output, and `sessions.state_version` records its shape so a shape change rebuilds
every cache from events. Shape v1:

```json
{
  "v": 1,
  "status": "active",
  "step_number": 3,
  "awaiting": { "card_seq": 7, "kind": "test", "expected": { "value": 24, "unit": "VAC", "tolerance": 3 }, "choices": [] },
  "symptom": { "text": "Fan runs, no cooling", "photo_keys": ["t/…/a.jpg"] },
  "findings": [
    { "card_seq": 3, "event_seq": 4, "kind": "reading", "quantity": { "value": 24.6, "unit": "VAC" }, "corrected_by_seq": null },
    { "card_seq": 5, "event_seq": 6, "kind": "skip", "reason": "no_access" }
  ],
  "hypotheses": [ { "cause": "Pitted contactor contacts", "likelihood": 0.55 } ],
  "sources_seen": ["<page id>", "<fix record id>"],
  "conclusion": null,
  "last_error": null
}
```

Folding rules, in `seq` order:

1. `symptom` sets `symptom`, `status = active`, `step_number = 0`.
2. `step_card` (not `superseded_card`) sets `awaiting` to the card, increments
   `step_number`, replaces `hypotheses`, unions `sources_seen`; a `conclude` card sets
   `conclusion` and `status = concluded`.
3. `reading`, `answer`, `skip` append to `findings` and clear `awaiting`.
4. `correction` marks the effective finding `corrected_by_seq` and appends the
   replacement as a new finding. For repeated corrections to the same original
   answer, only the latest replacement is effective. When an expected result
   is supplied, a new correction must name the currently effective finding.
   Return 409 for a stale edit. A retry of a previously accepted event with
   the same input still succeeds without applying it again. A correction clears
   `awaiting` and any `conclusion`, and sets status to `active`.
5. `feedback` with `request_alternative = true` clears `awaiting` and `conclusion` and
   returns `status = active` if it was `concluded`; with `request_alternative = false`
   it leaves state unchanged (logged for review and metrics).
6. `conclusion_rejected` clears `conclusion`, `status = active`.
7. `conclusion_accepted` keeps `concluded` (closing happens through the fix record,
   which sets `closed` in the same transaction, 07 T3).
8. `error` sets `last_error`; `resumed` clears it.
9. `abandoned` sets `status = abandoned` (terminal).
10. `photo`, `audio`, `transcript`, `note` are kept for the model input and the
    transcript view. They change state as in rule 3 when a photo answers the awaited
    `inspect` card or a transcript answers its audio event's awaited `ask` or
    `inspect` card.

The effective findings (those without `corrected_by_seq`) are what the brain and
the fix-record draft treat as true.

## Model input from events

Prompt caching needs the model's message list to only grow (brain.md §3), so events
map to messages in `seq` order and are never rewritten:

| Event | Becomes |
|---|---|
| `symptom` | First user message: the symptom text and photos (image blocks) |
| `step_card` | Assistant message: the card JSON as returned |
| `reading` / `answer` / `skip` | User message: "Step N result: 24.6 VAC" / the answer / "Skipped: no access" |
| `correction` | User message: "Correction to step N: the reading was 24 VAC, not 2.4 VAC" |
| `feedback` | If `request_alternative`: user message "Technician flagged step N (`<reason>`): `<note>`. Propose a different diagnostic approach." Otherwise not sent |
| `photo` | User message with the image block and caption |
| `transcript` | User message with the transcribed text (the `audio` event itself is not sent) |
| `note` | User message: "Technician note: …" |
| `conclusion_rejected` | User message: "The technician rejected that conclusion: <reason>. Continue diagnosing." |
| `resumed` | Nothing; the pending turn is simply retried |
| `superseded_card`, `error`, `abandoned`, `conclusion_accepted` | Not sent |

Results carry the originating card’s `step_number` and the result’s session-local
`event_seq`. A correction names the original result in `corrects_seq` and uses
that result’s step number, even if another question is open. Use only the last
replacement for each original. A correction supplies no answer to another check.
These labels go into model input only. Stored events and earlier messages stay intact.

Consecutive technician events share one user message. Their text and photos stay in
event order. The frozen asset context has its own block before the first observation.

## Card validation inputs

`domain.ValidateCard(card, context)` (07 §Safety rules) uses `state.sources_seen` plus the
sources returned by tools during the current generation to decide `verified` on each
citation. A stored `step_card` includes the generation's source IDs in `sources_seen`
and source-kind pairs in `source_refs`. The next turn resolves each pair against
the current tenant's library and fix records. Older cards without `source_refs`
retain their verified citation pairs. Deleted sources are unavailable to future
turns.

`evidence_reviewed` is set by the server only when the draft passed a fresh
evidence check. Never infer this from the cited page ID or a model score.
Preserve the original events for audit. A separate review request uses only
the current effective results, excluding superseded values and raw media.
