# 09 User interaction

## Principles for the field

(See [16-web.md](16-web.md) for the exact `/app/*` and `/admin/*` HTML/HTMX route
contracts and [17-mobile.md](17-mobile.md) for the Expo Router tree, on-device SQLite
schema, offline sync state machine, and sunlight ≥ 7:1 design tokens.)

- One thing at a time: the current step card fills the screen; history scrolls above it.
- Gloves and sunlight: large targets, high contrast, no hover, no small toggles (03).
- Hands are busy: push-to-talk and the camera are always one tap away; voice is never required.
- Trust is earned: every claim shows where it came from; unverified claims look different.
- Nothing is lost: every input is saved locally first; status is always visible.

## Public example

The home page shows a fictional job from assignment through a lead reply
to a confirmed report. Visitors choose the screen with a tap or arrow keys.
Use the rendered field app with synthetic data. Link to the same work order
in the illustrative pilot worksheet. Distinguish file transfer from automatic
dispatch and an in-app question from a phone call.

## Screens (mobile; I1 web pages mirror them)

| Screen | Discover | Complete | Recognise success | Recover from a mistake |
|---|---|---|---|---|
| Sign in | App launch | Email → code (auto-filled from the email on iOS/Android where possible) | Lands on Day | "Send a new code"; change email |
| Day | First tab | Continue the visit, finish a draft, open a job or select + | The visit opens with its saved work | From an active visit, tap the job count or All jobs. Pull down on the list to refresh |
| History | Day → History on the jobs list | Search by site, address, issue, work order, make and model or serial and open a past visit | The saved report or job opens with its status and date | Return to the list or check saved visits offline |
| Job | Day or Search jobs | Check the site and unit. Choose Start diagnosis and confirm the reported symptom | Equipment details and manual availability appear with the job | Use Change equipment before starting. Review an unsent job in Sync status |
| Identify | Job → Scan the nameplate | Review make, model and serial, check any matching unit and choose Confirm equipment | The job shows the selected unit | Retake the photo, choose an existing unit or enter details manually |
| Session | Job → Start diagnosis | Follow the safety note, answer the current check and record readings with units. Use Photo, Talk, Note or Skip as needed | The answer appears in the visit history or is marked as waiting to send | Use Correct on the latest eligible answer. “This step doesn’t look right” offers feedback with or without another step |
| Citation viewer | Open a source from a check or the reading editor | Read the warnings, zoom the scan or switch to Text | The manual title, page and download state identify the source | Return to the same check or unfinished reading |
| Conclusion | Review conclusion | Choose Accept & review or I found something else. Confirm the cause and work before closing | A saved report has a copyable summary. A pending close stays marked until the server confirms it | Reopen the draft or edit a repair within 24 hours and before lead review |
| Library | Tab or Service manual on the unit | Search for a code, part number or symptom. Narrow by model, manual or page type | The result opens its source page. Saved pages, codes and parts work offline | Clear a filter, retry a failed download or choose another manual |
| Repair | Conclusion or job | Check the cause, work, materials and optional follow-up reading | The saved report shows the measurements entered | Check the service summary or edit an eligible repair |
| Profile | Tab or avatar | Open sync status, drafts, saved pages, signed-in devices, app details or sign out | Pending and rejected changes are visible | Resolve rejected work and review drafts before leaving the device |

### The step card

```
┌──────────────────────────────────┐
│ ⚠ Energized circuit: PPE, rated  │  ← safety note, always first when present
│   leads. 208–230 V on L1/L2.     │
├──────────────────────────────────┤
│ STEP 3 · TEST                    │
│ Check contactor coil voltage     │
│ With a cooling call active,      │
│ measure A1–A2.                   │
│ Expect 24 VAC (21–27)            │
│ [📄 48TC Service p.88] [🔧 Fix #212]│ ← citation links
├──────────────────────────────────┤
│  [ 24.6 ]  [VAC ▾]               │
│  [  Hold to talk  ] [ 📷 ]       │
│  [ Submit ]     Skip / can't     │
└──────────────────────────────────┘
  Likely: contactor 45% · capacitor 20% ▸   (collapsed hypotheses)
```

