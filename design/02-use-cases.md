# 02 Use cases

Roles: **Tech**, **Lead**, **Admin** (an Admin can do everything a Lead can; a Lead
everything a Tech can). **System** means a background task. Every use case runs
inside one tenant. Release in brackets.

Failure behaviour that applies to every use case: invalid input → field-level error,
nothing saved; no permission → "You don't have access to this" (403), nothing saved;
network lost → see UC8 (mobile) or a retry prompt (web); duplicate submission → the
original result is returned (07 §Duplicates).

---

### UC1 Sign in [I1]
| | |
|---|---|
| Actor | Any user with an active account |
| Inputs | Email address; then a 6-digit code |
| Rules | Code valid 10 minutes, single use, 5 wrong attempts invalidates it; max 5 codes per email per hour; unknown or inactive emails get the same response as known ones (no account discovery) |
| Result | Signed in: bearer token (mobile, 30 days sliding / 90 days max) or cookie (web, 12 hours sliding / 7 days max) |
| Failure | Expired/used/wrong code → 401 `invalid_code` "That code didn't work. Send a new one."; rate limit → 429 "Too many attempts, try again in N minutes" |

Examples
- Given an active tech `t@acme.test`, when they enter the emailed code within 10 minutes, then they land on Jobs.
- Given the same code is entered a second time, then it is rejected.
- Given `nobody@acme.test` has no account, when they request a code, then the screen says "If that address has an account, a code is on its way" and no email is sent.

### UC2 Upload a manual [I1]
| | |
|---|---|
| Actor | Lead, Admin |
| Inputs | PDF (≤ 200 MB, ≤ 2,000 pages) with client-computed SHA-256; title; one or more equipment models (may add a missing model via catalogue); document kind (service, install, wiring, controls, parts, other) |
| Rules | Presigned upload enforces SHA-256 via S3/R2 checksum. Duplicate active (non-`failed`) file in the same tenant (same SHA-256) is not re-ingested; the existing document is linked to the new models instead and its fault codes/parts immediately appear for them. Encrypted or broken PDFs are rejected |
| Result | Document appears with status *processing* and a page counter; becomes *ready* when all pages are processed (target in 03) |
| Failure | Page-level failures retry automatically; after 5 failures the page is marked failed and the document becomes *ready with gaps*, listing the failed pages and a "Retry" action. Whole-file failure → *failed* with the reason |

Examples
- Given a 312-page Carrier 48TC service manual, when uploaded, then within 30 minutes it is *ready*, page 1–312 are viewable, and its fault-code table rows are searchable by code.
- Given the same PDF is uploaded again for model 50TC, then no new pages are created and the document is listed under both models.

### UC3 Search the library and view a page [I1]
| | |
|---|---|
| Actor | Tech, Lead, Admin |
| Inputs | Query text; optional equipment model; optional page kind |
| Rules | Fault codes and part numbers are matched exactly first; then a hybrid text + semantic ranking (brain.md §2). Only the tenant's documents are searched |
| Result | Up to 20 hits with document, page number, kind and snippet; tapping opens the page image with its text and the page's safety warnings |
| Failure | No hits → show the search miss. Help technicians ask the company contact for a missing manual. Offer upload to leads and administrators. |

Example: given the 48TC manual is ready, when a tech searches "E33" with model 48TC, then the first hit is the fault-code row for E33 with its source page.

### UC4 Identify an asset [I1]
| | |
|---|---|
| Actor | Tech |
| Inputs | Nameplate photo (JPEG/HEIC ≤ 15 MB); site |
| Rules | The brain reads manufacturer, model, serial, refrigerant, voltage with a confidence score; the model text is matched to an equipment model. An existing asset with the same manufacturer + serial in the tenant is offered instead of creating a duplicate |
| Result | Pre-filled asset form; the tech confirms or edits; asset saved and linked to the job |
| Failure | Unreadable photo or confidence < 0.8 → fields left blank or highlighted for manual entry; no equipment model match → asset saved with free-text model and a "No manuals for this model yet" notice |

Example: given a clear photo of a Trane YSC060 nameplate, then manufacturer = Trane, model = YSC060…, the serial matches the plate, and the asset links to the Trane Voyager equipment model.

When correcting the manufacturer or model in Assets, match the corrected
nameplate again. Remove the old family when nothing matches. An explicit
family must match both the manufacturer and the model. Keep a deliberate
choice among matching families when only letter case or other details change.

### UC5 Start a diagnostic session [I1]
| | |
|---|---|
| Actor | Tech |
| Inputs | Job with a confirmed asset; symptom (text, or a voice transcript in R1); optional photos (controller display) |
| Rules | One *active* session per job; starting again resumes it |
| Result | The first step card appears, with progress shown while it is prepared (09) |
| Failure | Brain unavailable → "The assistant is unavailable. Here are the pages for this unit:" with fault-code lookup and search still working; the session stays active |

