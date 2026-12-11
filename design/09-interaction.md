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

## Screens (mobile; I1 web pages mirror them)

| Screen | Discover | Complete | Recognise success | Recover from a mistake |
|---|---|---|---|---|
| Sign in | App launch | Email → code (auto-filled from the email on iOS/Android where possible) | Lands on Day | "Send a new code"; change email |
| Day | First tab, current visit or assigned jobs | Continue visit, edit an unfinished reading, open a job or select + | The same visit opens with the saved value | Open the jobs selector and pull to refresh |
| History | Day → jobs selector → History | Open a past visit | The saved report or job appears | Return to today’s jobs |
| Job | From Day | "Identify unit" → "Start diagnosis" (primary button changes with state) | Asset card shows model and manuals available | Edit asset; change linked asset |
| Identify | Job → "Identify unit" | Camera with nameplate frame → review fields → Confirm | "Carrier 48TC · 2 manuals" chip | Retake; edit any field; choose an existing asset |
| Session | Job → "Start diagnosis" | Answer the card: number pad with a unit selector and a link back to the source for readings, big choice buttons, photo, hold-to-talk, "Skip / can't do this" | Next card slides in; previous card collapses into history with the answer | "Correct last answer" on the latest answered card; "This doesn't look right" sends a `feedback` event (`request_alternative: true`) and asks for another approach |
| Citation viewer | Tap a source on the step or in the reading editor | Page image with the cited region highlighted when known; pinch zoom | — | Back returns to the same card or unsubmitted reading |
| Conclusion | `conclude` card | Accept or "I found something else"; then the close-out form | "Saved" with a copyable summary for the FSM | Edit for 24 h or until reviewed |
| Library | Tab | Search box with model filter; recent pages | — | Clear filters |
| Repair | Conclusion or job | Check the cause, work, materials and optional follow-up reading | The saved report shows the measurements entered | Check the service summary or edit an eligible repair |
| Profile | Tab | Open sync status, saved pages, devices, app details or sign out | Pending and rejected changes are visible | Resolve rejected work before leaving the device |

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
| Equipment catalogue | Lead, Admin | From manual upload or `/admin/models` | Add manufacturer + model family + regex pattern + kind | Model immediately selectable for manuals and asset matching | Contact operator if a global pattern needs adjustment |
| Jobs & assets | Lead, Admin | `/admin/jobs`, `/admin/assets` | Filter across tenant; view asset history; edit sites/assets; reopen closed jobs with an audited reason | Updated status/version shown | Reopened job keeps prior fix record intact |
| Users & roles | Admin | `/admin/users` | Invite user (email, name, role), change role, deactivate | User appears active; invite email queued | Last-admin guard blocks accidental lockout; deactivated user can be reactivated within 30 days (before anonymization) |
| CSV imports | Admin | `/admin/imports` | Upload `sites.csv` / `assets.csv` / `jobs.csv` → mandatory Dry run preview → Apply | Counts of created/updated/rejected shown | Download rejected-rows CSV with error column; fix and re-import idempotently |
| Exports & settings | Admin | `/admin/exports` | Request full tenant export; monitor status; download archive within 7 days | Status *ready* with download button + email sent | Request a fresh export if the 7-day archive expired |

## States

| State | Treatment |
|---|---|
| Empty: no jobs | "No jobs assigned. Create one to start." with "+ New job" |
| Empty: no manuals for this model | Session still allowed; banner: "No manuals for this model. Answers will be marked unverified." Lead sees an upload prompt |
| Empty: library | "Upload your first manual" (lead) / "Ask your lead to add manuals" (tech) |
| Loading: step card | Skeleton card plus live progress lines from SSE ("Looking up fault code E33… Reading 48TC Service p.88…"); a "Still working" note after 10 s; "Stop waiting" detaches the stream (generation continues in background or can be superseded by a new answer/feedback) |
| Loading: lists | Cached data shown immediately; quiet refresh indicator |
| Offline | Persistent banner "Offline: N changes waiting"; the brain is replaced by "The assistant needs a connection. Your readings are saved." plus cached pages and fault codes for this asset |
| Brain degraded | "The assistant is unavailable right now." with fault-code lookup and page search |
| Permission denied: camera/mic | Explain why it's needed, button to open settings, and a fallback (manual entry, typing) |
| Permission denied: role | "Only leads can do this." No dead-end buttons: actions the role can't use are hidden |
| Error: sync item rejected | "Needs attention" list with the reason and options (retry, discard after confirm, show lead) |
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
