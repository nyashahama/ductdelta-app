# 09 User interaction

## Principles for the field

- One thing at a time: the current step card fills the screen; history scrolls above it.
- Gloves and sunlight: large targets, high contrast, no hover, no small toggles (03).
- Hands are busy: push-to-talk and the camera are always one tap away; voice is never required.
- Trust is earned: every claim shows where it came from; unverified claims look different.
- Nothing is lost: every input is saved locally first; status is always visible.

## Screens (mobile; I1 web pages mirror them)

| Screen | Discover | Complete | Recognise success | Recover from a mistake |
|---|---|---|---|---|
| Sign in | App launch | Email → code (auto-filled from the email on iOS/Android where possible) | Lands on Jobs | "Send a new code"; change email |
| Jobs | Home tab; assigned jobs first, today's first | Tap a job, or "+ New job" | Job opens | Pull to refresh; jobs created by mistake can be cancelled while empty |
| Job | From Jobs | "Identify unit" → "Start diagnosis" (primary button changes with state) | Asset card shows model and manuals available | Edit asset; change linked asset |
| Identify | Job → "Identify unit" | Camera with nameplate frame → review fields → Confirm | "Carrier 48TC · 2 manuals" chip | Retake; edit any field; choose an existing asset |
| Session | Job → "Start diagnosis" | Answer the card: number pad with unit chips for readings, big choice buttons, photo, hold-to-talk, "Skip / can't do this" | Next card slides in; previous card collapses into history with the answer | "Correct last answer" on the latest answered card; "This doesn't look right" sends feedback and asks for another approach |
| Citation viewer | Tap a citation chip | Page image with the cited region highlighted when known; pinch zoom | — | Back returns to the same card |
| Conclusion | `conclude` card | Accept or "I found something else"; then the close-out form | "Saved" with a copyable summary for the FSM | Edit for 24 h or until reviewed |
| Library | Tab | Search box with model filter; recent pages | — | Clear filters |
| Me | Tab | Sign out; sync status; app version | — | — |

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
│ [📄 48TC Service p.88] [🔧 Fix #212]│ ← citation chips
├──────────────────────────────────┤
│  [ 24.6 ]  [VAC ▾]               │
│  [  Hold to talk  ] [ 📷 ]       │
│  [ Submit ]     Skip / can't     │
└──────────────────────────────────┘
  Likely: contactor 45% · capacitor 20% ▸   (collapsed hypotheses)
```

## States

| State | Treatment |
|---|---|
| Empty: no jobs | "No jobs assigned. Create one to start." with "+ New job" |
| Empty: no manuals for this model | Session still allowed; banner: "No manuals for this model. Answers will be marked unverified." Lead sees an upload prompt |
| Empty: library | "Upload your first manual" (lead) / "Ask your lead to add manuals" (tech) |
| Loading: step card | Skeleton card plus live progress lines from SSE ("Looking up fault code E33… Reading 48TC Service p.88…"); a "Still working" note after 10 s; cancel available |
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