Examples
- Given job J with a confirmed Carrier 48TC asset, when the tech enters "fan runs, no cooling, thermostat calling" and a photo of the display, then within 1.5 s a progress line appears and within 15 s (p95) the first card is shown.
- Given J already has an active session, when the tech taps "Start diagnosis" again, then the existing session opens at its current card (200, not a new session).
- Given Claude is down, when the tech starts the session, then the symptom is saved, the screen shows degraded mode with the 48TC fault-code table, and "Try again" resumes later.

### UC6 Answer a step, or correct an answer [I1]
| | |
|---|---|
| Actor | Tech |
| Inputs | Depending on the card: a reading (number + unit), a choice, a photo, free text or voice; or "Skip / can't do this" with a reason |
| Rules | Readings must have a unit compatible with the card's expected unit (V, A, Ω, µF, psig, °F/°C, inWC …); out-of-range values (e.g. 4,000 V) need a confirm. "Correct last answer" appends a correction event, never edits; the brain re-plans from the corrected history |
| Result | The next card appears. Previous cards stay in history. A safety report replaces the disputed check and later instructions with a stop for this visit. A correction still updates the record but cannot restart checks after this stop. |
| Failure | Answer saved but the brain fails → answer kept, "Retry" shown; double tap → one answer recorded |

Examples
- Given the card "Measure coil voltage A1–A2, expect 24 VAC ±3", when the tech enters 24.6 VAC, then the next card is about the contactor contacts.
- Given a step the technician marks unsafe, stop guided checks even offline. Offer lead contact and manual documentation. The technician must still send a request to notify a lead.
- Given a photo attached to a fault, a step or a visit note, the technician can reopen it from that visit, enlarge it and return to the same place. A reader without access to the session cannot retrieve the photo.
- A proposed cause leaves the visit open for evidence. A technician can add a visit photo without accepting, rejecting or changing the proposal. A photo cannot answer a proposed cause.
- Given the tech entered 2.4 instead of 24, when they tap "Correct last answer" and enter 24, then both events are stored and the next card is based on 24.

### UC7 Conclude and close [I1]
| | |
|---|---|
| Actor | Tech |
| Inputs | Accept the brain's conclusion or write their own; what was done; test result or reason verification was unavailable; parts used (number, description, qty); refrigerant recovered/charged (type, lb); notes |
| Rules | The tech accepts the conclusion, or rejects it with a reason, which sends the brain back to diagnosing (12 §Kinds). A conclusion needs at least one citation or it is presented as "unverified, consider escalating". The tech's confirmed cause is authoritative; the brain's top causes are stored alongside. Closing sets the session to *closed* and the job to *closed* in one transaction. The tech can edit their fix record for 24 hours or until a lead reviews it |
| Result | Fix record saved; confirmation screen with a summary to copy into the FSM job notes |
| Failure | Missing cause, action, verification or part quantity → inline errors |

Accepting a cause never records a proposed repair or parts as used. Web and mobile
require the technician to enter the work, any installed parts and quantities, and
a verification result or reason. Store verification in notes, prefixed with
`Verification: `. A mobile follow-up measurement also satisfies this requirement.

Example: the tech accepts "pitted contactor contacts", records replacing the
contactor, adds HN52KC024 ×1 and reports that the unit restarted normally.
The fix record starts with outcome *pending*.

### UC8 Work offline and sync [R1, mobile]
| | |
|---|---|
| Actor | Tech |
| Inputs | Any mutation made while offline: create job, confirm asset (manual entry), photos, readings, notes, close-out |
| Rules | Every mutation is queued locally in SQLite with a client-generated ID (plus local photo/audio files) and replayed in order when online (uploading pending blobs via `/v1/uploads` → direct R2 `PUT` before calling `/v1/sync`). The brain does not run offline: a tech can answer the single currently awaited card, attach photos/notes, create jobs/assets, or close a job without a session (UC18), and view pre-fetched pages, fault codes and parts |
| Result | A banner shows "Offline: N changes waiting"; after sync, "All changes saved" |
| Failure | A queued item rejected with 4xx (e.g. job closed elsewhere) moves to a "Needs attention" list with the reason, and dependent items on the same `resource_id` are skipped with `424 dependency_failed`; nothing is silently dropped |

Example: given a tech is offline on a roof, when they record 3 readings and a photo and later regain signal, then all 4 items appear on the server once each, in order.