## Back-office screens (`/admin`, server-rendered templ + htmx)

Used by Leads and Admins on desktop or tablet (WCAG 2.2 AA, keyboard-accessible).

| Screen | Role | Discover | Complete | Recognise success | Recover from a mistake |
|---|---|---|---|---|---|
| Review queue | Lead, Admin | `/admin/fixes` (default landing; unreviewed & callbacks first) | Open fix record alongside full session transcript and citations → edit cause/parts (`If-Match`), override outcome, mark reviewed | Badge flips to *Reviewed*; audit entry recorded | 412 conflict shows both versions side-by-side; lead can re-edit any time |
| Library & manuals | Lead, Admin | `/admin/documents` | Upload PDF (SHA-256 computed in browser, direct R2 PUT), choose/add equipment models, watch live page counters | Status changes *processing* → *ready* | *ready with gaps* lists failed page numbers with one-click Retry; edit linked models; delete with confirmation |
| Equipment catalogue | Lead, Admin | From manual upload or `/admin/models` | Add manufacturer, family, literal prefix, example and kind. Check existing matches | Model immediately selectable for manuals and asset matching | Contact operator if a global pattern needs adjustment |
| Jobs & assets | Lead, Admin | `/admin/jobs`, `/admin/assets` | Filter across tenant; view asset history; edit sites/assets; reopen closed jobs with an audited reason | Updated status/version shown | Reopened job keeps prior fix record intact |
| Users & roles | Admin | `/admin/users` | Invite user (email, name, role), change role, deactivate | User appears active; invite email queued | Last-admin guard blocks accidental lockout; deactivated user can be reactivated within 30 days (before anonymization) |
| CSV imports | Admin | `/admin/imports` | Upload `sites.csv` / `assets.csv` / `jobs.csv` → mandatory Dry run preview → Apply | Counts of created/updated/rejected shown | Download rejected-rows CSV with error column; fix and re-import idempotently |
| Exports & settings | Admin | `/admin/exports` | Request full tenant export; monitor status; download archive within 7 days | Status *ready* with download button + email sent | Request a fresh export if the 7-day archive expired |

## States

| State | Treatment |
|---|---|
| Empty: no jobs | “No visits assigned” offers Create a job and pull to refresh. “No saved visits” explains when to reconnect |
| Empty: no manuals for this model | “No matching manual” marks checks unverified. The technician can continue and ask a lead to add a manual |
| Empty: library | Search by code, part or symptom. Leads can use Upload manual on web. Show which pages need a connection when offline |
| Loading: step card | Show progress with Continue in background. If it takes longer, show Still working and Stop waiting. The technician can return to the pending check |
| Loading: lists | Cached data shown immediately; quiet refresh indicator |
| Offline | Show the saved state and waiting count. Keep readings and attachments on the device and link to saved work, manual pages, fault codes and parts. A new diagnosis needs a connection |
| Brain degraded | "The assistant is unavailable right now." with fault-code lookup and page search |
| Permission denied: camera/mic | Explain why it's needed, button to open settings, and a fallback (manual entry, typing) |
| Permission denied: role | "Only leads can do this." No dead-end buttons: actions the role can't use are hidden |
| Error: sync item rejected | Needs attention explains the rejection. Offer the recovery actions available for that change. Confirm before discarding |
| Error: validation | Inline under the field, plain words, focus moves to the first error |

## Usability test (M8, before building the native app)

- **Who:** 3–5 techs from the pilot contractor, mixed experience (at least 2 juniors).
- **What:** the I1 web build on their own phones, on a real unit or a bench rig with
  a known fault, plus one scripted scenario on a training unit.
- **Tasks:** identify the unit; run the diagnosis to a conclusion; correct a wrong
  reading; open a citation; close the job; repeat one step with gloves on.
- **Measure:** task success, time, errors, "would you use this on your next call?"
  (1–5), moments of distrust.
- **Pass:** ≥ 4 of 5 complete the diagnosis unaided; no safety note missed; median
  trust ≥ 4. Findings become `ux` issues before M10.
