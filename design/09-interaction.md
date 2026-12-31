# 09 User interaction

## Principles for the field

(See [16-web.md](16-web.md) for the exact `/app/*` and `/admin/*` HTML/HTMX route
contracts and [17-mobile.md](17-mobile.md) for the native field apps, on-device SQLite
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
| Ask a lead | Paused check or visit menu | Choose a recipient, check what will be shared and send deliberately | Sent, acknowledged and answered are distinct. The visit step stays unchanged | Keep a draft offline. Read saved replies. Reconnect to check for new replies or cancel an unanswered request |
| Follow-up | Open job or unverified repair draft | Choose the visit result, next action, owner and date for a customer update | The job stays open. The saved plan has a customer preview | Reconcile conflicting edits. Keep unsent changes on this phone until the technician saves or discards them |
| Repair | Conclusion or job | Confirm the cause. Enter actual work, material use and the service result. Include verification for restored service | The saved report shows the measurements entered. The technician can preview a separate customer update | Check the service summary or edit an eligible repair. Plan a follow-up when work remains |
| Profile | Tab or avatar | Open sync status, drafts, saved pages, signed-in devices, app details or sign out | Pending and rejected changes are visible | Resolve rejected work and review drafts before leaving the device |

### The step card

Show applicable safety notes first. A supported check names what to
observe and links to its source. Give each observation the same prominence.
Keep the options to decline an unsafe or impossible check within reach.
Separate an ordinary missing observation from a safety concern. Before
saving a safety report, explain that guided checks will stop for the
visit. Remove the alternative-step option. A technician can flag a
suggested cause too. Contacting a lead remains an explicit action.
A numeric entry shows the unit, expected range, supporting page and the
exact value the technician will record. A voice note is separate.

A stopped step explains what is missing. Offer a manual lookup, a named
lead request or a report based on the technician's work. No percentage
or unsupported recommendation may appear in a heading, summary, reading
or suggested part. A question to a lead never counts as a diagnostic answer.
On phone and web, show the safety stop again on the manual report,
including after a validation error. Link directly to a follow-up when
the job remains open and assigned. Do not suggest new checks.
See [Rules](07-rules.md) and [Mobile](17-mobile.md).

## Back-office screens

Leads and administrators use the responsive, keyboard-accessible
[office workspace](16-web.md) on a phone, tablet or desktop.

| Screen | Role | Discover | Complete | Recognise success | Recover from a mistake |
|---|---|---|---|---|---|
| Office overview | Lead, Admin | `/admin` | Open assigned questions, due follow-ups, unreviewed repairs, open jobs or coverage gaps | Each count leads to the relevant work | Return to the overview or use the workspace menu |
| Company setup | Lead, Admin | `/admin/setup` | Check crew, manual owner, model family, manual and coverage. Only admins choose the owner, invite or import | Check a real model number and find the ready manual for the assigned unit | Find unlinked units, conflicting revisions and missing serials before dispatch |
| Lead inbox | Named recipient | `/admin/help` | Read synced evidence, acknowledge the request and reply | The technician sees the reply with its author and time | Keep an unsent response if the visit ends |
| Follow-ups | Lead, Admin | `/admin/follow-ups` | Check the owner, next action and promised update date | A saved update is ready to copy | Review the current plan alongside unsent edits after a conflict |
| Review queue | Lead, Admin | `/admin/fixes` | Check the transcript and evidence. Record a review separately from a decision about a return. Distinguish private evidence from team advice | The review, outcome and prior decisions remain distinguishable | Check the current version before saving a correction |
| Library & manuals | Lead, Admin | `/admin/documents` | Upload PDF (SHA-256 computed in browser, direct R2 PUT), choose/add equipment models, watch live page counters | Status changes *processing* → *ready* | *ready with gaps* lists failed page numbers with one-click Retry; edit linked models; delete with confirmation |
| Equipment catalogue | Lead, Admin | From manual upload or `/admin/models` | Add manufacturer, family, literal prefix, example and kind. Check existing matches | Model immediately selectable for manuals and asset matching | Contact operator if a global pattern needs adjustment |
| Jobs & assets | Lead, Admin | `/admin/jobs`, `/admin/assets` | Assign an untouched open job. Check the unit history. Record why a closed job reopened | The current owner, job state and prior reports remain visible | Refresh a stale assignment. Keep the original report and reopening reason |
| Correct a nameplate | Lead, Admin | Assets → unit | Check the unit history before correcting a typo | Recheck the manual family and return to the saved unit | Keep the entries on a duplicate serial, invalid input or a simultaneous edit. Show the current values before retry or discard |
| Users & roles | Admin | `/admin/users` | Invite user (email, name, role), change role, deactivate | User appears active; invite email queued | Last-admin guard blocks accidental lockout; deactivated user can be reactivated within 30 days (before anonymization) |
| Work orders | Admin | `/admin/imports`, `/admin/exports` | Download templates. Preview sites, units and orders in sequence. Apply valid rows. Download the resulting work orders | Reconcile work order, unit, assignee, visit result and confirmed work | Correct rejected rows by their original reference and repeat the preview |
| Visit comparison | Admin | `/admin/visits` | Supply eligible service history including calls outside the app. Check dates, coverage and links | Inspect the totals and download per-visit results | Resolve duplicates or missing links and rerun. Retain incomplete history as such |
| Exports & settings | Admin | `/admin/exports` | Request full tenant export; monitor status; download archive within 7 days | Status *ready* with download button + email sent | Request a fresh export if the 7-day archive expired |

## States

| State | Treatment |
|---|---|
| Empty: no jobs | “No visits assigned” offers Create a job and pull to refresh. “No saved visits” explains when to reconnect |
| Empty: no manuals for this model | “No matching manual” marks checks unverified. The technician can continue and ask a lead to add a manual |
| Empty: library | Search by code, part or symptom. Leads can use Upload manual on web. Show which pages need a connection when offline |
| Loading: step card | Show progress with Continue in background. If it takes longer, show Still working and Stop waiting. The technician can return to the pending check |
| Loading: lists and active checks | Show cached data immediately. Use the pull-to-refresh spinner only for an explicit pull. Background reads must not cover the heading or safety notes. Announce progress stages separately from the heading. |
| Offline | Show the saved state and waiting count. Keep readings and attachments on the device and link to saved work, manual pages, fault codes and parts. A new diagnosis needs a connection |
| Brain degraded | "The assistant is unavailable right now." with fault-code lookup and page search |
| Permission denied: camera/mic | Explain why it's needed, button to open settings, and a fallback (manual entry, typing) |
| Permission denied: role | "Only leads can do this." No dead-end buttons: actions the role can't use are hidden |
| Error: sync item rejected | Needs attention explains the rejection. Offer the recovery actions available for that change. Confirm before discarding |
| Error: validation | Inline under the field, plain words, focus moves to the first error |

## Usability test

Use the [supervised test](../ops/usability-test.md) on the signed app.
Observe five technicians, including at least two juniors, on a known case
and a separate scenario with an unsupported suggestion. Record assistance,
missed warnings, time and the decision to use the app again. At least four
of five must finish unaided, nobody may miss a required safety note and
median trust must be at least four out of five. Repeat affected tasks after
changes. Automated tests cannot establish these results.