### UC9 Review a fix record [I1]
| | |
|---|---|
| Actor | Lead |
| Inputs | Fix record; edits to cause, action, parts; review decision; outcome override (R1) |
| Rules | Edits are versioned (conflicting edit → 412, both versions shown). Every change is audited. An outcome override requires evidence in a private note. The automatic labeller never replaces a lead decision. Record each review once with optional whole minutes. Keep the latest team note visible on the repair to authorized staff. Neither note belongs in service or customer copy. |
| Result | Record marked *reviewed*; the session transcript with cards and citations is viewable alongside |

Examples
- Given fix record F (version 1) confirmed yesterday, when a lead changes the root cause to "failed run capacitor" and marks it reviewed, then F is version 2, reviewed, audited with the old and new cause, and the tech can no longer edit it.
- Given the lead and the tech both opened F at version 1, when the tech saves first, then the lead's save returns 412 and shows both versions.
- Given F was labelled *callback*, when the lead overrides it to *held* with a note, then a later labeller run leaves it *held*.

### UC10 Label outcomes [R1, System]
| | |
|---|---|
| Actor | System (daily) |
| Inputs | Fix records 30 and 90 days old; later jobs on the same asset |
| Rules | Check same-asset jobs for relatedness through local day 90, inclusive (brain.md §5). A related visit means *callback*. At day 90 without a related visit, the outcome is *unknown*. Only a lead can confirm *held* (UC9). New evidence can correct a machine result. Lead overrides win |
| Result | Outcome and callback rows stored with the rationale |

Examples
- Given F (contactor replaced on asset A, day 0) and a later job on A on day 21 reporting "no cooling, contactor buzzing", when the labeller runs on day 30, then F becomes *callback* with a rationale and a callbacks row with `days_after = 21`.
- Given F with a later job on A on day 40 for "dirty filter, scheduled PM", when the labeller runs at day 90, then the later job is judged unrelated and F becomes *unknown*. After confirming with the customer that the repair lasted, the lead can select *Held* and document the follow-up in the review note.
- Given a tenant that never imports or creates later jobs, when F reaches 90 days, then F becomes *unknown*.

