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
| Result | Signed in: bearer token (mobile, 30 days sliding) or cookie (web, 12 hours sliding) |
| Failure | Expired/used/wrong code → "That code didn't work. Send a new one."; rate limit → "Too many attempts, try again in N minutes" |

Examples
- Given an active tech `t@acme.test`, when they enter the emailed code within 10 minutes, then they land on Jobs.
- Given the same code is entered a second time, then it is rejected.
- Given `nobody@acme.test` has no account, when they request a code, then the screen says "If that address has an account, a code is on its way" and no email is sent.

### UC2 Upload a manual [I1]
| | |
|---|---|
| Actor | Lead, Admin |
| Inputs | PDF (≤ 200 MB, ≤ 2,000 pages); title; one or more equipment models; document kind (service, install, wiring, controls, parts, other) |
| Rules | Duplicate file in the same tenant (same SHA-256) is not re-ingested; the existing document is linked to the new models instead. Encrypted or broken PDFs are rejected |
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
| Failure | No hits → "Nothing found for 'X' in your manuals" plus a link to upload |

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

### UC5 Start a diagnostic session [I1]
| | |
|---|---|
| Actor | Tech |
| Inputs | Job with a confirmed asset; symptom (text, or a voice transcript in R1); optional photos (controller display) |
| Rules | One *active* session per job; starting again resumes it |
| Result | The first step card appears, with progress shown while it is prepared (09) |
| Failure | Brain unavailable → "The assistant is unavailable. Here are the pages for this unit:" with fault-code lookup and search still working; the session stays active |

### UC6 Answer a step, or correct an answer [I1]
| | |
|---|---|
| Actor | Tech |
| Inputs | Depending on the card: a reading (number + unit), a choice, a photo, free text or voice; or "Skip / can't do this" with a reason |
| Rules | Readings must have a unit compatible with the card's expected unit (V, A, Ω, µF, psig, °F/°C, inWC …); out-of-range values (e.g. 4,000 V) need a confirm. "Correct last answer" appends a correction event, never edits; the brain re-plans from the corrected history |
| Result | The next card appears. Previous cards stay visible above in a history list |
| Failure | Answer saved but the brain fails → answer kept, "Retry" shown; double tap → one answer recorded |

Examples
- Given the card "Measure coil voltage A1–A2, expect 24 VAC ±3", when the tech enters 24.6 VAC, then the next card is about the contactor contacts.
- Given the tech entered 2.4 instead of 24, when they tap "Correct last answer" and enter 24, then both events are stored and the next card is based on 24.

### UC7 Conclude and close [I1]
| | |
|---|---|
| Actor | Tech |
| Inputs | Accept the brain's conclusion or write their own; what was done; parts used (number, description, qty); refrigerant recovered/charged (type, lb); notes |
| Rules | A conclusion needs at least one citation or it is presented as "unverified, consider escalating". The tech's confirmed cause is authoritative; the brain's top causes are stored alongside. Closing sets the session to *closed* and the job to *closed* in one transaction. The tech can edit their fix record for 24 hours or until a lead reviews it |
| Result | Fix record saved; confirmation screen with a summary to copy into the FSM job notes |
| Failure | Missing required fields (cause, action) → inline errors |

Example: given the session concluded "pitted contactor contacts" citing page 88, when the tech accepts it and adds part HN52KC024 ×1, then a fix record with outcome *pending* exists for the asset.

### UC8 Work offline and sync [R1, mobile]
| | |
|---|---|
| Actor | Tech |
| Inputs | Any mutation made while offline: create job, confirm asset (manual entry), photos, readings, notes, close-out |
| Rules | Every mutation is queued locally with a client-generated ID and replayed in order when online. The brain does not run offline; pages pre-fetched for assigned jobs' assets stay viewable |
| Result | A banner shows "Offline: N changes waiting"; after sync, "All changes saved" |
| Failure | A queued item rejected by the server (e.g. the job was closed elsewhere) is shown in a "Needs attention" list with the reason; it is never silently dropped |

Example: given a tech is offline on a roof, when they record 3 readings and a photo and later regain signal, then all 4 items appear on the server once each, in order.

### UC9 Review a fix record [I1]
| | |
|---|---|
| Actor | Lead |
| Inputs | Fix record; edits to cause, action, parts; review decision; outcome override (R1) |
| Rules | Edits are versioned (conflicting edit → 412, both versions shown); every change is audited; an outcome override is never replaced by the automatic labeller |
| Result | Record marked *reviewed*; the session transcript with cards and citations is viewable alongside |

### UC10 Label outcomes [R1, System]
| | |
|---|---|
| Actor | System (daily) |
| Inputs | Fix records 30 and 90 days old; later jobs on the same asset |
| Rules | A later job on the same asset within the window is checked for relatedness (brain.md §5); related → *callback*, none → *held* at 90 days, missing job data → *unknown*. Lead overrides win |
| Result | Outcome and callback rows stored with the rationale |

### UC11 Manage users [I1]
| | |
|---|---|
| Actor | Admin |
| Inputs | Email, name, role; deactivate |
| Rules | Email unique across the system; an Admin cannot deactivate themself or remove the last Admin; deactivation revokes all sessions immediately |
| Result | Invite email with a sign-in link |

### UC12 Import assets and job history [R1]
| | |
|---|---|
| Actor | Admin |
| Inputs | CSV files in the formats in 08 §Files |
| Rules | Dry run first: shows counts of rows to create, update and reject, with reasons. Rows are matched on `external_ref`; re-importing the same file changes nothing |
| Result | Assets, sites and closed historical jobs created; history visible on assets and used for callback labelling |
| Failure | Rejected rows downloadable as a CSV with an error column; valid rows still import |