### UC11 Manage users [I1]
| | |
|---|---|
| Actor | Admin |
| Inputs | Email, name, role; deactivate |
| Rules | Email unique across the system (a rejected invite is audited; 10 rejections in 24 hours pause the tenant's invites); an Admin cannot deactivate themself or remove the last Admin (active admin rows locked `FOR UPDATE` in T7); deactivation revokes all sessions immediately; anonymized users (> 30 days deactivated) cannot be reactivated |
| Result | Invite email with a sign-in link (or the user can sign in directly via UC1) |

Examples
- Given an admin invites `new@acme.test` as tech, then the user exists, an invite email is sent, and their first sign-in follows UC1.
- Given the only admin tries to change their own role to lead, then the request is rejected with "A tenant needs at least one admin".
- Given a tech is deactivated while signed in on two phones, then their next request on either phone returns 401.

### UC12 Import sites, assets and work orders [R1]
| | |
|---|---|
| Actor | Admin |
| Inputs | CSV files in the formats in 08 §Files |
| Rules | Dry run first: shows counts of rows to create, update and reject, with reasons. Rows are matched on `external_ref`; re-importing the same file changes nothing |
| Result | Open jobs appear on the assigned technician’s Day screen. Closed jobs appear in asset history for review |
| Failure | Rejected rows downloadable as a CSV with an error column; valid rows still import |

Examples
- Given `assets.csv` with 120 valid rows and 3 rows missing `site_external_ref`, when run as a dry run, then the result shows 120 to create and 3 rejected with reasons, and nothing is written.
- Given an open work order for a known asset and active teammate, only that person receives it in their own queue after apply. A missing, inactive or other-company assignment is rejected.
- Given the same file applied twice, then the second run reports 0 created, 0 updated.
- Given `jobs.csv` history for imported assets, then those jobs appear in asset history (UC17) and are used by the labeller (UC10).

### UC13 Cancel or reopen a job [I1]
| | |
|---|---|
| Actor | Tech (cancel own job with no session); Lead (reopen any closed job) |
| Inputs | Job, reason and the office's choice of paperwork, planned visit, unexpected visit or confirmed return for the same fault |
| Rules | Cancel only when the job has no session; reopening sets the job to *in_progress*, retains the repair history and audits the reason; a new session and subsequent close-out record a new fix record on the job |
| Result | Job cancelled (hidden from active lists) or reopened |
| Failure | Cancel with a session → 409 "This job has a diagnosis; close or abandon it instead" |

Examples
- Given a job created by mistake with no session, when the tech cancels it, then it disappears from Jobs and is listed under Cancelled.
- Given a closed job, when a lead reopens it with reason "customer reports same fault", then the job is *in_progress* and the audit log has the reason. Text alone never changes a repair outcome.
- A lead who confirms a return for the same fault within 90 local days marks the latest repair as a lead-decided callback in the same transaction. Record the repair ID and prior outcome in the audit. Reject that choice outside the window or without a repair.
- Require an explicit choice in the office. Paperwork is not a visit. A planned or unexpected visit alone cannot decide relatedness. Keep the original classification, tenant, closed version, order, unit, repair if present, date, lead and reason in the company archive. Earlier clients that omit the choice produce an unclassified event. An identical retry records one reopening.

### UC14 Manage documents [I1]
| | |
|---|---|
| Actor | Lead, Admin |
| Inputs | Document; retry or delete |
| Rules | Retry re-queues only failed pages. Leads may edit title, kind, or linked equipment models (`If-Match`). Delete removes DB rows and enqueues R2 cleanup of the PDF and page PNGs; citations to it on past cards show "source deleted"; the deletion is audited |
| Result | Document re-processing, or gone from search |
| Failure | Retry on a document with no failed pages → 409 |

Example: given a document *ready with gaps* (pages 12 and 13 failed), when the lead taps Retry, then only pages 12–13 are processed and the document becomes *ready* if they succeed.

### UC15 Abandon a session [I1]
| | |
|---|---|
| Actor | Tech; System after 7 idle days |
| Inputs | Reason (fixed without the app, wrong asset, escalated, other) and an optional note |
| Rules | Allowed from *active* or *concluded*; terminal; the job stays open so it can be closed with a fix record (UC18) or a new session |
| Result | Session *abandoned*; it remains viewable |

Example: given the tech realises the session is on the wrong unit, when they abandon it with "wrong asset", then they can link the right asset to the job and start a new session.

### UC16 Export data and offboard a tenant [R1]
| | |
|---|---|
| Actor | Admin (export); operator on the owner's instruction (offboarding) |
| Inputs | None (export); a signed offboarding request (offboarding) |
| Rules | Export is tracked as an `exports` job (`POST /v1/exports` + `GET /v1/exports/{id}`): produces JSON per table plus files, delivered by an emailed link and short-lived download URL valid 7 days before the archive expires. Offboarding records the verified signed request reference when it stops sign-ins. The operator offers a final export through an authorized owner handoff and records evidence of delivery or the owner's decline. The operator then deletes objects and calls `delete_tenant` within 30 days (06 §Retention) |
| Result | Export archive; or the tenant is gone, with backups expiring within 35 days |

Example: given an admin requests an export, then within 1 hour they receive a link to an archive containing every job, session, event, fix record and uploaded file of their tenant, and nothing of any other tenant.

### UC17 View asset history [I1]
| | |
|---|---|
| Actor | Tech, Lead, Admin |
| Inputs | Asset |
| Rules | Shows jobs on the asset newest first, with reported fault, root cause and outcome; imported history included |
| Result | Reopen the confirmed nameplate when one is attached. Open an accessible repair directly and read its session transcript when permitted. Show the history summary even when the technician cannot open the job or repair. |

Example: given asset A had a contactor replaced 21 days ago, when a tech opens A, then the top entry shows "Contactor replaced · callback" so the tech knows it is a repeat.

### UC18 Close a job without a session [I1]
| | |
|---|---|
| Actor | Tech |
| Inputs | Fix-record fields as in UC7 |
| Rules | For jobs fixed without the assistant (simple jobs, offline, abandoned session). The fix record has no `session_id` and no brain proposal. It still counts for outcome labelling. A repair prepared for a specific unit cannot be recorded against a different unit on replay |
| Result | Fix record saved; job closed |

Example: given an offline tech replaces a belt without starting a session, when they close the job, then a fix record exists once the outbox syncs.

### UC19 Sign out a device [I1]
| | |
|---|---|
| Actor | Any user (own devices); Admin (all of a user's devices by deactivating, UC11) |
| Inputs | One of the user's sessions |
| Rules | Revocation is immediate |
| Result | That device's next request returns 401 |

Example: given a tech lost their phone, when they sign it out from the web, then the phone's token stops working at once.

### UC20 Ask a lead during a diagnosis [R1]

A technician chooses an active lead or administrator and sends a question
from a live visit. Show the recipient and the visit details they can see.
The request appears in that person's company inbox. Sending leaves the
diagnostic step unchanged. No email, call or push notification is implied.

- One question can be open at a time. Retry with the same request ID.
  A technician can cancel before a reply and choose a new recipient.
- Acknowledging and replying are separate actions. A reply also acknowledges
  the request. The technician sees the answer and who sent it.
- If a lead becomes unavailable, show that state. A completed or abandoned
  diagnosis removes pending questions from the inbox and preserves history.
- A help request does not record work, advance guidance or change a repair.
  Offline drafts do not contact anyone. Urgent issues require direct contact
  under the contractor's procedures.
