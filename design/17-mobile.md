# 17 Mobile clients, offline work and design system

## Native field apps

The release targets in [`apps/native`](../apps/native/README.md) use SwiftUI
on iPhone and Kotlin with Jetpack Compose on Android. Each target owns its
screens, device integrations, validation and transport. The apps share the
unit catalog, data use explanation and branded artwork. The [API contract](openapi.yaml), safety
rules and field workflows below apply to both targets. The Expo-specific
source paths, schema and web checks describe the earlier client.

Use the same rounded mark and visual size in the phone headers. Keep the
system launcher artwork separate. On sign-in explain that a six-digit code
comes by email. On a 375 × 667 point iPhone at standard text size, fit help
and Data & privacy below the primary action without scrolling. On Android
measure the email form and both help actions inside the system bars before
sizing the photo. Omit the photo if it would clip a control. Keep the
editor mounted while the keyboard opens and closes.

### English messages

Use the corresponding message groups in
[FieldKit](../apps/native/ios/Sources/FieldKit/Messages) and
[Compose](../apps/native/android/app/src/main/java/com/ductdelta/mobile/messages)
for visible labels, accessibility text and errors. Use named functions
for sentences with values. Give a system-specific action its own name.
Both clients use the same titles, independently of the identifiers for
drafts, navigation, requests, anchors and report data. Changing a heading
must leave saved work, the meaning of a chart and its scroll target intact.

### State and access

- `FieldModel` owns the navigation stack and forms. `Workspace` owns the
  authenticated account, durable changes, read copies and server receipts.
  Scope work to the API origin, tenant and user. Reject callbacks from an
  earlier login. On expiry, lock local work for the same owner. Explicit
  sign-out warns about unsent work and removes it.
- When restoring an account, finish the account check and pending replay
  before showing work. Then let the technician select a job from a saved
  personal Day while the current first page loads. Put Checking saved jobs
  in the date position. Keep the ordinary offline label without attempting
  a second list request if the account check already found no connection.
  Replace the saved list even when the live list is empty. Clear the
  shortcut and list on refusal. Opening a job, switching scope or starting
  a newer request prevents a late list from replacing that screen.
- When a job, diagnosis, log or report takes more than 250 ms to open,
  look for a matching copy assigned to this technician. Show a dated
  summary under Checking for updates. Keep this separate from the live
  record and its actions. Show the original equipment for a past log.
  Omit check instructions, private notes, pending work and draft inputs.
  Clear the summary when the request ends or the technician leaves.
- While opening the local store or checking an existing session, show the
  DuctDelta mark, progress and Checking access and saved work. Keep sign-in,
  job details and navigation hidden. Offer Retry if local recovery fails.
  A mandatory update takes precedence over the progress message.
  Android reports a fully drawn activity after access checks and blocking
  requests finish. The preview also logs the elapsed milliseconds without
  account or job details.
- On iPhone keep login material in Keychain, bound to an installation marker.
  Store private files under protected Application Support, excluded from
  backup. On Android keep encrypted records in the no-backup directory with
  a key held by Android Keystore. Drop denied records and their dependent
  views. Rebuild visible search rows from the authorized directory on Back.
- A link names a destination. Resolve its parent and obtain current access
  before showing detail. Ignore unrecognized actions, mismatched records
  and preview links in Release. A technician must review the active unit,
  assignment, step and any conflicting work before a write.
- A site or unit directory refusal applies to the entire picker, including
  later pages and other terms. Only a fresh authorized list can bring it
  back. Keep work on individually authorized visits intact. A job search
  refusal is scoped to the requested words and assignment filter.
- Each platform writes the draft and outbox changes for a local operation
  together. Stage media privately before referencing it in this journal.
  Keep the original request ID until a matching receipt arrives. Verify
  the submitted event fields, including units, flags and the replacement
  in a correction. Resolve provisional event references against the saved
  visit. A mismatched success leaves the original waiting and the saved
  log unchanged. Retry after reconnect and on return to the foreground.
  Keep unconfirmed work visible in Sync, with explicit recovery for conflicts.
- During a mandatory update verify the saved queue and drafts against the
  active account before displaying counts. Show the latest recorded change
  or reading save in the company time zone. Leave job names, draft text
  and addresses off this screen. If storage is unreadable, say so.
  Only a published build with its listing configured can offer an update
  link. Construct the Apple link from the numeric app identifier and use
  the production package for Google Play. For private distribution or a
  failed handoff, direct the technician to the company administrator.
- Show the platform, app version and exact build on App details. Keep the
  bundled font license available there without a network connection.
  Make Data & privacy available before sign-in and on App details. Bundle
  one offline explanation of work data, queued changes, optional media,
  service providers and who to contact. Leave Done visible while scrolling.
- The public privacy notice covers both apps. Explain offline drafts, queued work,
  sign-out, optional media, the Maps handoff and how to request deletion. Verify
  the published page without signing in before distributing either app.
  Without JavaScript the header scrolls with the page and Menu links to
  the footer so the notice stays readable on small screens.
- List signed-in devices from a live response only. Identify sessions by
  platform, company-local sign-in time to the second, and a stable number
  for ties. Never offer the current phone as a remote sign-out target.
  Retain the selected time during an offline review. A rate limit requires
  another tap. Confirm removal, including after a lost response, by reading
  a fresh list with the same current session. Restart the countdown clock
  whenever the phone becomes active, including a cold launch. Recalculate
  the remaining time from each deadline before refreshing the screen.
- Save a local draft after 250 ms without edits. During continuous input,
  schedule a write no later than one second after the first unsaved edit.
  Save the latest fields together. Leaving the editor or backgrounding
  the app still requests an immediate write. Only a successful write
  counts as saved. Drafts stay private to this phone.
- Warn separately about local drafts and changes waiting to sync before
  sign-out. Offer Saved drafts or Check sync for the work on this phone.
  Choosing either cancels the sign-out review. Start over on New job
  requires a second choice between Keep draft and Discard draft.
  Show a native alert on iPhone so Keep draft and Keep editing remain
  explicit choices even where the system hides a popover’s cancel button.
  On Android let the full warning and actions scroll as one dialog.
  For the longer repair preview, keep Go back and the save action visible
  below the scrolling details when space allows. Fall back to scrolling
  the whole dialog in very short windows. At enlarged text sizes each
  row fits its own labels. Give actions at least
  48 dp of height, including when one choice wraps onto two lines.
  On Leave this issue, put Save for later and Keep editing above Discard
  changes. Keeping the editor open preserves the typed issue and photos.
- On an open job, unit, visit, log or service report, mark a saved copy
  above the details. Use the copy’s own save time in the company time
  zone, adding the full date outside the current day. Omit a missing or
  invalid timestamp. Keep the status with the queue count. Both lines
  form one full-width Sync button, including the space between the lines.
  Let the work order number and status grow vertically with the text.
  On iPhone keep the reference and status in one full-width accessible
  row. Use the monospaced font’s natural spacing so the last letter fits.
  When coverage drops, keep the copy marked until that record is confirmed again. Never
  mark a different record, pending job, unsent form or refused change.
- In Sync distinguish Waiting to send, Awaiting confirmation and Needs
  attention. Save the attempt on the phone before sending a batch, without
  changing the API body. An interrupted send stays unconfirmed after
  restart or upgrade. An explicit dependency hold returns to Waiting to
  send. Only show Sync now while work remains to send or confirm.
  In Profile and Sync, reserve All changes sent for a connected phone
  with a recorded send, no queued changes or drafts and earlier work
  accounted for. Label drafts Only on this phone. With a draft and an
  empty queue, keep No changes waiting in Sync across reconnection.
  Match a queued visit to just one current job before showing its site
  and serial. Use saved company time and the original queue order to
  distinguish entries. Keep voice answers separate from voice notes.
  Round clip lengths to seconds and label a shorter clip Under 1 s.
  Show the selected reason using the words on the check, alongside any
  note. Keep both available after a refusal. Show the replacement value
  for a correction. Keep private text out of titles and discard labels.
  Leave out impossible lengths. Give discard a quiet trash action. Name
  the specific entry for a single change or the assignment for a group.
  Repeat the group count and warn if a server receipt is still pending.
  Bind a discard or retry to the exact
  queued work and sign-in that the technician reviewed. Mention the
  saved site choice when removing a new job. Warn that local removal
  cannot undo a change the server may have received. Retry only the
  first eligible refusal and its held dependants, stopping at the next
  independent refusal.
- An expired upload needs a specific, per-change server receipt. Keep
  the attachment on this phone, clear only the expired key and wait
  for the technician. Check the saved assignment, job version and
  unit selection again before re-upload. A refused visit photo keeps
  its original key. Never move a step photo to a later check.
- Label a saved form from the current assignment or a pending new job.
  Use site and work order, then serial and company-local opening time to
  distinguish similar visits. A changed unit or assignment removes these
  details. Withhold the site, work order and serial from the row and
  discard prompt if the saved assignment is inactive or the company
  differs on the job, assignee, equipment or diagnosis.
  For report edits, check the original visit and the job’s report
  history first. Distinguish unsent edits from a report changed elsewhere.
  Keep readings, address, fault and notes inside their forms.
  Show a damaged entry without a navigation link and preserve the others.
  Keep opening the draft visually primary. Use a separate red trash
  icon and text with a 48-point or 48-dp target. Include only the
  authorized row label in the spoken action and discard confirmation.
  When these labels still match, append a draft number such as “Draft
  1 of 2” in all three places. Keep the order stable after a restart.
  Sort versions and step sequences numerically within the same form.
  Drop the number when only one draft bears that label.
  Discard only the precise stored copy the owner reviewed, during the
  same sign-in. A changed draft, receipt or new session ends that review.
  Group draft readings by visit and order them by card sequence. Show the
  actual step number. Reject a reading link if its unit is incompatible
  with the saved check. When another phone answers the same check, compare
  the unsent digits with the recorded reading, correction or skip. Never
  reopen the keypad for that check. Recheck both values on discard.
- On iPhone, open secondary visit actions and the Day job picker with
  standard buttons and scrollable sheets. Keep a single note editor and
  close the active sheet on an account or visit change. Wrap long job
  labels without losing their distinguishing details.
- Use the current authenticated visit and verified evidence for a step.
  Preserve local safety stops even after a failed send or discard. Keep
  unsent observations out of read-only logs. Choosing a preset answer
  keeps any typed observation with its original check for review. Send
  that text only when the technician saves it. Bind corrections to the
  original result. Recheck accepted causes when a delayed decision lands
  and before the technician closes a repair.
- Keep Start diagnosis accessible above the keyboard. Hide it while
  reviewing a recording, after a reassignment or when a visit already
  exists. Only an active, loaded comparison may offer Add new observations.
  Keep discarding or closing without diagnosis separate from the footer.
  Prefill the editor with the work order issue on first entry. Use the
  current text for diagnosis. Clearing the field disables Start diagnosis.
  Offer Use reported issue when the text differs. Restore an empty field
  directly. Confirm before replacing an observation and preview the
  original issue without truncating the text to be restored. Keep photos,
  voice, and the other repair fields. Closing without diagnosis stays
  secondary even when it needs a separate confirmation.
- After attaching an issue photo, show its position and bring the new
  preview into view. Open it at full size with zoom and previous / next
  controls. Read draft images from local storage only. Recheck ownership,
  job assignment, unit and slot each time the viewer loads a photo.
- Keep a photo review in memory until the user discards it or local storage
  succeeds. The review belongs to the account, route, purpose and inspection
  step that opened the camera or picker. Recheck the assignment and the
  original unit before saving, including visits without a unit snapshot.
  A photo answer requires that same delivered inspection on an active
  diagnosis. A visit photo remains independent of the current check.
  If the destination changes during review, disable saving and explain why.
  Keep the preview and typed draft. A cancelled picker or older callback
  cannot replace another preview. Only committed captures survive process exit.
  Offer a draft observation as an optional photo caption only if it fits
  the 500-character limit. Saving just the photo leaves the draft intact.

### Field interactions

- In Profile, show a single readable sync status and any draft count.
  Keep draft storage distinct from delivery. Prioritize changes that need
  attention, group work shortcuts together, and separate Sign out from
  everyday navigation.

- Single-choice controls reserve a check indicator in both states. Let
  choices wrap with text size, keep the whole row tappable and expose
  the selection to assistive technology. Use vertical chevrons for
  disclosures and a forward chevron for navigation.

- Present the available customer update in its own panel with an explicit
  copy action. Place office notes behind a separate disclosure. Recheck
  the report before copying and keep each result beside its own button.
  Enable manual selection for that message only if the checked clipboard
  write fails. Clear the feedback when the office disclosure closes and
  collapse it when the report revision changes. Copying sends nothing.
  Check the signed-in company, visit, equipment, confirmer and saved
  revision before a copy. A reopened job keeps its earlier report label
  even if a report reply still calls it current. Never show a customer
  update from a saved fallback. Offline office copy requires a matching
  local report. Show a newer copy for review and withdraw a missing one.

- A new save earns a Report synced receipt and one system confirmation
  haptic only after a matching, current server report loads. Match the
  submitted repair ID and the job or diagnosis that closed. Respect system
  motion preferences. Cached reports, edits, earlier visits and queued or
  refused saves never trigger the receipt. Open the specific Sync item for
  a queued repair on both phones. Keep callback review separate from the
  service check performed on site.

- Keep the report in one scrollable form with three sections for the
  repair, service check and additional details. Review the cause, work
  and selected check in the existing confirmation. Keep safety and sync
  warnings first. Limit each preview to 96 Unicode scalars and exclude
  team notes and answers from the other service option. Submit full values.

- Use the same target and tolerance scale on the check and keypad.
  Draw a continuous band between the range limits, even if no tick falls
  inside. Keep the needle clear when it meets the target by hiding just the
  overlapping target dot. Keep the band, scale ticks and expected value.
  Use blue for a reference, mint for a reading within tolerance,
  and amber for one outside. Pair the reading with text and use the same
  verdict for the follow-up bar. Never infer a pass from a missing tolerance.
  Use a backspace key labeled “Delete last digit” for a one-digit correction.
  Reserve a plain X for clearing or closing a control.

- Reserve the navy Day panel for the active visit. Keep its safety message
  and next check ahead of the issue. Fit the address and manual status on
  one line when space allows and wrap them in full otherwise. Group other
  jobs in divided rows. Show a two-line issue preview and a compact unit label.
  For repeated sites show the address, equipment and full serial even with
  distinct order numbers. Distinguish repeated calls on the same equipment
  with a time or sequence. Read the full serial to screen readers. Keep assignments
  in team view, pending states and correction actions visible. Show the
  complete issue and address in the work order.
  Keep New job in the same place with a cobalt outline on white. Reserve
  the solid fill for the main action, including Continue visit and Review
  safety stop. Apply the same distinction in the Android navigation rail.

- On an empty Day, offer New job even offline. Only suggest Refresh when
  connected. A saved list with no rows says nothing about live assignments.

- Keep Android status icons dark on the white field workspace. Use dark
  navigation icons on white except in Android 15 night mode, where the
  system can leave pale buttons on white. Give those buttons a navy
  background. Each button needs at least 3:1 contrast against the bar.
  On Android 15 and later, dim only the workspace behind a dialog, including
  the date picker. Keep the status and navigation bars on their original
  background. Leave the dialog in its own window so Back, the keyboard
  and screen reader focus work as usual. The keyboard
  and photo picker follow the phone's own settings. On iPhone use light
  system indicators over the navy full-screen photo viewer. Restore dark
  indicators on white when the viewer closes. Cover the standalone photo
  and the gallery when the scene becomes inactive.
- Move Day, Library, Profile and New job into a leading navigation rail
  on Android when the space inside the system bars is at least 456 dp wide
  and less than 400 dp tall. Leave at least 360 dp for the field content.
  Keep the active visit action pinned on Day. At 568 by 320 dp with 200%
  text, scrolling to a safety stop must reveal its whole message above
  Review safety stop while offline. Use the bottom bar at other sizes.
  Keep the same order and accessible names in both layouts. Day is a
  selected tab while New job remains a button.
- On Android reserve space for the offline alert, navigation and the active
  visit on Day. If the remaining height cannot show a complete safety
  instruction, let the title bar and Sync message scroll with the jobs.
  Keep Review safety stop within reach. Reserve space for the alert
  before a loss of connectivity so a new status cannot change how
  the list scrolls. On windows under 400 dp high abbreviate the weekday
  and month and trim padding around History and Choose job. Keep both
  touch targets at least 48 dp tall. If the system bars leave too little
  height, trim the space above the date and around the pinned action.
  Keep the action at least 60 dp tall. On a 568 by
  320 dp phone at 200% text, keep Your day, Choose job and Open profile
  entirely above Continue visit with gestures or three buttons, including
  when offline. If the first card can fall below the
  fold at that height, show the active site beside the app mark on Day.
  Use the same verified visit as Continue visit. Restore the wordmark when
  there is no active shortcut.
- On Android use compact navigation labels below 388 dp of usable width.
  Leave breathing room on both sides of New job as text grows. Center
  each line of the pinned Day action. Draw the forward arrow only if
  the title leaves room for the entire icon and its 10 dp gap.
- With the Android keyboard open, fit the focused form label and as many
  lines as the usable height allows. Respect the text setting. Longer
  entries scroll within the field until the keyboard is closed. Measure
  the editor's line spacing with the user's font setting. Use a smaller
  gap beside the focused label before allowing it to scroll offscreen.
- In New job, Start diagnosis, Repair report and Edit report on Android,
  scroll the title and Sync with the form when the software keyboard
  leaves too little room for a label and an input. Keep the action above
  the keyboard, including during a retry. Use “Add to visit” for “Add new
  observations to visit” when space is short. Preserve the full action
  name for assistive technology and restore it when the keyboard closes.
  With 200% text and 161 dp available above the keyboard, keep Confirmed
  cause, one input row and Save offline visible together.
- While typing a repair, give the current draft status one line beside
  the equipment. Keep the full explanation accessible and restore its
  visible text when the keyboard closes. Saving the draft must not shift
  the active field while the technician types.
- Label Work performed with “Customer update” on new and edited reports.
  Keep that audience visible when typing, even if the keyboard covers
  the reminder about private notes. Where the full label would wrap,
  show “Customer update” and keep the full field name for assistive
  technology. Keep the name “Work performed” in report summaries.
- When editing a visit or repair on iPhone, show the label and the whole
  focused field above Done or Save, including its bottom border. Allow for
  the suggestion bar. Measure wrapped labels at the selected text size
  before choosing how many lines to show. A short field can scroll within
  its border. Include the correction when one appears. If the group
  cannot fit, let the technician scroll. Stop centering as soon as they drag.
  Align Done with the trailing edge of the form at every text size.
  Keep the margin tappable so the keyboard can still be dismissed there.
  Use “Report” when the repair or edit heading would need a second line.
  Keep the full title for VoiceOver. Let warning text grow to the selected
  size while limiting the decorative triangle to XXXL.
- Keep Cancel and Save edits the same height. Leave 8 pt between the
  targets on iPhone and 8 dp on Android. Stack the actions at accessibility
  text sizes on iPhone or when the two labels cannot fit side by side on
  Android. Keep the countdown readable when the server asks the phone
  to wait. Reserve enough width for the entire countdown on Android so
  changing digits cannot move Cancel between rows.
- For a server wait on starting a diagnosis, identifying a unit or
  editing a report, count full elapsed seconds from the response.
  Keep the remaining time on the action. Do not repeat the initial
  duration in a warning that stays on screen as the time changes.
  Clear the wait message at expiry without clearing a later error.
  Require a new tap before retrying.
- Submitting a manuals search dismisses the keyboard, including after clearing and
  retyping a query on Android 8. Move focus to the results heading after
  an explicit search. Leave focus in the field while typing for local matches.
- When a short Android screen has enlarged text, first reduce the sign-in
  margins, then the padding inside the email field. Preserve the chosen
  type size and the native cursor. Keep a short error and Send code visible
  while typing. On dismissal restore the full error above the action.
- On iPhone make the whole 48-point square around each toolbar button
  tappable. Keep the symbols at their usual size and the actions separate.
  Include the space around Search, Back, Refresh, the visit and job tools,
  Close and Hide keyboard.
- In Find a job, hide stale matches immediately. After 250 ms without
  typing, request the current assignment scope. Show matches from the
  saved directory while offline or after 400 ms without a reply. Replace
  them with the live result, including an empty page. Keep local site
  matches on unsent jobs. Refused queries never reveal a saved preview.
  Each edit or retry supersedes earlier replies, including a repeat of
  the same query. Keep the field editable in the header during the
  network check. Open it from Day or History with the current scope.
  Use company time for the opening, closing or cancellation date.
  Show the timestamp at the top of each match, before the fault text.
  Keep short faults intact. For a fault over 140 characters, show the
  matching text in context, including the complete query even when it
  occurs near the end. In History or when another field matched, show
  the start of the fault. Mark a shortened ending with an ellipsis.
  Opening the job still shows the full reported fault.
  Put the full serial directly under the site, ahead of status and address.
  Read it as “Serial number” and omit the line when there is no serial.
  With the keyboard open, the first short site and serial must fit on a
  320 dp phone with 150% text. Keep the make and model in the result.
  A single tap on the result, including its padding, opens the job and
  dismisses the keyboard. Keep an unsent correction as a separate action.
- History opens in the selected Day scope. Show saved visits during a slow
  check, including jobs from other saved pages. Sort offline by completion
  time, falling back to the opening time. Keep the first page if connectivity
  drops during a live page request. Show more must never append an offline
  first page to a server cursor or bring back a reopened visit.
  Keep the serial on its own line. A tap opens the matching current report
  or, when unavailable, the work order. Back returns to the same scope.
- On short portrait phones put the company-local date and History beside
  the app mark, ahead of Search and Refresh. Give the active visit the
  extra row. Keep the full date available to screen readers when the
  displayed date needs to use an abbreviated month or omit the weekday.
  On iPhone at accessibility text sizes, keep the date and a labelled
  History icon beside Search and Refresh. While checking the saved list,
  show Saved with a progress indicator in place of the mark and announce
  Checking saved jobs. Keep the same header height when the date returns
  so that a refresh with the same jobs leaves the active job in place.
  If the complete title, job count and profile cannot share a line, move
  the job picker below the title. Leave room to tap the active job above
  Continue visit on a compact portrait phone. Scale the active site as a
  heading at accessibility sizes and let long names wrap in full.
  Leave the existing active-site header on short landscape windows.
  Give the active work order and status a full line on Android, with the
  chevron beside the site. Keep the current step clear of Continue visit
  even on a 320 dp phone with 150% text. Preserve vertical padding when
  the step wraps so its tap target stays distinct from the saved time.
- Day highlights one active visit and gives the technician a job picker.
  Distinguish similar calls with equipment, serial, site and precise opening
  time. Keep the continuation action available from the top-level screens.
  On iPhone the whole action, including its side padding, responds to
  one tap. The pressed outline is decorative.
  On Day, another job can scroll directly above the pinned action. Put
  the active work order beside the action when the complete reference
  fits on one line. Never shorten the action or the work order to make it
  fit. Keep the site and work order in the accessible description. Leave
  the general Sync action without a work order.
  Maps and Copy address act on the displayed site only after a tap.
  On iPhone give History, both address actions and the photo controls
  at least 48 points of touch height. Include the space above and below
  the lettering in the button.
- On the meter, convert the tolerance directly as a difference, without
  adding it to the target. Compare in the original unit before rounding.
  Round display labels to three decimal places with ties away from zero.
  Keep a nonzero target or tolerance that would round to zero. If both
  limits would display as the same number, show the target and tolerance
  with ±. Keep an absent tolerance distinct from zero. For an
  out-of-range difference that would round to zero, say Less than 0.001
  with the selected unit and direction. Preserve the entered reading.
- In an active visit, give the read-only log, note entry and More actions
  separate toolbar buttons. Use the shorter Visit title when text grows.
  The site heading and unit stay together above the check.
  Keep the model and serial on one line when they fit. Otherwise start
  the S/N label and serial on the next line, without a dangling separator.
  Read the full equipment name and serial number once to screen readers.
  In a narrow Android window, give each visit control its full 48 dp.
  Use the outer margins for the title before reducing it to 16 sp.
  If even Visit would split across lines, put the title below the controls.
  On Android, opening a visit note from either entry point places the
  cursor after the entire draft, including trailing spaces. While editing,
  preserve the technician's selection and the keyboard's composing text.
  With the Android keyboard up, keep the active line, Close and the whole
  Save note or Retry draft button visible on a 320 × 568 dp phone at
  200% text. In landscape, put the controls beside the field when there
  is too little room below it. If gesture navigation leaves less than
  104 dp above the keyboard, put the field, action and Close on one row.
  When the keyboard hides the explanation, show Team note above
  the editor or beside it. In the single row use Save for team so the
  audience stays visible after typing replaces the prompt.
  Keep the field label for TalkBack. Mark a failed write on the field
  and Retry draft, announce the storage warning and show the full message
  when the keyboard closes. Keep the cursor in place as the layout changes.
  Back hides the keyboard first. Keep the draft open for review and
  let a tap resume typing. The visit stays out of reach while
  editing. Close removes the keyboard and restores the open step and
  scroll position on the same visit.
  On iPhone, fit the active line and the whole action above the keyboard,
  including at the largest Dynamic Type setting. When either entry point
  opens an existing note, keep the insertion line visible as the keyboard
  arrives, even after a restart. Let the technician move the cursor without
  resetting the selection when the keyboard changes. Keep Hide keyboard and
  Close in reach. Show storage guidance beside those controls when a
  draft write fails. Keep the full explanation and action name for
  VoiceOver. When the keyboard leaves too little room for the draft
  explanation, use Team note as the heading and keep the explanation
  on Save for VoiceOver. Hiding the keyboard restores the larger
  editor and full explanation for review.
  On both phones label the field on the visit “Observation · Team note”.
  If it would wrap, show “Team note” and retain the full accessible name.
  Keep the audience above the field even when the draft has text.
  In the separate editor use the short Team note prompt.
  Explain that closing keeps the draft on this phone and that
  saved notes go in the team's visit log. The office transcript includes
  these notes. Keep them out of the customer update.
  Try to save the draft locally as soon as the editor
  closes. If storage is full, keep the text and offer Retry saving draft
  in the editor and on the visit. Retrying writes only to the phone.
  Save note queues one observation. Ignore late keyboard changes from a
  dismissed editor, even if the same technician has reopened the same
  visit. Keep other drafts on the visit intact through a retry or restart.
  Check the current assignment, login and pending changes on each edit
  without rebuilding the event log. When merging unsent work with the log,
  keep all readable safety stops. A broken row or a decision out of order
  invalidates the instruction, accepted proposal and repair comparison,
  even after replay. Use a correction only after its source reading.
  Name the dedicated log once in the navigation bar. Pair Read only
  with the diagnosis status. Ending a diagnosis leaves the job open,
  so distinguish it from closing the visit.
  In the read-only log, distinguish **At diagnosis** from **Current unit**.
  With no snapshot, show the linked unit only for the assigned, matching active
  visit. An ended visit never inherits today's unit.
- Explain that tapping a preset answer submits it immediately. Give two
  short answers equal space on one row and stack longer options or larger
  type. Keep Skip or report a concern ahead of typing, voice and photo
  entry. Opening the reasons dismisses the keyboard and preserves the draft.
- Offer Skip this check and Report a concern together. Mark the selected
  task with a check and border, separately from the reason choices. Give
  both tasks equal space. Stack them when larger type or a narrow screen
  needs more room. Show one set of reasons and one submit action at a time. Switching between them must
  neither queue a change nor erase the optional details for this step.
  When the form reopens, prioritize a safety concern saved for this step.
  Explain before sending that a safety stop ends guided checks for the
  visit and does not contact a lead. Apply the stop as soon as it is saved.
  A selected reason is still a draft until the technician sends it. Warn
  before ending the diagnosis or closing a repair if that would discard an
  unsent safety concern. Check the visit and job together. Never interpret
  an answer or note as a safety code. Keep private details out of the
  confirmation. Cancelling the confirmation leaves the draft intact.
- In the visit log, keep each decision with its proposed cause when loading
  older entries. Mark an unsent decision as waiting. Distinguish a coded
  skip or feedback reason from a typed explanation for rejecting a diagnosis.
  Preserve equipment codes, capitalization and line breaks in comments.
  Show only the fields intended for the event. Never show internal metadata.
- On a measurement step, keep the title and instruction together. Give
  Enter reading and Skip or report a concern room on the first screen of
  a short check. Show the expected value beside its label if both fit.
  Let it wrap beneath the label for a long range or larger type. Scroll
  longer instructions and warnings without shortening the safety text.
- For a reading, show the expected range, unit and exact entered digits.
  On a compact screen use the linear scale and keep the sign, decimal,
  correction and save controls in reach. On Android at standard type,
  keep the full 60 dp Save reading button and all twelve 64 dp keys
  visible together for an ordinary reading at 320 × 568 and 360 × 640 dp.
  Resize the window in both directions with a reading in progress. Fit
  the header, keys and Save to the new space without tapping or scrolling.
  At both sizes, keep those targets fully visible through 200% text,
  including offline and with three-button navigation. With 490 dp of
  usable height, keep the scale at standard text size. In short portrait
  windows, use the space beside the three columns of digits for the unit,
  adjustments, Help and Delete. Keep each control at least 48 dp wide and
  tall. Keep the unit beside the value and give the prompt its own two
  lines so switching units cannot change the position of the keypad.
  If the scale would push Save below the screen, keep the exact
  target and result in its place and show the scale in Help. Leave room for
  two lines of step text before restoring the taller readout or toolbar.
  On a short, wide Android screen, put the reading, controls and Save
  beside the keypad. At 568 × 320 dp show the digits, all twelve keys
  and the full Save button at standard text size, online and offline.
  With gesture navigation the bottom bar takes space below both columns.
  Tighten the gaps inside the readout before cutting into a target.
  Allow scrolling for warnings and enlarged text. Keep Help full width.
  Bring back the full readout and spacing before the separate toolbar.
  Keep the number keys in place when the connection drops or changes
  start waiting. On Android, reserve the same space for the expected value
  online and offline. Fit the status inside the toolbar when it returns.
  Check intermediate text sizes, including 115%, as well as both ends
  of the range. Keep the visible keys steady while switching
  between Fahrenheit and Celsius even with 200% system text. Fit the
  adjacent labels first. Allow long quantities and counts to wrap if
  necessary to show every digit. Use the meter toolbar for the Sync button.
  Where Android shows Back inside the display, put Sync next to the scale
  so the reading keeps its full width. Show the network state and pending
  count, keep a 48 pt or dp touch target and read the full status aloud.
  Opening Sync and returning must preserve the reading and its unit.
  When the value cannot be saved,
  show the correction beside the reading as well as above Save reading.
  Use light red (#FFACA8) on the navy meter and keep the keys in place.
  Show the first digit beyond the 15-digit limit so it can be deleted.
  Reserve the empty entry prompt for a blank field or a sign alone.
  A changed unusual reading requires
  fresh confirmation. A different step cannot consume a saved reading.
- Offer hands-free and held recording. Explain whether the take will be
  transcribed as a symptom, submitted as an answer or saved as a visit note.
  Slide-away, interruption and a cancelled permission request must discard
  the attempt. At 59 seconds, let the technician review or discard
  the recording. Measure elapsed time from the start of the take
  so a delayed screen update cannot push that choice past the cutoff.
  Name temporary voice clips for their launch and take. When reopening,
  remove only abandoned native clips from previous launches. Never sweep
  saved evidence or the current recording. Protect the file on iPhone
  before starting the microphone.
  Before storing a voice clip, note or earlier answer as a note, recheck
  the sign-in, assignment, equipment and visit. Bind a voice answer to
  the exact reviewed question. A pending instruction cannot authorize any
  answer, even if it arrives before submission. A changed check, safety
  stop or pending transcription blocks another voice answer.
  A visit note stays independent of the question. Keep typed drafts intact.
- Keep typed observations and corrected transcripts separate until approval.
  Give Append and Replace distinct labels. Omit Append for an empty field
  or matching words. Confirm before replacing a technician’s own edits,
  including when the work order had no issue. Require nonblank words and
  the pending recording. Count the line break when checking the combined
  4,000-character limit. Preserve both inputs if a choice would exceed it.
- Bind manual references to the verified equipment model. Identify the
  selected manual when searching and preserve short codes and punctuation.
  Distinguish missing pages from unavailable scans. Local text and diagrams
  remain usable across a restart without a connection. In a saved manual
  lead with the page type or page number. Give the page number and local
  status their own line below a named section. Keep the manual title in
  search results. At larger text sizes stack the two page controls.
  Return to the chosen result, including after turning a page. Match the
  exact part, fault or page when it still exists. Forget the selection
  when a filter or the query changes. On iPhone, when the list lays out,
  scroll to the same selection once for that layout and only while
  it remains active in Library. On Android measure the list after its navigation
  controls and visit shortcut take their space. Center the selected row
  when it fits. For a taller row start at its heading and saved status.
  Recheck the selected row after placement in case the space changed.
  On both platforms show the result while the current visit loads.
  Recheck when that visit arrives or fails. A shortcut can shorten the list or
  take space above the selected page. Stop automatic positioning as
  soon as the technician drags the list.
  Clear search resets the manual and page type and keeps the chosen
  equipment model.
- For a refused new unit, keep the returned site and equipment details
  only for a different unit with the same manufacturer and exact serial.
  Apply the same check to a conflict imported from the earlier phone app.
  Compare the original selection, job version and assignment. Only a
  single dependent first manual report or its matching unfinished draft
  can move with a reviewed replacement. Keep all other work separate.
  Preserve unfinished amounts. An unrecognized field, attachment or
  reference to a missing supply row blocks the transfer.
  A single manual draft from the earlier SQLite store can be copied
  after the same review if its job and original unit still match.
  Show the copied fields, recheck the exact source and leave its original
  in Saved drafts. A second draft or queued report blocks the copy.
  If an older selection has no preview, show the saved site only
  when its site ID and job both match. Bind the confirmation to that
  address. If the site, model or both differ, name those differences at
  the start of the confirmation. Use the same checks as the comparison
  above the report, including site IDs when the names match. Repeat the
  destination model, serial, site and available street in the confirmation.
  When linking removes a local nameplate photo, name the removal on the
  action itself and use the destructive style on both phones.
  On Android keep both choices in view while the comparison scrolls,
  including at 200% text on a 320 × 568 dp phone. Indicate the position
  in long dialogs. When a photo would be removed or there is too little
  space to read the details, let the actions follow the warning.
  On confirmation recheck the equipment and assignment online. Replace
  the failed group with one new selection in the same local write that
  preserves the draft. If linking will remove a local nameplate photo,
  say so and use the destructive action style. Release the reviewed local
  photo only after that save.
  The technician must check and submit the report again.
  Offer Review matching unit on the job and in Sync. Stack the two sites
  and equipment labels, flag different sites or models, show the full
  draft, and make the reviewed nameplate available to enlarge on request.
  In read-only draft reviews identify any text kept for the unselected
  service result as draft text. Leave it out of the submitted report
  and the normal copy of a service correction.
- If a repair draft has no selected unit on its assigned job, show the
  saved site and Check unit in Drafts. Open the work order first. Put
  View repair draft above Identify unit, with the unfinished report
  available read-only until the correct unit is selected. A changed
  assignment removes access to the report and the saved site.
- Inside New job, give the site picker the full form area. Back or Cancel
  search returns to the original issue and site. On return, dismiss the
  search keyboard and show the chosen address above the footer. Direct
  Android focus to the Site heading so the original issue stays closed.
  Focus a new site's name only when requested. While typing, put matching
  addresses ahead of New site and Cancel search. Changing a site name,
  manufacturer or model clears the earlier identification results.
- On New job, keep the relevant action above the keyboard. Search sites
  while choosing a site. A failed draft write replaces the action with
  Retry saving draft. A successful local retry clears its warning and
  never creates a job.
- On a new work order, visit, reading or repair, if saving a draft fails, Retry
  must write only the local draft. Back offers Keep editing and Leave
  without saving. Check the form, revision, current account and latest text
  again before leaving. Keep the earlier durable copy.
- If a diagnosis starts after a manual draft, open the earlier work for
  review. Keep unfinished entries. Moving it into the diagnosis needs
  confirmation and rechecks the owner, assignment, history, unit, visit,
  changes waiting to sync and both drafts. Keep a reopened job separate.
  A move never accepts a proposed cause, confirms service or sends a report.
  Offer Earlier repair draft on the job, in the visit menu and in Saved
  drafts. Label the current report Resume repair draft. Show a different
  diagnosis symptom separately, with the full text available on demand.
  Clearing an imported symptom uses the diagnosis symptom.
- Bind a pending close, cancellation or diagnosis end to the matching work
  and saved edits on this phone. Keep the binding out of API requests.
  Remove only the matching copies after a verified reply, in the same
  write that removes the queued change. Retain newer edits, other visits
  and the manual report when only the diagnosis ends. Show the same
  reason and note in Sync. If a second phone ends the visit first, let the
  technician copy just the note and discard just the refused end request.
  A refusal never retires the observation, reading or repair drafts.
- Before retiring a repair edit or first close, compare every submitted
  field with the saved report, including cleared notes, fault codes, parts
  and refrigerant amounts. A conflicting reply keeps the original work and
  retry key. A replayed close may return a later revision with edits. Match
  its original technician, unit, visit, supplied symptom and decision about
  the proposed cause before accepting it.
- Say when a repair draft is saving and when it is saved locally. Clear
  the draft if its only remaining values are internal visit and history
  markers. Keep job open saves the last manual edit using the same path
  as Back. Use Save report offline for a queued close and explain that
  the job stays open until the server confirms the repair.
- Keep the report action above the keyboard. Show Cancel alongside Save
  edits after dismissing the keyboard. Cancelling changed work still asks
  before discarding. A report in conflict or a change of equipment or
  revision removes the action until the technician reviews it.
  When large text and the keyboard leave too little space, use Close job,
  Save offline or Save in the footer. Keep the full screen reader label
  and confirmation. Reserve room for the field label and correction.
  On iPhone validate before dismissing the keyboard. When the input
  needs correction keep the keyboard open and center the field together
  with its message above the fixed action. If the system finishes
  scrolling to the caret and obscures a label or warning that fits,
  bring the group back into view once. Allow free scrolling afterwards.
  On fault codes, Add and Return use the same validation, including the
  uppercase character limit. Keep invalid input available for editing.
  Inside Fault codes prompt for the code on the display. Switch to
  Next code only after the list has an entry. After Return on Android,
  keep the next entry visible even if the submitted code wraps and a
  hardware keyboard is in use.
  Fold fault codes, parts and refrigerant separately, showing a short
  value, count or correction on each closed section. Leave private notes
  visible. Open an unfinished code with a restored draft, and reveal all
  sections that need corrections when the technician tries to save.
- Recheck the saved work order when submitting a follow-up. A change of
  assignment, equipment or revision requires review. A queued close or
  end of the linked diagnosis blocks a new customer commitment even if
  the form was opened earlier. Keep both the follow-up and repair drafts.
  Match all five submitted fields to the draft, including the company
  date. Retire the unchanged draft and retry key only when the server
  returns the same assigned job and equipment at the next revision.
  A retry can return that original receipt.

- Keep customer commitments separate from internal service notes. Recheck
  the current job and plan before copying. An authorized technician can
  copy a clearly marked pending office report in Sync. A refused change
  stays available for review against the original job and equipment.

- Show parts quantities and refrigerant amounts as plain numbers. Keep
  fractions and measured zeros. Mark an absent or invalid amount unavailable.
  Attach copy confirmations to the office notes, customer update or follow-up
  action that was used. Announce the result to screen readers without
  reading clipboard contents. If the clipboard is unavailable, identify
  the text the technician can select for that action.

### Moving an installed app

Use the existing signing identity and application ID for an upgrade. The
separate Debug ID allows side-by-side preview. The native readers inspect the
earlier SQLite outbox for the signed-in owner and offer an explicit move in
Sync. Preserve the original request IDs and attachment bytes. Keep
unfinished fault codes, spaces and commas editable in the input. Only
codes previously committed belong in the list. Remove only
the matching earlier records after durable import. Leave other accounts and
edits made after review alone. Refresh server read copies and manuals for the
new app. Require an in-place signed device rehearsal before publishing.

Run [native checks](../apps/native/README.md#verify) with synthetic data.
The host tests cover the contracts and recovery. The live cases use the Go
server with disposable PostgreSQL. Simulator and emulator walkthroughs check
the screens and a seeded upgrade. The [phone walkthrough](../ops/mobile-acceptance.md#phone-walkthrough)
covers device-only behavior.

## Earlier Expo client

The earlier field app is built with **Expo (React Native, TypeScript)** under `apps/mobile/`,
following Continuous Native Generation (CNG — never hand-editing `ios/` or `android/`)
and `apps/mobile/AGENTS.md`. All API types and runtime validation schemas are derived
from [openapi.yaml](openapi.yaml) (`zod`).

The English message catalogue lives in `apps/mobile/src/messages`. Screens
import named sections from `@/messages`. Keep visible labels, screen reader
prompts, errors and wait messages together there. Format complete messages
with typed functions when values vary. Keep server content, stored values,
route names and API codes independent of the words shown on screen.

## 1. Navigation tree (`apps/mobile/src/app/`)

```text
src/app/
├── _layout.tsx                  Providers (SafeArea, QueryClient, Session, Data, Toast) and a
│                                Stack whose Stack.Protected guards pick update, sign-in or the app
├── update.tsx                   Blocking 426 screen; links to EXPO_PUBLIC_UPDATE_URL when set
├── sign-in.tsx                  Email → 6-digit code (one-time-code autofill)
├── (tabs)/
│   ├── _layout.tsx              Day, Library, Profile and New job. Profile flags rejected changes
│   ├── index.tsx                Day, current visit, assigned work and recently closed job
│   ├── library.tsx              Search with model filter; today's models; saved pages offline
│   └── me.tsx                   Profile, saved manuals, device access and sync status
├── find-job.tsx                 Search current and past visits, including saved jobs offline
├── history.tsx                  Past visits with a shortcut to the saved report
├── profile/
│   ├── devices.tsx              Review sessions and revoke access
│   ├── drafts.tsx               Resume work saved on this phone
│   ├── about.tsx                App version and account details
│   └── sign-out.tsx             Check pending work and confirm sign-out
├── job/
│   ├── new.tsx                  Modal: reported fault (quick chips) → create, offline too
│   ├── [id]/index.tsx           Job: unit card, primary action by state, cancel while empty
│   ├── [id]/identify.tsx        Nameplate camera frame → review/edit fields → confirm asset
│   ├── [id]/follow-up.tsx       Incomplete visit and next customer update
│   ├── [id]/start.tsx           Modal: confirm the symptom, then start the diagnosis
│   └── [id]/close.tsx           Close without session (UC18)
├── session/
│   ├── [id]/index.tsx           Step card, answer sheets, history, hold-to-talk, photo, notes
│   ├── [id]/help.tsx            Question for a named lead and visit receipts
│   └── [id]/close.tsx           Conclusion & fix-record close-out (UC7) + FSM summary copy
├── help/
│   ├── index.tsx                Signed-in lead's or administrator's inbox
│   └── [id].tsx                 Synced evidence, acknowledgement and reply
├── fix/
│   └── [id].tsx                 Fix record with "Copy office notes"
├── asset/
│   └── [id].tsx                 Unit detail + service history newest first (UC17)
├── manual/
│   └── [id].tsx                 Service manual for the current unit, including saved pages
├── page/
│   └── [id].tsx                 Pinch-zoomable citation/manual page viewer + warnings
└── sync/
    ├── index.tsx                Pending changes, last sync and retry
    └── attention.tsx            "Needs attention" rejected offline mutations
```

## 2. Authentication, headers and Expo configuration

- **Token storage:** bearer token stored exclusively in OS hardware-backed keystore via
  `expo-secure-store` (never `AsyncStorage`, never SQLite). On `401 unauthenticated` or
  sign-out, remove the token and profile, clear TanStack Query, and remove the shared
  SQLite read cache and page images. Stop replay and ignore replies from the old session.
  On expiry, keep unsent work, pending files and drafts under the technician's
  user ID **and API origin**. Signing in on a different server with the same
  user ID cannot expose, replay or delete the previous server’s work.
  Only the same account can list, send, retry or discard that work. Explicit sign-out
  removes that account's remaining work after confirmation. Switching accounts never
  transfers or deletes someone else's queue. When upgrading, bind the previous queue
  to its recorded owner. Do not replay legacy rows without an owner.
  Bind the saved profile and device proof to the API origin supplied at build
  time. When a phone's origin changes or an earlier profile has no issuer,
  require a new sign-in before a request can use a bearer token. Never send
  a device proof to a different origin or for a different email. Keep the
  technician's unsent work as for session expiry. Bind older unscoped
  queues and drafts together before removing any credentials. Use the
  origin from a pending sign-out or the previous profile. If the earlier
  app recorded neither, use the configured origin and still require a
  verified sign-in for the same user ID. Never claim an unowned row.
  If a known server changes, tell the technician to keep the installation
  and ask the lead to restore the original connection for earlier work.
  Repeat the guidance on signed-out restarts while another server still
  owns a queued change or a draft. Check only whether such work exists.
  Preserve the issuing origin across interrupted cleanup and retry.
  Never show the prior account or server address on the sign-in screen.
  Changing back to the original server restores access to its work after
  sign-in. Browser storage already belongs to the current website's origin.
  Validate the stored profile and its expiry before restoring a sign-in.
  Refresh the account on startup, foreground and reconnect. On native
  phones check for a connection every 45 seconds while offline or waiting
  to send work, subject to retry limits. Keep saved pages and forms usable
  during this check. A late result must respect a newer account read, a
  screen change or an edit. Revocation and required updates for the same
  sign-in still apply. Use the last
  server-confirmed expiry if the phone loses connectivity, and lock an open
  app when that time arrives. A different role, account or company requires
  sign-in again and removal of the previous access scope's read cache.
  Keep unsent work for its owner. Ignore old requests after sign-out, even
  if their responses arrive after the next technician has signed in.
  Only store the token after its matching profile and device proof are safe.
  An incomplete sign-in requires a new code and never opens an old account.
  A locked keystore offers a retry before another sign-in. Lock the app
  during sign-out. Save a temporary cleanup marker in the keystore before
  removing credentials. It identifies the server and account on a confirmed
  sign-out and never names an account on expiry. After a storage error or
  restart, finish cleanup before opening records or accepting a new code.
  Share concurrent account checks for one sign-in. A short one-second
  rate limit can be retried twice for these checks and for revocation of
  this phone's original token. Lock and clear the phone even when offline.
  If the server cannot confirm sign-out, say so and point the technician
  to Signed-in devices. An already expired session needs no further action.
  Clear the marker last.
  Keep the launch screen visible while SQLite opens, the saved account
  loads and the phone recovers its queue. Never show a blank screen
  between these checks or a previous technician's jobs.
  If local storage fails to open or recover interrupted writes, dismiss
  the launch screen and offer a retry. Keep the queue and drafts intact.
  Show no visits until recovery and the account check both succeed.
  Check the account inside each queued cache read as well as each write.
  A screen from the previous account cannot read the new owner's records.
  Read the queue before declaring work synced or offering sign-out.
  On a read failure show a retry and warn about unsent work on sign-out.
  If only a queue count fails, withhold stale counts and sync confirmations.
  Open On this phone to recheck the count and show any readable changes.
  Retrying this check must not resubmit an edit or replay a confirmed batch.
  Include the draft and unsent change counts in the confirmation heading.
  Profile and On this phone distinguish unfinished drafts from changes
  waiting to send. Show a link to the drafts when present or if the count
  failed. When text is large, show a nonzero draft count with the waiting
  and attention counts so the technician can see all three before scrolling.
  Never claim all work has synced while the draft check is incomplete.
  If the counts are known and the phone is offline, label the Profile sync
  button Offline at every text size. Show the waiting and attention counts.
  The Profile sync button announces the same details it displays, including
  the time of the last sync and the number of saved pages when available.
  Reviewing drafts or unsent changes from sign-out replaces the deletion
  prompt and keeps the technician signed in. Done or Back must not bring
  the prompt back. Return to the new job, equipment, reading or
  repair report through its regular access checks. Preserve manual entry.
  Opening a draft never accepts a suggestion or sends a measurement.
  Refresh after leaving a form and when replay confirms changes.
  The draft list reads the same owner and API namespace as that count.
  Show a saved site or work order only for a matching assignment, a new
  job or a job still being created on the phone. Use the latest saved site
  name. For matching draft labels, put the unit serial on its own line.
  Use the job’s local opening date and time when the serial is missing
  or repeated. Distinguish identical opening minutes as on Day. Mark a
  repair for a different unit as Unit changed and
  withhold the site and serial. Count unconfirmed equipment on a standalone
  repair until the selection is refused. Leave readings, addresses, faults
  and notes inside their forms.
  Validate each saved form before routing to it, including the unit and
  step of a reading. A damaged draft must not hide other work or produce
  a navigation link. Never count a failed read as a successful submission.
  On short screens, put the warning before any decorative artwork. Keep
  Stay signed in above the destructive action even if sync finishes. Keep
  that exit available while rechecking the totals. Disable sign-out until the
  check finishes. With no changes in the queue, distinguish drafts from an
  empty phone while offline and never imply a draft will send by itself.
- **Devices:** refresh the list when opened, after reconnect and on pull.
  Mark this phone. Use the available browser or app clues and show the
  company-local sign-in time of other sessions. Distinguish matching names
  with seconds and a stable order for ties. Include the time in each
  accessible label and repeat it on the confirmation, even when offline.
  A refresh must never redirect the action to a different session. If the
  response is lost, check a fresh list with the normal read retries.
  Respect a rate limit with a countdown. Keep the cancel action available.
  Never retry the removal automatically. Require a new tap after the wait.
  Report success only after confirming that the selected session is gone.
- **Standard headers on every API call:** `Authorization: Bearer <token>`,
  `X-App-Version: <semver from expo-constants>`, `X-Request-ID: <uuidv7>`, and
  `Idempotency-Key: <uuidv7>` on all non-entity mutating actions (`cancel`, `reopen`,
  `close`, `review`, `PATCH`).
- **Browser navigation.** Wait for the next frame before a JSON read or
  a sync batch. Save changes locally first. A reconnect can arrive as
  the page closes. Keep the queue for the next page if the current one
  goes away. Honour cancellation and the deadline during the wait and
  recheck the sign-in before sending. Start other writes and all native
  requests immediately.
- **426 Upgrade Required:** global interceptor opens a blocking update screen linking to
  the App Store / Play Store listing; local unsynced outbox items are preserved untouched
  across app updates. When the API explicitly returns `upgrade_required`, remember
  the retired version with that server's saved login. Keep the update screen
  through an offline restart. Freeze replay, including media uploads. Resume on
  a different app version or if a fresh profile check confirms restored support.
  An earlier, delayed response cannot undo the refusal. If a reply arrived
  while replay was frozen, resume the unconfirmed portion of that batch with
  the same IDs, including when support returns without a restart. Leave
  already committed local receipts alone. If the login expires,
  return to sign-in and keep the original user's unsent work.
  Show the unsent change count from storage and the
  most recent local save when available. Warn that uninstalling or clearing
  app data deletes unsent work. Never verify stale counts after a read error.
- A technician who marks a step unsafe or flags a suggestion as unsafe sees
  an immediate stop, even before upload. Day, history and the visit hide the
  disputed check and later instructions, including cached proposals. Keep
  the stop through a refusal awaiting review. Keep notes, earlier evidence,
  lead help and manual close-out. Never imply a lead received the report.
  On native phones show the stop even if the technician is already on the
  meter. Describe delivery separately. Distinguish waiting to send,
  awaiting confirmation and a refusal to review in Sync. After discarding
  the upload, keep the phone's stop without adding a blank log entry or
  claiming delivery. Only a recorded visit event confirms the report.
- A read that receives HTTP 429 with a one-second `Retry-After` keeps its
  current query and retries up to twice, after one and two seconds.
  Longer limits display the requested wait.
- Starting a diagnosis or editing a completed report can also retry up
  to twice after this short refusal. Keep the original session ID or
  report version and idempotency key, and the exact submitted body.
  Stop on cancellation, deadline or change of sign-in. A lost reply
  still uses the separate recovery flow for that action. If the server
  gives a longer wait or refuses the last retry, count down on the
  action, including when requesting a fault photo upload slot. Keep
  the form editable. After the wait, send only on the next tap.
- **Permissions (`app.json` config plugins):**
  - On Android keep the camera, autofocus, microphone and Wi-Fi optional.
    A technician can type, choose saved photos and sync over mobile data.
  - Camera (`expo-camera`): nameplate & equipment photos.
  - Microphone (`expo-audio`): hold and release to send or tap to record
    hands-free. Wait for a completed tap or a deliberate hold before asking
    for access or recording. A scroll that starts on Voice does neither.
    Cancel a hold if the finger slides off or lifts before recording starts.
    Let the technician cancel a pending start while the phone checks access
    or prepares the microphone. A late reply cannot start a cancelled take
    or interrupt a new one. Finish releasing the recorder before reusing it.
    Identify the purpose before and during recording. A measurement
    step saves a voice note without changing the reading. An ask or
    inspection step takes a spoken answer. Before diagnosis, transcribe
    the issue for review. Show the matching release action on the button,
    in the recording indicator and in the screen reader hint. On a tap,
    dismiss the keyboard without clearing the draft and bring the timer,
    stop action and Cancel into view together. Keep the button still
    during a hold. Never scroll on each timer tick.
    At the limit, show both the matching action and Discard before
    sending anything. If review or a permission warning replaces Record
    during a hold, releasing must leave that choice intact. After Discard
    or Continue without voice, respond to the next tap on Record.
    Leaving the step, backgrounding the app or an
    interruption stops recording without sending. When the app loses
    focus during a recording or the microphone stops, tell the technician
    beside the record button that no audio was sent. Offer another take
    or typing. Keep their typed work, clear the notice on the next take
    and stay quiet after a deliberate cancellation. A late interruption
    for an earlier take must not cancel or label the current one. Denied
    access offers Settings and an exit. A technician can always continue
    without voice.
    Reuse an existing grant. After a new grant, start hands-free only
    if the app is active and the technician is still on the same step.
    Before starting a diagnosis, let the technician review and correct
    a recording’s transcript, append it to the reported issue or replace it.
    Never start from a recording alone. Show that audio will be attached
    and let the technician remove it while keeping the approved text.
    Reuse an uploaded clip when retrying transcription on this screen.
    If transcription fails, offer a direct way to discard the clip and
    type in the existing issue field. Keep the technician's current text
    and attach no voice file to a typed issue. Open the keyboard when
    the recording dialog releases focus. Do not steal focus on another screen.
    Discarding or leaving deletes the temporary local copy.
  - Network state (`@react-native-community/netinfo` or `expo-network`): offline banner & sync trigger.
  - The Android system photo picker grants access to the chosen image.
    Do not request broad read or write access to shared device storage.
  - Sign-in uses an email code. Storing the bearer in the keystore does
    not require fingerprint, face or other biometric access.
  - **Explicitly NOT requested:** location/GPS (`NSLocation*`, `ACCESS_FINE_LOCATION` omitted; `10-security.md`).
- **Build-time configuration (`src/config.ts`):** `EXPO_PUBLIC_API_URL` is the API origin
  for phone builds; the web build uses relative URLs, so it is served from the API's
  origin (the e2e harness proxies `/v1/` to the server).
  `EXPO_PUBLIC_UPDATE_URL` is the store listing the 426 screen opens; without it the
  screen asks the technician to update from their store.
  Use `com.ductdelta.mobile` on both platforms. Target iPhones for the
  initial iOS release (03 §Supported devices). The EAS production profile
  reads the public address from the production environment at build time.
  Use the URL origin for requests, saved sign-ins and pending work. Changing
  the case of a host, an explicit default port or a trailing slash leaves
  that origin unchanged. Keep different hosts, non-default ports and
  protocols separate. A phone with an unusable origin shows Setup incomplete.
  Reject a missing origin, HTTP, localhost, embedded credentials, API paths
  and a prefilled preview email in release builds. On web, ignore the phone
  origin even when a local build environment defines one.
  No cloud build or submission is needed to check the release configuration.
  From `apps/mobile`, set the intended public origin and run
  `DUCTDELTA_RELEASE=1 pnpm exec expo config --type public`.
  Disable Android Auto Backup of the app's private data. Unsent work must
  sync before moving phones or reinstalling.

## 3. On-device SQLite schema (`src/offline/database.ts`)

Opened via `expo-sqlite` with `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;`.
Schema versioned with `PRAGMA user_version` (forward-only migrations in `src/offline/migrations.ts`).

```sql
-- Ordered queue of mutations created offline (or during transient disconnect).
CREATE TABLE outbox_mutations (
  seq              INTEGER PRIMARY KEY AUTOINCREMENT,
  id               TEXT NOT NULL UNIQUE,   -- UUIDv7 mutation id
  resource_id      TEXT NOT NULL,          -- shared dependency ID (job ID for setup and assignment)
  method           TEXT NOT NULL CHECK (method IN ('POST', 'PATCH')),
  path             TEXT NOT NULL,          -- e.g. /v1/jobs, /v1/sessions/{id}/events
  if_match         TEXT,                   -- optional quoted version
  idempotency_key  TEXT,                   -- optional UUIDv7
  body_json        TEXT NOT NULL,          -- JSON body; local attachment placeholders replaced before sync
  unit_preview_json TEXT,                  -- local unit and site labels for a queued assignment
  status           TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'syncing', 'needs_attention')),
  attempts         INTEGER NOT NULL DEFAULT 0,
  last_status_code INTEGER,
  last_error       TEXT,
  server_current   TEXT,                   -- JSON of server's current record on 409/412
  created_at       TEXT NOT NULL,          -- RFC 3339 UTC
  user_id          TEXT                    -- local owner (server + account), null only for unowned legacy rows
);
CREATE INDEX outbox_user_seq ON outbox_mutations (user_id, seq);

-- Local photo/audio files awaiting presigned R2 upload before their mutation replays.
CREATE TABLE local_attachments (
  local_ref      TEXT PRIMARY KEY,         -- e.g. "local://<uuidv7>" referenced inside outbox_mutations.body_json
  mutation_id    TEXT NOT NULL REFERENCES outbox_mutations (id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('photo', 'audio')),
  content_type   TEXT NOT NULL,
  local_uri      TEXT NOT NULL,            -- pending/<generated name> relative to the document directory
  bytes          INTEGER NOT NULL,
  uploaded_key   TEXT,                     -- populated after POST /v1/uploads + PUT to R2 succeeds
  created_at     TEXT NOT NULL
);
CREATE INDEX local_attachments_mutation ON local_attachments (mutation_id);

-- Offline read cache for assigned jobs, their assets, and pre-fetched manual pages.
CREATE TABLE cached_jobs (
  id             TEXT PRIMARY KEY,
  payload_json   TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

CREATE TABLE cached_assets (
  id             TEXT PRIMARY KEY,
  payload_json   TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

-- The last session state seen, so a step card and its history open without signal.
CREATE TABLE cached_sessions (
  id             TEXT PRIMARY KEY,
  payload_json   TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

CREATE TABLE cached_pages (
  id                 TEXT PRIMARY KEY,
  document_id        TEXT NOT NULL,
  equipment_model_id TEXT NOT NULL,
  document_title     TEXT NOT NULL,
  number             INTEGER NOT NULL,
  kind               TEXT NOT NULL,
  text               TEXT NOT NULL,
  warnings_json      TEXT NOT NULL,
  local_image_uri    TEXT,                 -- file:// path in Paths.cache/pages/<id>.png
  image_bytes        INTEGER NOT NULL DEFAULT 0,
  last_accessed_at   TEXT NOT NULL
);
CREATE INDEX cached_pages_model ON cached_pages (equipment_model_id);
CREATE INDEX cached_pages_lru   ON cached_pages (last_accessed_at ASC);

CREATE TABLE cached_fault_codes (
  id                 TEXT PRIMARY KEY,
  equipment_model_id TEXT NOT NULL,
  code               TEXT NOT NULL,
  meaning            TEXT NOT NULL,
  probable_causes_json TEXT NOT NULL,
  page_id            TEXT NOT NULL,
  document_title     TEXT NOT NULL,
  page_number        INTEGER NOT NULL
);
CREATE INDEX cached_fc_lookup ON cached_fault_codes (equipment_model_id, code);

CREATE TABLE cached_parts (
  id          TEXT PRIMARY KEY,
  page_id     TEXT NOT NULL REFERENCES cached_pages(id) ON DELETE CASCADE,
  part_number TEXT NOT NULL,
  description TEXT NOT NULL
);
CREATE INDEX cached_parts_page ON cached_parts (page_id);

-- A saved page and its references can belong to multiple equipment models.
CREATE TABLE cached_model_pages (
  equipment_model_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  PRIMARY KEY (equipment_model_id, page_id)
);

CREATE TABLE sync_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
```

**Storage & RAM budget (reference ≤ 3 GB RAM Android device):**
- Cached manual page images capped at **250 MB** (`SUM(image_bytes)`). After each
  prefetch (`GET /v1/library/prefetch`), download missing page images, then evict
  least-recently-accessed `cached_pages` images (ties by `id`) not belonging to currently
  open assigned jobs until under 250 MB. Protect both open and in-progress
  work for the signed-in technician. Use the latest equipment revision and
  all model links for a shared page. A closed or reassigned job no longer
  protects its manual. Reserve space before committing a scan. When a scan
  will not fit, keep the text and explain which pages need a connection.
  Keep manual scans, nameplates and private photos out of the native
  image loader's disk and memory caches. On upgrade clear the loader’s
  old disk copies without touching managed scans or pending uploads.
  If cleanup fails, retry at next launch. The web build keeps page text only.
  After restarting, Day can reuse a complete model download from the last
  five minutes for this technician. Check that all scans still exist on the
  phone. Check the scan folder once for consecutive complete models in
  the same pass. Check again after any download attempt or when the list
  changes. Opening a manual can revalidate that saved copy immediately.
  Day downloads one model at a time, starting at most one background
  bundle per second. Share an in-progress download with the unit manual.
  Opening another unit's manual starts it directly. Stop scheduling the
  old list when assignments, account or connectivity change. Before a
  background download starts, recheck that the app is active. Recheck
  an incomplete list when it returns. A departing browser page must not
  start another automatic download or replay queued work. A slow reload
  can leave the outgoing page visible and deliver a reconnect event.
  Leave the saved changes for the new page. Allow the current page to
  continue if navigation is cancelled, or the browser restores the page.
  Moving between app screens in the same document, following a download
  link or receiving a no-content response to a link must not suspend sync.
  Each model refresh replaces its fault codes and pages. Remove scans and text
  only when no other saved model references them. Retry failed downloads on
  reconnect. Give concurrent downloads separate files, even if two models
  share the page. Keep one complete file for the page. On restart, clear
  missing references in bulk and remove abandoned scans in the app's page
  folder. Save page text and fault codes in bounded batches in the same
  transaction. Keep the source document ID with a saved code when its page
  is available. Large manuals must not require a native call for each row.
  A failed or empty download must never mark a page as saved in full.
  The unit manual offers a retry and warns about stale saved pages.
- Browse one saved manual at a time. Keep the selected title, page count
  and download status together. When several manuals are available, offer
  a manual picker and include the title when announcing a page. Render
  nearby rows as the technician scrolls. Let the technician jump to an
  exact saved page in longer manuals. A gap in numbering must not open
  a substitute from another manual. Within a saved document allow one
  page forward or back only when that exact page is available. Always
  return to the original visit, reading or search in one step. Show the
  new page's warnings before its text or diagram.
  Hide the bottom tabs and visit shortcut while the keyboard is open.
  Keep the selected model, the first result and whether it came from
  saved pages in view. Restore filters and likely causes when typing ends.
  If live search fails temporarily, keep the model and search text, identify
  results from this phone and allow the technician to retry online.
- Lists that can grow without bound (jobs, unit service history) use `FlatList` with
  `windowSize` 7 for low-RAM devices. Library search (the API returns at most 20 hits)
  sits above the saved page list. Use a three-screen window for manual
  pages and keep the search field mounted. The visit log shows recent
  entries first, with older entries available on demand.
- Photos compressed on capture to max 2048 px long edge (JPEG quality 0.85, ≤ 3 MB typical)
  before saving to `documentDirectory/pending/`. Resolve pending photos
  and voice clips relative to the current document folder, including older
  absolute references when the phone moves the app during an update.
  Release temporary copies after removal, retake or leaving the form.
  Delete the picker’s private copy after processing. Never delete the
  technician’s original. At launch and sign-out, check for abandoned
  captures in the pending folder and generated files in the app’s private
  camera, picker, image processor and recorder caches. Check every account’s
  attachment records before deleting. If the database is unavailable, keep
  the files. Cancelling
  a scan cancels the upload and read, including while waiting for a signed URL.

## 4. Offline sync engine state machine (`src/offline/sync.ts`)

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> UploadingBlobs: online + pending mutations > 0
  UploadingBlobs --> ReplayingBatch: all local_attachments uploaded
  UploadingBlobs --> Backoff: network or 5xx error
  ReplayingBatch --> Reconciling: 200 per-item results
  ReplayingBatch --> Backoff: network or 5xx error
  Reconciling --> Idle: queue empty or only needs_attention
  Reconciling --> UploadingBlobs: more pending batches remain
  Backoff --> UploadingBlobs: timer expires or connectivity restored
```

**Exact rules:**
1. **Triggers:** network transitions offline → online, app returns to foreground, new
   mutation enqueued while online, or user taps "Sync now". Single-flight lock prevents
   overlapping sync runs. If two forms submit the same change ID while
   the first is waiting, reject the second save locally. Keep the first
   receipt or refusal with its original form. Allow retry after a failed
   local save. When an upload slot or batch response gives a
   positive `Retry-After`, wait at least that many seconds before sending
   again. Keep the wait when resuming the app, reconnecting or queuing more
   work. Show the countdown and give access to saved work during the wait.
   A technician can still interrupt the local retry delay for a network error
   that carried no server wait.
   If the phone was offline, check its connection again on return to the app.
   Offer **Check connection** from the waiting visit and **On this phone**.
   Read the current connection, keep newer network events, and explain when
   the phone is still offline or the check failed. A restored connection uses
   normal replay and its retry limits. Only a server receipt confirms delivery.
   On loss of connectivity, cancel the current upload request, file transfer
   or batch request. Keep the change, its IDs and any saved upload keys.
   Finish processing receipts that already arrived. Wait for the same
   queue worker to release the interrupted batch, then retry on the new
   connection without waiting out the old request timeout. A server refusal
   or explicit retry delay still applies.
   On Android, before reusing a connection, discard idle connections if
   the default network changed. This applies to installed builds. Expo Go
   does not include the app's native network configuration.
2. **Attachment phase:** for each `local_attachments` row where `uploaded_key IS NULL`
   belonging to the next batch of up to 25 `pending` mutations:
   - `POST /v1/uploads {kind, content_type, bytes}` → `PUT` file directly to R2 with
     `required_headers` (120 s timeout) → save `uploaded_key` in SQLite → replace
     `local_ref` inside `outbox_mutations.body_json` with `uploaded_key` in a single
     SQLite transaction.
   - Keep the local file with the queued change even when a nameplate
     was already uploaded for identification. Record its completed key
     so the initial save sends no additional bytes.
3. **Batch replay phase:** send up to 25 `pending` mutations in `seq` order to
   `POST /v1/sync`. When a mutation can generate a card and the batch has a later
   write to the same diagnostic session, the server commits the batch's successful
   items together before generating the next card. It uses a savepoint for each
   item. The batch follows the 15-second mutation deadline. If it rolls back,
   retry with the same IDs. The previous committed card stays available during
   replay. Other batches commit each successful item as it runs.
   A new site, new unit, attachment references and assignment are one local
   transaction. Only committed rows can be replayed. These changes share
   the job's dependency ID. Check new entity receipts against the requested
   body IDs. A missing attachment holds dependent writes for review even
   when the upload fails before the batch reaches the server.
   Keep a job's setup and pending observations for one card in the same request when they and any
   intervening mutations fit within 25 items. If the limit would split that group,
   send the preceding items first. The server can publish the next card after an
   acknowledged request. A later request for an older card follows the usual
   conflict rules.

   The server allows 14 seconds for replay and upload verification within the
   mobile mutation deadline. If a mutation needs a photo or audio check, it releases
   its database transaction before reading the file. The check can finish after
   the caller disconnects. A successful check stores the original SHA-256 in
   PostgreSQL. The event or asset references the file only when its own write
   commits. After a timeout, send the same IDs and upload key.

   Each server can verify two uploads at once for up to 120 seconds each.
   Concurrent requests from the same technician on that server share a check.
   The server can keep up to 256 recent results for five minutes. A rejected
   file returns its validation error. If a write fails during replay, skip
   later items for the same resource with 424, including when a service is
   temporarily unavailable. Post-commit transcription failure does not undo
   a successful write.
   Only an audio event with its own 503 `degraded` result naming
   `typed_input` confirms that recording while transcription is pending.
   Keep the original event ID, upload and retry time. Let other queued items
   and new changes proceed, even past a full batch of these recordings.
   On a new connection, restart or manual retry, replay the same IDs.
   Label a queue waiting only on speech as saved recordings. Ordinary
   upload, network or batch errors still pause replay.
   If the bytes have yet to arrive, retrying after the PUT checks storage again.
4. **Per-item result handling:**
   - Expect one result per sent ID, with an integer status in 200–299 or
     400–599. Retry a missing, repeated or invalid result under the same ID.
     Apply valid results for other changes in the batch.
   - `2xx`: validate the returned object and its target. Save the job, site, unit,
     diagnosis event or repair to SQLite in the transaction that removes the outbox
     row. Keep Day, job details and repair history consistent even if the next read
     fails. A recorded reading retires only its own card's draft. After commit remove
     released files and publish the saved state to TanStack Query, then refresh.
     If job details or the transcript already show this same diagnosis as
     closed or abandoned, keep that end state when a delayed reply adds an
     earlier note or answer. A conclusion can still be rejected or corrected.
     Confirm a posted diagnosis event against its ID, technician, event type
     and the submitted step. A decision must match the submitted conclusion.
     Never replace a different event at an occupied sequence number.
     A mismatched or unreadable reply leaves the original IDs available for retry.
   - Permanent `4xx` or `424 dependency_failed`: mark `status = 'needs_attention'`, store
     `last_status_code`, `last_error`, and `problem.current` (if present); increment badge
     on the sync banner. Never silently drop.
   - An unclaimed upload can expire after 24 hours. Only a per-item
     `404 upload_not_found` receipt permits replacing its key. Match the
     technician, mutation, attachment kind and exact body field. Restore
     the local reference and mark the change for review atomically.
     On the same unassigned job, offer **Review nameplate photo** when
     the job version and dependent unit link still match. **Try again**
     uploads the retained file once and replays the original change and
     its dependants with the same IDs and version checks. A lost reply,
     the age of a queued file or an ordinary `404` does not permit a new
     upload. If no local file remains, explain that it is missing.
     In Needs attention, let the technician open a retained visit or
     step photo before deciding to retry or discard it. Keep review
     available offline. Load the photo on request only from this
     technician's expired upload, with the same session, event and
     restored reference. Do not request a server preview for that event.
     Closing the photo returns to the same change. Keep **Try again**
     above the full details and wait for a connection to enable it.
     If the server refused an uploaded photo with `409 invalid_transition`,
     offer the same local review against the exact uploaded key. A standalone
     visit photo can retry under its original ID and key while the visit is
     open. Never retarget a step photo or retry a stale answer. Keep missing
     visits, revoked access and identity mismatches out of this recovery.
     Show a retained nameplate beside the corrected unit details. Let
     the technician zoom it offline and return to the same change.
     Keep the retry next to the photo, above the full list of fields.
     When a job link is held behind this upload, open the photo first
     from either change. Discard the unsent unit and its exact link
     together only after confirmation. Protect a dependent repair report
     until the technician reviews it separately.
   - Older phones can have reviewed nameplate details without the original
     file. If a refused nameplate has no local copy, offer **Save without
     photo** in place of retry. Show all unit details and identify any
     waiting report. Require a separate confirmation. Recheck the owner,
     missing file, exact unit, link and held report in the retry transaction.
     Omit only the missing nameplate. The unit still goes through the usual
     manual-entry checks and the job keeps its version precondition.
     Cancelling leaves all changes untouched. Never omit a visit observation
     or an available file through this action.
   - `5xx`, `408`, `429`, incomplete reply or network timeout: reset `status = 'pending'`,
     increment `attempts` and enter `Backoff` (`min(2^attempts, 60)` seconds with ±20% jitter).
     A subsequent `424` on that resource waits for the same retry. Retrying a rejected
     change only requeues dependent changes to that resource. An interrupted local
     transaction retries with the original IDs without waiting for an app restart.
   - The server records audio before calling the transcription provider. A
     `503` can mean the check is still running or the provider failed. Retry
     with the same event ID. Even without a step answer, a sync response
     acknowledges other committed items while returning `503` for audio.
     When the server offers typed input, explain that transcription is
     unavailable and the technician can type instead. Show the first error
     ahead of any later change that depends on it.
     A technician can type a note or end the visit while speech is down.
     If that session can no longer transcribe the clip, its receipt includes
     `transcript_status: unavailable`. A completed transcript stays available
     for replay after the original audio is purged.
5. **"Needs attention" actions (`src/app/sync/attention.tsx`):**
   - **Retry:** resets `status = 'pending'` (and for dependent `424` items resets them too)
     and requests sync subject to any server wait. Hold dependent changes until their earlier
     refusal is resolved. Stop at the next independent refusal on the same record.
     Ignore stale retry and discard actions once a row leaves review.
     Not offered for `409`/`412`: the same `If-Match`
     would conflict again, so a conflict is shown to the lead or discarded.
   - For an unsent new job, include its saved site name in the queue, review
     and discard sheet when the stored job IDs agree. Leave the address off
     the summary. Warn that discarding the job also removes its site choice.
   - Identify a queued visit event by site and serial number in the list,
     accessible name, review and discard sheet. Fall back to the work order
     if both are missing. Use only an unambiguous saved match for the signed-in
     technician's current assignment, visit and unit. Hide the label if access
     is refused or the match disappears, even during confirmation. Omit the
     address and keep the original change selected.
   - For matching summaries in a queue section, show when each change was
     saved in company time. Use seconds and then queue order to resolve
     ties. Repeat the time in the accessible name, on the review card and
     in the confirmation. Opening a selected change first must not renumber
     the others. Never use storage keys or mutation IDs as labels.
   - **Discard:** requires explicit confirmation modal ("Discard unsaved change? This
     cannot be undone."), deletes row + local attachment file.
   - **Show lead:** displays the full payload, including every part and note, timestamp, and server conflict details (`current`)
     in a readable card so the lead can resolve it on site or in `/admin`. Fields are
     labelled in words; identifiers, versions and blank values are omitted, times are
     formatted, and the server's message is shown without its machine code.
     Describe evidence as a visit photo, step photo, voice note or voice
     answer. Keep storage paths private. Show a recording's length in minutes
     and seconds in the queue, review and discard sheet. Round to the nearest
     second, identify clips under one second and omit invalid lengths.
     Keep readings
     with their original unit and preserve free text and part numbers exactly.
     Keep the details control in place when opening the card. Place the full
     value below its label so a lead can read it on a narrow phone.
   - For a cancellation conflict, identify the job by the updated work
     order and fault when supplied, including in the screen reader label.
     Use server details only for the same job. View job uses the saved
     request's job and leaves it in review. Do not offer a link on an
     access refusal. Offer to reconnect for retry only if a retry is
     possible for at least one item in the list.
   - For a stale correction, show the technician's value and unit or
     answer. Allow copying it and returning to the same diagnosis for
     review. Keep the refused edit until explicitly discarded. Do not
     offer to retry the stale write.
   - Use warning feedback on failed copy, retry, discard or sign-out.
     If copying fails, the technician can select the text in the details.
   - When nothing needs review, give the number of changes still waiting
     for confirmation. Never imply that an empty review list proves sync.

Record the time of the last accepted change with its local receipt. Show
the company time zone and, for earlier days, the date. A refused change or
an empty queue never advances that time. Hide the time until there is a
confirmation for this account. Offer manual send only for waiting changes.
Separate Awaiting confirmation from Waiting to send on the same screen.
A server can record a change before the phone receives its receipt. Keep
an interrupted send in Awaiting confirmation across a restart. A timeout,
lost reply or missing result means confirmation is outstanding. Tell the
technician their changes remain saved on the phone, and retry the same IDs.
Reserve Waiting to send for changes that have yet to enter replay. Keep the order
within each group. Name a requested action without implying that it already
succeeded. Show the selected reason in the same words used in the visit,
alongside any technician note. When an end request conflicts with newer
work, let the technician copy their note separately before discarding the
request. Keep typed reasons unchanged.
Use the company date and time with seconds to identify
captures and other changes without a detail line. Hide file names and keys.

After replay, refresh each changed session once per batch, including
when many notes or readings were saved together. Publish each receipt
after its own local commit. If a later receipt fails, still refresh the
changes already saved. A replay can return the original close after a
lead has edited the report, reopened the job or recorded another repair.
Acknowledge that reply without replacing newer report versions, changing
the active visit, retiring its drafts or reordering repairs. If a detail
read has already seen the current close, still retire the matching draft
and update the saved list when the receipt arrives.
For a close or abandonment, refresh the queue and the affected job once.
A refusal also refreshes the affected record so the technician can review
the current state. Do not fetch unrelated job details for each saved step.

Notes, including recordings without a step, extra photos and feedback
without a replacement step do not need the next card. Confirm their save after SQLite commits and let the technician
continue while they upload. Distinguish saved on this phone from sent.
Clear a submitted note or feedback form only after that save. Refused
changes still go to Needs attention.

The visit log and the completed session transcript show field notes,
extra photo entries, spoken observations, feedback and reasons for skipping
or declining a check. Show the latest first, use the company clock and mark
pending entries until sync confirms them. Keep answers with their checks.
Use Voice note for an observation and Voice answer for a spoken step
response in both the log and Sync status. Account for each recording
once, including a late transcript when a typed answer reached the step
first. Make a missing transcript explicit while the visit is active and
mark it unavailable when the session ends without one.

While sending a spoken answer, identify the recording in progress. Do not
present a previous measurement as its result. If the question or inspection
still awaits its transcript, show that the recording is saved and offer
Type answer alongside the original choices or photo action. Restore this
fallback after reopening the visit offline. Remove it as soon as that step
is answered. A voice note without a step never triggers the fallback.

If a transcript or a second device answers while the technician is typing,
stop the old editor. Keep the unsent text selectable beside the recorded
result for review. Save it as a visit note only on request, while the visit
still accepts notes. Keep the text available after a failed save. Closing
the review without saving leaves the recorded answer alone. Do not move
the response into a new question.

Show the symptom that actually started the diagnosis, including the
technician’s edits, with the unit and serial in the visit log. Display the
serial on its own line and let technicians select the number separately.
Long symptoms can expand in place. Keep this available before the first answer.
On iPhone give short symptoms outside the log a separate 48-point Copy
symptom action. Copy only after a tap, locally for five minutes, and announce
whether it succeeded. Keep expanded symptoms and log text selectable.
Open the log at the latest checks, including on a phone with a long list of
selectable notes. Let the technician scroll back through the rest.
Open a fault, visit or step photo from its own entry. Let technicians zoom
and move between photos without losing their place in the log. Group
fault photos together and visit photos separately. If there are several
visit photos, number them in recording order on the buttons and in the
viewer. Open at the selected photo. Hold that order while the viewer is
open, including during sync. On Android keep the viewer on the same
photo when the phone turns or the text size changes. Refit the image to
the available space. Apply this to draft photos too. Keep private previews
in memory only for the open page. Keep the four controls in one row at
large text sizes. Dim and disable Reset and Zoom out when the whole
photo is fitted, and Zoom in at maximum magnification. Keep their
positions fixed. When the caption needs a second line, keep the position
together below the photo title. Announce the whole caption as one label.
Previous and Next move one photo at a time.
Ignore repeated taps from an earlier page. Stop at the first and last
photos without wrapping. Keep the position centered between the two
arrows. Dim the unavailable arrow at either end and expose its disabled
state to assistive technology. Give each a 48 pt or dp minimum target
and an accessible name that identifies photo navigation. Announce the
new position to screen readers when the photo changes. A step photo
stays with its own check.
A pending photo can be opened from this technician's upload queue offline.
Once confirmed, request a private preview by session, event and photo number
only when opened. Do not save that preview in the image cache. Apply the
same one-second rate limit rule as other reads. Stop retrying when the
viewer closes, the selected photo changes or the login ends. A longer
limit counts down on the retry button. Leave navigation and closing
available and wait for a new tap before retrying. On failure, clear the previous image,
explain when a connection is needed and offer retry.
On a short screen, keep Done, the photo arrows and the full retry label
in view. Let a longer explanation scroll above the action.
Unit details offer View nameplate beside the serial when the unit has a
confirmed scan. Retrieve it only on request, by unit ID, with the same zoom,
retry and cache rules. A saved unit can still show its serial offline.
Explain that the scan needs a connection. Do not show a stock photo in its place.
Never display attachment keys. Reason choices announce the selected option.

## 5. SSE session streaming on mobile (`src/features/session/useSessionLive.ts`)

- Opens `GET /v1/sessions/{id}/stream` with `Authorization: Bearer` and `Last-Event-ID`
  (last received `seq`) whenever `position == 'pending'`. The visible
  screen owns the connection. A technician waiting on Day sees the next
  step, conclusion or error without opening the visit. Stop listening when
  the result arrives, another screen opens or the app backgrounds.
  While a submitted answer waits for sync, distinguish saving it on
  the phone, sending it and waiting for the next check. Only show
  specific tasks such as checking a manual when the stream reports
  that progress. Queuing an unrelated note does not hide real progress.
- **Heartbeat watchdog:** if no event (including `heartbeat`) arrives for **45 s**, close
  and reconnect with exponential backoff (1 s → 2 s → 4 s → 8 s, max 15 s) sending the
  last `seq` in `Last-Event-ID`.
- **Foreground resume:** when app resumes from background on an active session, call
  `GET /v1/sessions/{id}` to reconcile any cards generated while backgrounded, then
  re-open the stream only if `position == 'pending'`.
- **"Stop waiting" (after 10 s):** detaches the stream cleanly and shows "Still working in
  the background. Pull down to refresh, or add a note or photo from the menu." Pull to
  refresh reattaches and fetches the session; a card that arrived meanwhile replaces the
  notice.

## 6. Sunlight-readable design system (`src/ui/tokens.ts`)

Designed for direct outdoor rooftop sunlight and gloved hands (`03-quality.md`, `09-interaction.md`):

| Token | Value | Use |
|---|---|---|
| `bg.canvas` / `bg.surface` / `bg.sunken` | `#FFFFFF` / `#F5F6F8` / `#E9ECF0` | Page, secondary surfaces and manual reader |
| `text.primary` / `text.secondary` | `#101318` / `#404957` | Body and supporting details |
| `action.primary` | `#193FCD` | Primary action with white text |
| `action.secondaryBg` / `action.onSecondary` | `#E7EEFF` / `#173CC9` | Secondary actions and active tabs |
| `safety.bg` / `safety.text` | `#FFF3CD` / `#451A03` | Mandatory precautions before a step |
| `danger.bg` / `danger.text` | `#FFE8E6` / `#961D21` | Rejections and destructive actions |
| `unverified.bg` / `unverified.text` | `#FEF3C7` / `#78350F` | Unconfirmed sources |
| `verified.bg` / `verified.text` | `#D6F6E7` / `#00533C` | Confirmed status |
| `offline.bg` / `offline.text` | `#121929` / `#FFFFFF` | Instrument and offline status |
| `info.bg` / `info.text` | `#F0F3FE` / `#121929` | Information panels |
| `touch.min` / `touch.primary` / `touch.key` / `touch.shutter` | 48 / 60 / 64 / 76 dp | Controls, primary actions, keypad and camera |
| `type.body` / `type.reading` / `type.title1` | 17 / 30 / 30 pt | Local Geist faces with Geist Mono for short labels. Fixed controls cap scaling at 1.5× |
| `radius.card` / `radius.button` / `radius.sheet` | 20 / 16 / 24 dp | Corners |

Keep white captions at 7:1 or higher even over the lightest part of a
photo. Align the shading with the first line of text so a longer site or
larger type does not move the letters into an unshaded area.
`tokens.test.ts` fails the build if any text pair drops below 7:1. Motion uses
Reanimated with `ReduceMotion.System`, so it stops when the OS asks.
Press feedback must preserve the dimmed appearance of unavailable icons
and voice controls. Restore full contrast when the action becomes available.
Show the step, safety notices, sync state and matching unit immediately.
An interrupted entrance animation must never hide these while the actions
are available. If Studio artwork fails, use a matching symbol for a tile
and the dark background for a caption. Drop missing artwork above the
sign-in form. Keep evidence photos distinct.

### Field screens

See the [Studio screen index](mobile-studio.md) for the design chapters and corresponding app components.

Use the signed-in company’s time zone for Day, History, reports, search results,
device activity and save times. Update the day when the app resumes or midnight
passes. Count calendar days across daylight-saving changes. An installation
date has no time of day and does not move. If the phone cannot recognise the
company zone, use UTC. In a sentence, write “saved just now” or “saved
yesterday”. Keep names in dates capitalised, as in “saved 1 May”.

Include the company time zone on questions, replies and logged evidence.
Day shows the last saved visit event, including a queued observation or
photo, or the reading draft if newer. Include the date for an older day.

When the keyboard is closed, both stages offer help for a missing invitation
or code. Explain how to check the work address and spam folder. Let the user
open an email draft and choose their company administrator. Do not infer
a recipient, include account data or send a message. Keep the instructions
visible if email is unavailable.

Sign-in uses the system email and one-time-code fields. The address stays visible
beside Change email. With the keyboard open, make room for the field and
the primary action by hiding the illustration, logo and footer hint.
With large text on a short screen, leave out the illustration before
typing and the greeting while typing. Keep the address, error and action
together without shrinking the text. When large text leaves little
room, use narrower side margins for both sign-in steps so a short
address fits even with the cursor at its end. With the keyboard open on a short
screen, use a brief error for an invalid address, a connection failure
or a code rejection. Restore the full guidance on keyboard dismissal
without losing the address. Keep the form below the system status bar.
On Android, a second tap on a field must bring the keyboard back after Back or a failed submission,
including for codes and search fields. Keep the text and leave a visible
keyboard alone. The clear button inside a search field erases the
query and brings back the keyboard so the technician can type again.
Make the whole clear control tappable, including the padding around the
symbol. Ignore delayed keyboard edits from before Clear, a form change
or sign-out. Accept rapid consecutive edits in the current form.
Keep the submitted address with its code. Back from the code restores
that address for editing. Changing the address, sending a new code or
clearing a rejected code ends the previous entry. Ignore delayed typing,
autofill and Done from that entry. A failed connection keeps the entered
digits available for an explicit retry.
Keep the code, the reason for a failed attempt and the resend action
together on short screens. When space is limited,
move Check your email into the header and leave out the extra explanation.
With a short window or large text and the keypad open, use Email code,
a short expiry hint and a resend countdown. While entering digits,
use the header to change the address. Show manual verification when all six
digits are present, while rate limited or with the keyboard closed.
Short confirmations stay clear of the action footer. Keep the background
opaque throughout so the next screen cannot wash out the message.
Dismiss the message when leaving its screen. When cancelling a job or
ending a diagnosis takes the technician back, confirm that action on
the destination screen only, then clear it on the next move.
When the Day header is visible, show success in place of the wordmark.
Keep Sync, Profile, Today and the date clear. Keep the receipt in view
when the header is scrolled away. Name the confirmation for screen readers.
Use the same confirmation for all addresses. Count elapsed time while
the technician reads email in another app. Respect the server's retry
time for requesting and verifying separately. A wait for one address
must not block another. The sixth digit submits the code unless
verification is rate limited. A connection failure or rate limit keeps
the entered digits available for retry. A local phone review can prefill its synthetic
address with `EXPO_PUBLIC_PREVIEW_EMAIL`; authentication still uses the ordinary API.

[Studio in Figma](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=16-4436)
uses the same visit across Day, Library and Profile. The jobs selector shows
the queue. The Day shortcut resumes the current diagnosis or opens its conclusion.
Use the same saved check history and queued decisions for the action and
step count on the job. A streamed conclusion can arrive ahead of both
saved summaries. Never reopen a finished visit or carry a suggestion
across to a different diagnosis. Keep an existing repair draft first.
When the matched job or diagnosis counts more checks than the saved steps
contain, fetch the latest check even if the last visit read was recent.
Withhold the old instructions, answers and proposed repair until the gap
closes. Offer Update visit on Day and a retry from the visit. A newer
streamed check is sufficient. Do not wait for the summary to catch up.
While the last submitted answer is waiting for a check, keep listening
from the last saved event, including when starting the diagnosis.
Check saved changes before offering a shortcut to a visit or an earlier report.
Keep the list available on a read failure, with a retry and no shortcut.
On Day and in the diagnosis, identify the active unit by model and serial
when known. If the title already gives the equipment, add only the serial.
Keep long identifiers short here so the first warning stays in view.
Show a leading ellipsis before a shortened serial suffix. Retain the full
model and serial for screen readers and in the job details.
Announce a draft reading's value, unit, comparison and check title on
the button that reopens it, including when offline. Use the same
comparison and unit as the dial. Spell out the direction and a
difference displayed as less than 0.001 in the visit summary.
On the active visit, show offline storage and the count waiting once in the
header. The status and the saved time share one full-width button to
review changes in Sync. Tapping between the two lines must work too.
Back returns to the same check. Keep safety warnings above the step
and within view on small phones.
Start each new card or conclusion at the top, even if the previous answer
was at the bottom. Keep the technician’s place when refreshing the same card.
Before saving a reading, choice or typed answer, recheck the current
sign-in, assignment, check event, safety state and displayed input against
the local visit. An older active log cannot override a conclusion in the
work order. Keep the draft intact if the check or input changed.
If another phone advances the visit, close answer controls for the earlier
step. Keep unsent readings tied to their own check and never apply a value,
inspection photo, skip or reason to a different one. Notes and evidence
belong to the visit. A correction has a separate comparison on conflict.
A rejected change still gets a separate, actionable alert.
Request `view=day` to keep earlier unfinished diagnoses ahead of newer
open visits. When another page exists, show All jobs in the selector so
the number on the first page cannot be mistaken for the full queue.
History shows completed and cancelled jobs by completion date. Request
`view=history` so even a full day of open work leaves the latest report
in reach. When offline, include past visits saved from other pages and
accepted changes. Label that list. When the job but not its report is
available, open the saved job and explain that the report needs a connection.

Keep sheet actions still from the first visible frame. On a phone, fade
the sheet in place unless motion is reduced. Never slide a destructive action over
the button that keeps a technician’s work. In a two-stage confirmation,
a repeated tap on the first action must not authorise deletion.
During a delayed draft save, anchor Keep editing at the bottom of the
sheet. If that write fails, reveal Leave without saving above it.

Keep the scrolling region below the phone’s status bar, including on
Day, the active visit and Profile. Leave space between Today and the
date at large text sizes. Use a smaller heading style on narrow screens
to make room for the visit warnings without shrinking their text.
On a short screen with enlarged text, use compact profile initials and
headings so sync status stays in reach. Show the Waiting and Needs
attention counts with their labels. Announce both counts on the
sync status button. Keep the fault and equipment
near the top of a job. Allow long site names to wrap at a smaller heading
size so the job still identifies the equipment and Day shows the first
warning. Keep the full site name readable in the job. Reserve space for
Back on both sides of a centred web title.

Keep Search and History within reach on an empty Day or when the list
is temporarily unavailable. Leave room to create a job on a small phone,
including when the lead inbox is visible. Drop the illustration before
reducing the size of any touch target.
Distinguish no saved visits from an empty live schedule.

Show Open jobs on Day. Do not promote an arbitrary call as the next stop.
Show the work order, street, equipment, serial and whether the visit is
assigned to the signed-in technician when known. On the team view show
the other technician's name and whether the account is inactive. Only
use a name matching the assignment on the current job version. Include the identifying
details in the button name, including for the current visit in the list.
Use icons or text in place of stock photos on job and manual screens.
Keep real nameplate photos available. Use the site
selected for an unfinished job or the unit waiting to send. Do not pull an
address or serial from an earlier assignment. If those details still match,
add the opening time in the company time zone. Apply the same rule to
History within each local completion date. Put the opening time below
the identifying details. If two labels still match, show seconds. When
even the second matches, number just those visits in time order, using
a stable order for ties even if the rows move. Keep unique rows short.
On narrow History screens put the serial on its own line so a short
number stays together.

Search jobs from Day or History by site name, address, work order, fault,
make, model or serial. Accept the displayed make and model together in
job and unit search, including saved equipment and unsent work. The model
filter in Library also accepts the displayed manufacturer and family.
Allow both names and the separating space. Keep the current assignment
scope. Include matching unsent work on this phone. When disconnected, clearly
label results from saved job details and previously opened list pages.
While the technician edits the query, hide the old results and wait for the
text to settle before filtering or sorting saved visits again.
Use a short offline heading so the first result is visible above the
keyboard. Show the status beside the job name when it fits. Let longer
statuses wrap, including the action waiting to send. Use the same colours
as the job. Put identifying details before the fault preview. Show the
make and model when they matched the search. When the name, status,
work order, address, serial and displayed day match, include the opening
time in the company time zone on each result and in its accessible name.
For past jobs use the time the job closed or was cancelled. Use the
same rule as Day for matching minutes and seconds. Keep the same
dates and times when searching saved jobs offline. On a narrow screen, give
that space to the job details before decorative artwork. At large type on
small phones, keep the first search match’s timestamp above the keyboard.
On History, move the date beside the status so that the site, address,
serial and time have the full row. Keep the heading stable between the
initial cache check and the live reply. Back
from the job restores the search. Each list can request more jobs in pages of 50.
If a History, job search or manual search request is slow, show matching
saved records for that filter while checking for updates. Keep the local
source visible. A local miss is not a live empty result. Use the response
when it arrives, including an empty result. If search is temporarily
unavailable, allow a retry. After an access refusal, keep that list or
search filter hidden for the rest of this signed-in session until a fresh
response allows it. Keep it hidden while offline and during retries.
Do not store search terms on disk or erase unrelated saved work.
If an open job, diagnosis setup, unit or report becomes unavailable,
clear the customer and equipment details from the navigation bar and
remove its record actions along with the body of the screen.
Give each loading indicator one accessible name for the pending action.
Keep progress in the heading so the same first match stays under the
technician's finger as saved results give way to live results.
Request job details with each page. Save every linked unit, session header
and repair reference on that page, even for visits below the visible list.
Compare job versions before arrival times. When the versions match, keep
a receipt or detail saved during the request. Check again
with dispatch when repeating a search online. When a newer job arrives,
update the same visit in Day, History and job searches. Keep the page
cursor and the time of the last list refresh. Remove jobs that no longer
belong in a personal list, match the search or qualify as past work.
Apply the same checks during a late response and on the saved copy.
On older servers
fetch missing job details individually. Searching and opening History use
the same scoped records. During a slow first load, show the signed-in
technician's saved workday, job details and diagnosis while the requests
continue. While Day checks the saved list, show the status in the existing
header. Keep ordinary offline and sending notices in that space too. If
the assignments are unchanged, finishing the check, losing coverage or
reconnecting must not move a job or draft out from under a finger. Reserve
space for both status lines at larger text sizes. Show
an action to review refused changes and explain a failed refresh separately.
Wait for the live session snapshot before opening the event
stream so that its cursor matches the server response. Show a saved
report and transcript during a slow read. Show the saved time above the
report title so a long finding cannot hide it while Copy office notes is visible.
Keep the edit action off that copy until the current report arrives and
the technician can edit it.
Label the saved copy on Day and on the step itself. On an offline job,
show the time of the saved copy and the number waiting in one notice.
Keep a refused change actionable alongside the saved time. Keep the safety notes
in view. Only show Synced when the live visit is available and the queue
is clear. Show Online on the check while editing a reading or answer,
reviewing an unsent edit, or displaying unsent digits. On Day, show View
sync with a draft reading. Offline, retry and review notices still take
priority. Keep the copy readable through a temporary service outage
and replace it when the server responds, even with an empty list. If a
refresh fails after a successful load, label the last good Day, job, visit,
unit, report, transcript or History as saved. When signal drops during a
visit, show the saved time on the open job, unit and report and mark a
saved transcript. Keep those labels through reconnect until a fresh read
or receipt updates the record. In the earlier client, cancel a refresh
interrupted by loss of signal when an open job, visit, unit or report
already has data. Reconnect with a fresh read. Let a first load finish
opening its saved copy and leave local draft reads alone. Refresh open
equipment even after a short outage. Hide the edit action on a saved report.
A denied visit must stay hidden during a retry. If the server refuses the workday,
forget the list and all its saved pages for that assignment filter. Keep
other lists, individually authorized visits and unsent changes separate.

Loading Day must not spend the API request allowance on a separate read
of every row. Offer a refresh button on an empty online Day. When the
technician returns to Day from another tab or screen, check for changed
assignments without interrupting a read in progress. Skip this extra read
offline and on first mount. On return from the background or reconnection, refresh the
workday as a list and keep the currently open visit up to date. Do this
even when there is nothing to send. A network event takes precedence
over an older connection check that finishes later.
The other tabs keep a shortcut to the active visit or today’s latest report.
On short screens or at enlarged text sizes, put it at the start of the
scrolling page when the available height falls below 460 points or dp,
or 25 times the scaled body text size. Keep Day’s own action pinned.
Moving the card must not restart the visit stream.
Show the site and the next action, including a conclusion still to review.
Start the shortcut title with the work order when available. Use that same
title for Day’s closed report so an open return to the same site is distinct.
Allow the site two lines and make room by hiding the thumbnail at large text.
Day and the shortcuts share the same visit read, including saved decisions.
Hide shortcuts to a visit that has ended or is no longer accessible.
If the current visit has a saved repair, the shortcut and the Day overview
resume the same form as the active visit, including manual entry. Mark the
report as a draft. Keep the diagnosis accessible through its step preview.
In the overview, let the connection banner show offline status and use the
job badge for visit status. Keep the site in view on compact screens.
New job is always available from the dock. Online and offline, add or remove
each common report on its own line without replacing the customer's words.
Keep the most recent keystrokes even when two taps arrive together.
Keep the issue in reach at larger text sizes. Give the field a hint that
reflects whether the draft has been saved on this phone. When the keyboard
opens, keep the label and save status visible with the input if they fit.
Otherwise keep the input in view. Put reconnection guidance below the field
so that losing signal while typing does not move the form.
A technician may change or clear an optional site before creating the job.
Keep an unfinished New job form on the phone under its technician’s account.
Restore the selected site and reported issue from Day or the + button, even
after an offline restart. Read from storage each time a form opens.
Confirm before starting over. Recheck the account, draft, site and issue
before clearing them. Show changes made since confirmation opened and
let the technician review them before trying again. Wait for the latest
site or issue on Back. If saving fails, keep the focused issue and Retry
above the keyboard, separate from Create job. Allow Keep editing and retry
or ask before leaving the latest edit behind. Leave any earlier draft intact.
Only Create job or Create job offline puts the job in the queue. Remove that draft in the
same transaction. If the phone cannot save the change, keep the form
available for retry. Open the job once the phone saves it, even if a server
refusal has already placed it in Needs attention. Never submit a second
creation for the same queued job. If the technician leaves in the
meantime, keep them where they are and make the new job available on Day.

A site choice is a local draft until equipment is linked. Save the choice with
the job in one transaction, show it on Day and prefill it on the equipment
form across restarts. Remove it on confirmed assignment or cancellation,
discard of the new job, or explicit sign-out. Pending cancellations and closures
stay in the queue until the server responds. Allow a technician to cancel
a new, unsent job with no work or equipment changes in progress. Save
the cancellation after creation, keep both through interruptions and show
the confirmed cancellation in History. A pending close blocks resuming
the visit, including when the close was submitted through the session endpoint.
Keep the optional end note separate from an unfinished visit observation.
Use a clear reason, explain that choosing Contacted a lead sends no message
and show the note in the log or a refused request. Include the kinds of draft
at risk in the confirmation and recheck their contents with the assignment.
Return from ending a diagnosis after the local transaction. A late reply
must not pull the technician away from another visit. Until the server
confirms, show “Ending diagnosis” on Day
and on the job. When offline, pair that status with Waiting to send.
Keep Back visible without a second notice over the job header.
The acknowledgement is the abandoned session itself. Keep its known
events and match the session and job before clearing the queue. When the
reply includes an end event, verify the ID, author, sequence, reason and note.
Save it once with the original equipment label. Keep both when an older
response arrives later. Accept older servers that only send the session.
Keep a confirmed end in the job's `ended_diagnoses` index exactly once,
including in the offline workday. Never let an old start reply replace a
newer visit or reopen a diagnosis listed as ended.
Restore job actions once the server confirms or refuses the change.
On an open job, give the technician a read-only visit log for its latest
ended diagnosis. Show the reason and step count on the job. Show the end
time in the company calendar when the event is available. Closing the log
returns to the job. Starting a new diagnosis stays a separate action.
Keep earlier ended logs on the assigned job. List the end reason and
company time, newest first. Add seconds for visits in one local minute,
then a sequence number for matching seconds, including a repeated hour.
Order by the original instant when identifying the latest safety log.
Use the same labels on an earlier service report. Open a single log
directly or expand the list to choose one. Load the selected log only.
When a technician reported a safety concern, keep a notice on the open job,
the issue confirmation and the manual close form. Open the most recent
flagged log directly with its original unit. Never infer that it was about
the current unit. Keep the safety flag offline after a confirmed end.
Never offer correction or capture tools in an earlier log. Keep Resume
diagnosis tied to the current session.
Only open a matching, readable log. Offer a retry or ask the technician
to reconnect if no copy is available. Never link through a refusal.
The unit can change after the diagnosis ends. Show its original label
from the diagnosis and flag any difference. If the original is unknown,
say so. Never substitute the job's current serial or service manual.
A lead or admin can see team jobs. Only the assignee gets a shortcut to
continue a diagnosis or close the job. A refused job opens the change that
needs review. A rejected unit change leaves the confirmed unit in place.
Mark a refused manual or current session report on Day. On that job and
active visit, open the exact unsent report first, with its details expanded.
Keep the visit available while the technician reviews the refusal.
If the server refuses a report as it is saved, keep the original unit
and work on screen. Open the refused change from the receipt, even if
the job already shows a different unit. Only return to the editor when
the phone could not save the report.
Show the report in field language. Let the technician copy their work
without IDs. Copying neither discards the original nor submits a new one.
Use the same service check for this internal copy as for the customer
update. If an older queued report claims service worked but its evidence
fails that check, show **Needs review** in the details and the copy.
Keep the original test and team notes so the technician can correct it.

If a job or diagnosis close from an older app failed validation (422)
and its service check conflicts with the selected result, offer
**Correct service check** instead of repeating the same request.
Identify the original report on the card and in the correction form.
Show its site and serial only from a matching saved assignment. Match
the active diagnosis or the original job, unit and prior repair count.
Leave out the address and do not guess when the match is ambiguous.
Show the saved work. Require a new decision and a new test or reason,
even with a reading. Keep each choice's text separate. Cancelling
leaves the original report in review. On explicit save, replace only
the service result and verification, retaining the reading, parts,
notes, work and visit preconditions. Recheck the owner and exact
refused entry under the queue lock. Use fresh request and report IDs
in the same queue position. A second tap must not create another
report. Keep the corrected report offline until it can sync. Do not
apply this action to a timeout, changed job, attachment or unknown
report format.

When the failed check still matches this visit, **Open unsent report**
takes priority over starting another report. Day, its job list, the
job itself, Library and Profile must open the same refused entry.
Opening a saved link to the close form goes to that entry too. Keep the
visit log available. Leave a different diagnosis or a reopened visit
alone. A changed unit or repair count must not redirect a later close.

A missing server record for a new, unsent job shows the local entry alone.
Never reveal a cached server job after access is denied.
Identify the unit and work order when writing the repair. Give the full
serial its own line when known. Keep the original unit on the receipt
through reconnect. When reading or editing a completed report or viewing
its transcript, use only the unit on that record if still accessible.
On a job with a return visit, let the assigned technician open earlier
repair reports from job details and from the newer report. A reopened job
has no current repair. Include the last report among its earlier reports.
Number confirmed reports from the first visit and show the newest first.
Open a single earlier report directly. For several, expand a list and
load only the selection. Back returns to the report or job it came from.

Use the job's ordered report IDs and verify the original unit and job
when opening the report. Withhold the links on refusal, reassignment or
an inconsistent list. Offline, offer only reports saved for this job and
unit. Explain when to reconnect. An earlier report stays labelled as
such and has no customer copy action, even if it was saved before reopening.

Offer the assigned technician earlier visit logs from the completed report
when the matching job still includes that report on that unit. Only include
diagnoses that ended by the report time. A refusal in service history
or on the job takes precedence over a saved copy or report authorship.
Replace waiting status with the confirmed report or a link to the exact refusal. Never
present a fresh form for another unit when that response arrives.
A manual report opened directly can return to its job before submission
and to Day from the receipt, even without navigation history.
Day, job details and repair forms use the same pending unit and site, even
if the assignment outlives the cached directory. Only the ID is sent in
the job update. While replacing a unit, wait for confirmation
before starting a diagnosis or closing against it. A single selection or
cancellation creates one change, even on a repeated tap. Return to the job
after saving a selection. After saving a cancellation on the phone, return
to Day immediately offline. Online, allow up to 1.5 seconds for a reply.
Confirm cancellation only on acceptance. Otherwise show Cancelling while
it sends or offer the refusal for review.
Keep a refused cancellation visible on its job. Explain a conflicting
change in the review link and open the matching request first, even if
other requests also need attention. Keep Back and the link unobstructed.
Keep the job available to work on. Require clearing the previous refusal
before making another cancellation for this job, so that a later success
does not leave a conflicting request on the phone.
Keep any later response from navigating away from another visit. Use the
visible sync status for queued changes without covering the header with
a second warning. While online, name the pending operation on the job
and show transfer progress in sync status. Reserve Waiting to send on
a job for offline work.
If the phone cannot save it, keep the job open and offer another attempt.
A previous repair locks the unit. An abandoned diagnosis by itself does not.

If a diagnosis starts while an earlier manual repair draft exists, let the
technician review it through the current diagnosis. Moving the report
requires an explicit choice. Recheck the account, assigned job, unit,
active or concluded diagnosis, saved text and pending changes in one
transaction. Never replace an existing diagnosis draft, auto-accept a
suggestion or submit a report during this move. Link the earlier draft
from Profile, the job and the visit menu. Show the unit, serial and
saved fields. If both reports exist, keep both and offer the current
one separately. A carried symptom is editable before saving the report.
Clearing it uses the diagnosis symptom. Show a different diagnosis
symptom separately and keep long symptoms expandable. Avoid repeating
the same text above its field.

Keep an unfinished repair in the signed-in technician's SQLite drafts.
Mark the visit on Day and offer Resume repair draft on the job and the
active visit. Return to the same manual or guided form. Refused changes
and pending close, cancellation or abandonment take priority.
Restore the text, parts, refrigerant, codes and follow-up when they return to
the job or diagnosis, even after restart. A changed unit or proposed repair
must be reviewed separately before discarding the old draft. Confirm
only the exact draft reviewed. If the text, destination or follow-up
changed while the prompt was open, keep and reopen the latest draft.
Read from local storage on each open, even on an immediate return.
A corrected reading clears its follow-up, retaining the rest of the report. Transfer the
draft to the outbox atomically with the close. Label the offline action
Save report offline and make clear that a draft alone will not send.
Keep the report separate from confirmation that the job closed.
If the technician goes Back or chooses Keep job open while a repair draft
is saving, wait for the last edit. Continue only the requested navigation
when it succeeds, even when the save finishes as Back arrives. A different
draft or a loss of access cancels that request. Keep editing also cancels it.
After a failed write, offer Retry on the form. Save the same report and
follow-up without submitting either. Require a separate choice to leave
unsaved edits.
The previous draft stays available. Access revocation still locks the form.
Before ending a diagnosis, explain that unsent report and reading drafts
for that visit will be deleted. If a draft is present, name the deletion
on the action. Dismissing the confirmation keeps the draft.
Cancelling a job or abandoning a diagnosis retires
the matching draft once confirmed. A confirmed session close also retires
that technician's site and manual repair drafts for the closed job, even
when expiry cleared the job cache before replay. Never apply a close
receipt for a different job from the saved session.

Apply edits in input order. Saving, copying or validating a repair must
include the last change, even when it arrives with the button press.
Keep adjacent fields, quantities and the follow-up reading in the same
draft. This also applies to changes to a completed report.

If a warning or the keyboard reduces the available height, keep the
focused repair input in view. Prefer its validation message and label
when showing a correction. Do not move a visible entry or another screen.
Validate the whole report in the displayed order before asking to send it,
including the symptom, cause, work, verification, supplies and team notes.
Count the verification and any measured check in the service notes limit.
Changing a service result needs fresh evidence. Repeat validation when
the technician confirms. When saving a repair, expand the affected section
and focus the first invalid field. Let the technician close it and reopen it on another failed
save. Keep it open as the field is corrected. Clear resolved warnings
while typing. Validate every entry on Save. A previous attempt must not
mark a new part or refrigerant row as invalid.
Accept a decimal point or comma. Check the server's part
and refrigerant limits and two-decimal precision on the phone. A refrigerant
entry needs a positive amount recovered or charged. Explain the specific
correction beside the field, such as a missing amount, negative weight or
extra decimal places. Shorten the save button label when a large keyboard
and text leave too little room for that explanation. Include the last typed
fault code on save even when the technician has not pressed Add. Check
the 40-character limit after converting the typed code to uppercase. Keep
overlong input for correction and show why it cannot be added or saved.
Wrap a full-length code with its remove control in view. Keep the next
input or its new warning above the footer as codes are added. Remove only the
chosen entry when earlier reports contain repeated codes.

Wait up to 1.5 seconds after the phone saves a decision for a server
reply. Keep sending if the screen stops waiting. Use the reply when it
arrives in time. Keep the busy indicator centred without resizing the action.
Use the accepted cause on this phone, including while the decision is queued.
Open the repair form without a model or draft request. Later sync must not
replace an open form or the technician's edits. Start fault codes, work,
verification and parts empty. Preserve the symptom and prior readings.
Choosing a suggested part adds an editable row with no quantity. Keep
verification text in the local draft. Ask whether the technician verified
working service or could not verify it, with neither choice preselected.
For working service require the test result or a follow-up reading. Always
ask for the reason when the technician could not verify service. Keep that
reason in the technical report. When editing a report, separate the recorded
check from internal notes and ask for a fresh decision if the evidence changes.
Save the reason and the successful test as separate draft entries, including
on restart. Restore the matching text when switching the result. Send only
the selected entry. Keep the check on one line in the report so the next
edit cannot split it into evidence and private notes. Reject an explicit
no-test statement before queueing a restored result. A receipt without
supporting evidence cannot supply a restoration sentence for the customer.
Older guided drafts may include prefilled
work. Preserve the text and require separate confirmation of the work and
quantities before allowing close.
Keep a short cause and technician-entered repair readable without scrolling inside
the fields. In a browser, grow each field with the text up to six lines.
Let long entries scroll within it so the other fields remain in reach.

Starting diagnosis sends `expected_asset_id`. Under the job lock, refuse a new
start if the linked unit has changed or disappeared. Prompt the technician to
recheck the job. A replay of the accepted start still returns the same session.
Before opening a confirmed start, save the diagnosis, the job's current
session and the workday status together. Preserve the existing log on a
resume. The technician can return to the right diagnosis if the next read
fails. Warn when storage prevents an offline copy. Never reopen a job or
switch its unit, assignment or active session from a stale reply.
After a lost reply, read the current job once and open its active or concluded
session only if the unit and job still match the review. If that lookup also
fails, a retry of the same issue uses the original session ID and uploaded
files. Changing the issue starts a distinct request.

A different session ID can mean that another phone started this diagnosis.
Compare the saved symptom with the technician’s unsent issue. Also offer
this review when a refresh finds an active diagnosis while the technician
is entering the issue. Never report unsent work as synced. For an active
visit on the same job and unit, offer to add the new words as a note and
any additional photos as observations. Skip matching words and photos.
If a transcript is arriving or being corrected, finish that review before
comparing the two issues. Keep the corrections and explain that only
approved words can be added, without attaching the voice clip. If the
transcription is refused because the visit already started, refresh the
job. Keep earlier typed notes and photos on the same unit and explain
that the recording was not added. Never continue a review after losing
access to the job or switching units. Cancelling a discard returns to
the comparison with Back to review.
Keep the current check and the visit’s original symptom intact. Save the
observations in one local transaction before leaving. Keep them available
if that write fails. Confirm before discarding unsent work. Withhold the
action if access changes or the visit ends, is being closed or is replaced.

Closing without a diagnosis includes the reviewed unit as `expected_asset_id`
and the job’s confirmed report count as `expected_fix_count`, even if zero.
Check both against the locked job on the server. If the unit is absent or
has changed, or a further repair has been recorded, return 409 and keep
the report for review. Older requests without these optional fields keep
their previous replay identity. The phone verifies the unit and report IDs
before removing the queued close.

If an intervening close returns a confirmed report summary, distinguish a
closed job from a reopened job on the receipt and in Needs attention.
After a correction or a failed send, open the exact waiting change,
including when the phone is offline.
Match the job and unit to the pending request before showing that summary
or offering View job. Show both reports, the confirmation time and a way
to copy the unsent details. Keep only the matching job, unit, status,
time, cause and work from the server comparison. Check access again when
displaying this summary, including for a report brought over from an
earlier installation. Do not resend the stale report. Let a newly confirmed
repair count on the same unit separate the rejected report from a return
visit. Discard only the selected report, keeping newer work intact.

Record the same count on an unfinished job report, including a symptom
carried over from diagnosis. A lead may reopen the job on the same unit.
In that case keep the old draft readable, explain the reopening and never
merge it with a later visit, symptom or diagnosis. Confirm before replacing
it. Only resume a legacy draft with no count for a job without prior fixes.

Before showing live diagnosis tools or a close form, check the matching
job, assignment and saved changes, including on direct links. A different
technician, a superseded or ended diagnosis, or a pending close or abandonment
leads back to the job. Let the current submission finish and show its receipt.

Transcript and edit links return to their repair report when opened directly.
A report from History returns there. Other reports can open the linked job.
Show transcript events only for the report's own session and job. Link to
the transcript only when that session is readable. Do not offer a denied
link. Keep the rest of the report available when the transcript cannot
load. Explain when to reconnect and allow a retry after a failed read.
If a review, edit deadline or newer report prevents a save, keep the current
text on screen. Explain why and offer to copy the edits before opening the
latest report. When another editor has saved, show the newer report alongside
the unsaved fields. A version conflict can supply the saved copy even when
a follow-up read fails. Check that the job, unit, session and report match.
Never overwrite another editor’s changes. Retrying an unchanged
edit after a lost reply uses the same idempotency key.

When returning to the app online, a Day list or repair report refresh
already in progress with a copy on screen may predate a reassignment
or another editor's save. Replace that read with a fresh one. Keep the
technician's edits and avoid refreshing each job in the list.

Open a direct link without previous screens and the back arrow returns to
Day. Within the app, Back restores the previous screen and its search text.
Missing or inaccessible records also give a route back to Day.
An unrecognised link offers the same way back without showing the address
or internal routes. Sign-in and required updates still take priority.
For a slow equipment lookup, show the labelled saved unit or partial
history from matching jobs while waiting for a live response. Reject
a response for another unit. After a 403, 404 or 410, remove the unit
and its history from the equipment screen and saved unit records. Do
not reconstruct that history from another saved job on retry or restart.
A successful unit read restores offline access. Leave independently
accessible visits and drafts alone.
After a job, session or report read returns 403, 404 or 410, remove that
record from the saved copies. A refused job also removes its list entries,
sessions and reports. Cancel older list, search, session and report reads
that might restore the job. Refresh interrupted reads for visible screens
and leave a different job’s known sessions and reports alone.
For these removals, refused unit details, workday lists and manual pages,
record a pending removal before waiting for the main database. Keep only
the owner, record type, ID or assignment filter, and time in a separate
SQLite store on phones. Use the request start time when comparing visit receipts.
Clear the entry after the transaction commits. On restart, finish any
removals before showing saved work. Remove the scan of a refused page.
If storage fails, keep the workday closed until
retry succeeds. If both writes fail, retain the request in memory for
that retry while the app stays open.
Keep pending changes, drafts and newer receipts. A late detail read must
not undo a confirmed close or report edit on screen or in the saved copy.
Keep acknowledged answers and merge streamed steps by sequence, filling any
gaps from the read. A later network failure must not restore records the
server has refused.
If a read fails temporarily and there is no
offline copy, offer retry. Only confirm a local save once it has succeeded.

Day promotes a single actionable visit after a completed report, with its
site and reported fault visible even if the artwork is unavailable. A pending
end or a refused job remains in the list for review. Use the signed-in
technician’s initials on Day and Profile. Keep one uppercase initial
per name, including accented letters. Fit two wide initials in the
badge at large text sizes and keep the full name on Profile.
If a control’s artwork cannot load,
show the matching glyph from the bundled icon font. Manual Page and Text tabs
keep the 48 dp minimum. Let keyboard users scroll the job information even
when the only available actions are in its footer. Keep the last field of a
long form reachable while typing. On iOS, raise the form and its primary
action together, including inside a sheet presented by the native stack.
Allow for both the navigation bar and a header inside the screen. Reveal
the focused entry when the form resizes, with priority for its validation
message. Keep the label, input and explanation together when the keyboard
first opens and when moving between fields. On Android, allow for the
phone scrolling to the input as the form shrinks. Check that the hint
or correction stays above the footer after that scroll. If space is tight,
prioritise the input. Apply this on the phone and when a browser viewport
shrinks during entry. Do not move another screen behind it. When starting a diagnosis
or saving an edited report fails, bring the reason into view, even from the
opposite end of the form. Keep the entered values and let the technician
scroll back to them. Keep the last job search result above the keyboard. On Android, keep the stack above the keyboard even when
the system draws the activity edge to edge. Adjust sheets separately
because they use their own window. Focus a typed answer, a note or a
model search when its sheet opens so the keyboard appears without a
second tap. Android can focus the field before the keyboard is ready.
If the keyboard stays closed, give the same field one more request after
the window opens. Cancel that request when the keyboard is visible,
the sheet closes or the field changes or loses focus. On short screens, scroll the explanation with the sheet body
and give the focused field and submit button priority above the keyboard.
On Android, let the form grow before scrolling to a new row, photo or
warning. Cancel that scroll if the technician removes the entry or
leaves the screen.
When a short phone screen or large text leaves too little room to type,
restore the second footer action when the keyboard closes.
Expose the open or closed state of repair sections. When a technician opens
a section, bring its fields above the footer. When they add another part or
refrigerant entry, show the new row. If the row is taller than the
available space, prioritise its first field. On a failed save, show the
first invalid input with its label and explanation when they fit. Remove
deleted inputs immediately so the next edit goes to the replacement.
When several parts or refrigerants are present, include the row number
after each field's visible label in its accessible name. Keep the names
in step with the rows on removal. Associate the current correction, hint
or scan warning with its own input. In a browser, mark a field invalid
only while it has an error. Clear the link to the error when corrected.
When a collapsed row opens on Save, move focus after it appears. Recheck
that its correction is visible after focus and whenever the space above
the keyboard changes. On iPhone the keyboard can move the caret again
without changing height. If that pushes the correction out of view, centre
the label, input and message together, leaving space above the fixed
action when possible. Stop automatic repositioning when the technician
drags the report. Focusing another field or submitting the form again
starts a new check. Let an oversized group scroll freely.
Give part and refrigerant fields separate lines when the largest valid amounts
would be cut off. Keep the view still while the technician types.
Use short summaries on collapsed sections only.
Keep a dark surface behind white visit text while a photo loads or is unavailable.

In a diagnosis, identify the site as the heading and show the unit below it.
Keep the visit log and More actions visible as separate buttons. On narrow
screens or with enlarged text, give the unit its own line below the controls.

Use short previews of long reports in Day, search and history. A long
reported issue must not fill the job heading or push the equipment actions
several screens down. Keep its full text and paragraph breaks on the job.
Search the complete issue even when only part of it fits in a list.

The images bundled with Studio are illustrative artwork. The API supplies
the signed-in user, site, equipment and visit data. Only photos selected or
taken by the technician are submitted as evidence.

Keep the photo library and manual entry available when access is denied
or the phone cannot check it. If the check stalls, show these alternatives
after 1.5 seconds. Ask for access only on a tap and show when the phone
is waiting for an answer. Ignore an old check after the technician grants
access. Recheck access on return from system settings. Explain when the
camera is still opening. Allow a retry in place on failure and keep Photos
and manual entry available.
If no preview arrives within eight seconds, offer the same retry. A late
first frame can still make the shutter available. After a retry, only the
new camera can enable the shutter or report an error.
If a shot takes eight seconds, say it is still saving and offer Cancel shot.
A late shot counts if the technician waits. Cancelling restarts the camera
with the torch off and keeps earlier photos. Remove late files from the
cancelled shot without applying them to another capture. Until the shot
finishes or is cancelled, disable the shutter and photo picker.
Keep Take photo before Choose photo. When the two labels need more room,
give each button its own full row. Allow the words to wrap at the largest
text sizes without splitting a word or shrinking the type.
For a fault photo, explain that the technician can take or choose a picture
of the problem. Reserve the equipment label explanation for a nameplate.
Open any fault thumbnail to inspect the full photo before sending it. Use
the same zoom and navigation during comparison with an existing visit.
Read these images directly from this phone, even offline. Give Remove a
separate target under the thumbnail on the editable issue only. Number
the controls when there are several photos, including after a removal.
After capture, show the new thumbnail and its Remove control above the
fixed actions. Keep the whole group in view when it fits. Leave the
scroll position alone during ordinary edits.
Keep the open photo and order stable if the visit confirms one or more
attachments in the meantime. Send only the ones still missing.
Start web camera previews on screen. A video that starts below the
viewport during a transition can stall in WebKit. Respect reduced
motion on phones and release the camera as soon as the view closes.
If a browser stream arrives after leaving or retrying, stop its tracks
immediately. An interrupted stream must disable capture and offer retry.
Release the camera and torch while choosing a saved photo. Wait for
the camera to be ready again if the picker is cancelled. Keep camera
controls clear of the device privacy indicator. Place text and controls
outside the viewfinder and let labels wrap with larger text. If the
selected photo cannot be opened, offer another selection. The web camera
shows the full, unmirrored frame.
Opening the camera from equipment details keeps the form on screen
underneath. Cancel a retake or an in-flight read to return to the same
photo, edits and site. A first scan fills gaps in manually entered details.
A completed retake replaces the previous scan, including its serial.
Keep the chosen site and check the new match before confirmation.

Show the whole nameplate during review. Let the technician enlarge it, zoom
and return to the same corrections. Decode the source resolution in the
zoom viewer for both pages and nameplates. The server bounds rendered pages
at 1568 px and the phone bounds photos at 2048 px on the long edge.
For a complete scan on the phone, show one offline status beside the
page number. Keep zoom controls clear of the fitted image. Open manual detail at the
top of the page and keep that edge in view when enlarging from the top.
Back in page detail, including Android system Back, first restores the same
page at its normal size. Back from there returns to the originating screen.
Double-tap and pinch at the line or label being checked. Constrain panning
to the edges of the image. Fit restores the whole page or photo.
The next action leads to a missing
manufacturer, model or site before offering to save the equipment.
An attachment missing from the phone needs review and a new capture.
Only a successful upload response permits the change to continue.
If a queued photo or recording upload loses its connection, name the
interrupted upload and confirm the copy on this phone. Reserve that
assurance for files already saved with their change.

The site and unit pickers search the full directory online and can load the
next 50 results. When showing saved choices, search the whole saved
directory and show 50 matches at a time. More sites or More units reveals
the next group without another read. Start with the first group for a new
query. Check the current directory again when a search repeats. Do not
offer the earlier location while checking. If the phone is offline,
read the latest saved choices again and label the limited search clearly.
Keep the latest 200 results for each picker, plus equipment and sites
from saved job or unit details. Match a unit by site name, address, manufacturer, model or
serial. Keep the serial and street visible when choosing between units.
On a narrow phone or at large type, give the unit details the space used
by its decorative icon. Label saved results above the first match and
put Retry full list there when the live directory is unavailable. If
nothing matches offline, explain how to search the full directory.

Use the newest saved unit revision to resolve a move to a different site.
Keep its previously downloaded service history. Compare site versions only
within the same site and prefer the highest version in the current account,
including when an address is removed without changing the unit. Use that
version for an unfinished choice of an existing site. Keep the selected
unit on the job when the server confirms its ID and the next read fails.
A pending selection replaces the previous unit and its destination.

Show the full address on the job and unit when one is known. Only an
explicit tap sends the address to Maps. Never request the phone’s location.
Keep the address selectable, offer Copy address, and explain how to use it
if the phone can’t open Maps. Mark clipboard content as sensitive on Android.

Changing the scanned make or model removes the suggested
catalogue match until the equipment is checked again on save.
If a directory lookup times out, is limited or returns a server error,
offer locally saved matches. Label their origin, use a neutral card for
saved details and keep the selection controls within thumb reach.
Let technicians retry the full list online. After the server denies a
directory request, keep that directory hidden in the current session
until another live read succeeds. Changing the search, typing a unit
label, losing signal or a failed retry must not restore the saved list.
This does not remove a technician’s work on an authorised visit.

Keep the search box still when the keyboard opens. Dismiss the previous
input before choosing a site, taking a fault photo or reviewing a handoff.
Show the full library match or recheck notice even at larger text sizes.

On short screens, put the reported symptom ahead of decoration. When the
full site name would be cut off by the navigation bar at large text sizes,
show it above the symptom and use the header for the confirmation prompt.
Before Back discards a changed symptom, photo or attached recording, let
the technician keep editing or discard the changes. An unchanged screen
closes directly. Never interrupt a confirmed start, a recovered start or
completion of a manual report with this warning.
Before a foreground photo or recording upload, a slot request refused
for one second can retry twice under the same sign-in. Respect cancellation.
Do not repeat the file transfer on a lost reply. Queued uploads use the
normal sync backoff. When a technician moves a fault photo into a visit
log, store the local file reference and any completed upload key with the
queued entry. Keep the photo available offline until confirmation and
do not repeat the completed file transfer.
While sending fault photos, show the current photo and total. Stop sending
or Back cancels the upload and returns to editing with all attachments.
A late upload reply must not start a diagnosis or interfere with a later
attempt. Keep completed photo uploads in the open form across a stopped
transfer or rate limit. Reuse one only for the same capture, technician,
job and unit, in the current order. After 24 hours an unclaimed upload
may be gone. Request a fresh slot then, or after the start request fails
for a reason other than a rate limit. Once the start request is sent,
wait for its result.
If the technician edits the symptom and then chooses Close without diagnosis, carry the
edited text into the manual repair draft for that job and unit, including
offline. Ask before replacing different text in a saved draft. Retain the
rest of the report and keep the symptom out of navigation URLs. Explain
that the photos and recording need a diagnosis before continuing without them.

Keep site and unit search fields stationary while the directory loads
or filters. A result must not replace the search target under a finger.
When the keyboard is up, keep matches and their addresses directly under
the search field. Move New site or Scan the nameplate after the matches
until the keyboard closes. Give the site name and electrical details a
full row when large type or a narrow screen leaves too little space.

For a job without equipment, keep one nameplate action and put the
existing unit and manual entry options together. Place Manage job in
the fixed header on every screen size. Open its actions in a sheet
with the work order, site or issue and opening time to the second so the
technician can check which of two calls they selected. Repeat that context
when confirming cancellation. Show the selected unit's serial next to
the equipment in the job header. Keep it selectable and allow long serial
numbers to wrap, including when a different unit is waiting to send.

Check a typed or corrected manufacturer and serial against units on file,
including units saved on the phone when offline. Use the whole manufacturer
(case-insensitive) and exact serial. Offer to review the matching unit and
its site before recording a new one. Show its refrigerant and power supply
when known. Keep the original label available to enlarge on the review
screen. Flag an uncertain read or a different model before confirmation.
Only explicit confirmation may link it.
Keep the technician’s edits when returning to the form. A failed lookup
must not block offline work. The server enforces uniqueness on sync. For a
duplicate, compare the returned manufacturer and exact serial against
the queued entry before showing another site's details. Show only unit
and site fields the technician can compare. Explain how to preserve a
queued report. A missing or mismatched record is not evidence of a
duplicate. For a rejected job edit, only show comparable fields from
the same job on a version conflict. Omit internal metadata and never
display unreadable server data as plain text. When a refused creation
is followed by a held selection for the same job and exact local unit,
show the entered make, model and serial on both changes. Let the technician
open the job from either one. Never use a server-supplied job ID for this
link. Label manufacturer, model,
serial number and work order as on the forms. Show the same job status
as on Day. Keep serials and the technician's own words unchanged.

When a duplicate has a held manual report, offer to review that report
before discarding the failed setup. Identify the serial on the report
and put View job and Copy report above the full details. Once
there is no dependent report, explicitly confirm discarding the refused
unit and its failed selection together. Never leave a selection ready
to retry against an ID the server rejected. Check the pair again before
removing either row.

For an open job with no unit, let its assigned technician review this
match. Require the original job version and a fresh check of the unit.
Confirm the existing unit, site and any model difference. Compare the site
selected during identification, including its address when available.
Use that selection only when its unit, site, make, model and serial match
the saved entry. Fall back to the job's site for older queues. Explain that
the unsent unit and link will be replaced and any local label photo
removed. Allow zooming the saved label inside the same review sheet,
even after upload. Check the local owner, job, rejected entry and file
reference before opening it. If it is unavailable, ask the technician to
check the actual label. Keep both changes on cancellation or a failed check. Replace
them with a new versioned job selection in one local transaction.
Release the old photo only after the save succeeds.

If the same selection held a first manual close, show the report before
confirmation. Restore it as an editable draft for the reviewed unit in
that same transaction. Do not send it, overwrite a newer draft, reuse
the failed request IDs or infer the meaning of an unrecognised field or
attachment. Keep the draft even if the new selection fails. Require the
technician to check it and submit again for the right job and unit.
For an unfinished manual draft, show its actual fields first. Change
only the reviewed unit and the default refrigerant, after checking that
the draft still matches the previously selected unit and the displayed
contents. Preserve pending codes and incomplete numbers exactly. A
later edit, deletion, different unit or repair must block replacement.
For a report draft on an assigned job with no linked or pending unit,
Drafts shows Check unit and the saved site from the same job when
available. Open that job directly. Show View repair draft above the
equipment choices, including offline and after a rejected selection
has been removed. Show the notes and incomplete entries read-only.
Hide them if the visit is reassigned. Only offer close-out when equipment
is selected.

From a job, diagnosis or unit, Service manual opens the matching model only.
Back returns to the originating screen. Never substitute another model if the
unit changed or is inaccessible. Download one unit per model. A missing or
different model ID blocks the download and offers to refresh the unit.
Offline, a saved job can supply the unit
details and local visit history. Label that history as incomplete. At
large type use the same short Saved visits only notice as History. Keep
the first visit’s status and date in reach along with the serial and issue.
Lead each Service history row with the reported fault or cause. Show
the job status and when it opened in company time. Include the cause
if it differs from the heading. On Previous repairs, lead with the cause
and include the opening time. Use the same times in the accessible names.
For visits that opened in the same minute on that unit, use the same
seconds and tie rules as Day. On a closed or cancelled job, show both
the opening and ending timestamps below the equipment heading. Keep
summary-only records readable without an action.
When a newer job arrives, refresh the matching accessible row even in a
previously downloaded history. Check the job version, independently of
the unit version. For older copies without a job version, use only a
job saved after the download. Remove a visit moved to another unit.
Never attach the cause, outcome or session of an older repair to its
replacement. Preserve unrelated history, access flags and download time.
Include a newly confirmed visit saved after the unit, even if its
downloaded history was empty. Require the same unit on the job and its
equipment details. Sort the combined list newest first. A later full
equipment refresh can remove those entries.
Open a completed repair directly from Previous repairs or Service history
and return to the same screen. On Equipment and Service history, name
the return button for its destination. Return to the visit when it opened
either screen, or to the unit when it opened history. A direct link to
history can open its unit. A direct link to equipment returns to Day. A previously confirmed report can remain
accessible after reassignment. For current work, prefer the accessible job.
Offline, check both the job and report against the saved unit and signed-in
account. Show the shared summary without a link when no destination is
available. Indicate when reconnecting will restore access to more details.

On Day and in job details, check saved pages for the unit’s model. Distinguish
no matching manual, no local pages, text only, some scans and scans for all
saved pages. Check local files before reporting saved scans. A storage error
leaves coverage unknown. Opening the service manual online requests a copy
for offline use. When disconnected, offer to read saved pages immediately.
Ask for a connection to download pages when no copy is present. Do not
promise the whole manual or offline guided checks.

Only a successful unfiltered `GET /v1/documents?limit=1` with an empty list
establishes that a company has no manuals. A failed check or a local miss
cannot establish that. Cache only the presence flag.
An empty online Library, a search miss or an unmatched unit helps the
technician ask the manual owner for a missing manual. Resolve the name
using `GET /v1/library/contact`. Keep the lookup separate from search.
Scope it to the signed-in user. Offline or on failure, refer to the lead
without naming anyone. Preserve the warning about unverified checks.
Leads and admins can open
the PDF upload form at `/admin/documents/new` on the same service. Open
it in the browser with its own sign-in. Do not include phone credentials,
search terms or job details in the link. The upload and confirmation
forms must fit a 320-pixel phone. Keep links and model choices at least
48 pixels wide and tall. Show the pending processing state
separately from a manual being ready. When offline, explain how to
recover saved pages without implying the online library is empty. Distinguish
an empty model from an empty phone. From the Library preview or selected
model, offer View saved pages when the phone holds other manuals, even
if the current equipment has no pages or only a few.
Before starting a diagnosis without a matching manual, tell the technician
that suggested checks are unverified. Allow them to continue.

Accept one to 300 characters in manual search. Keep a one-character code
usable online and on saved pages. Preserve the full code or part number
when a technician pastes it, including any zeros and punctuation.

In short manual previews, keep the matching term near the start so
the number of an earlier part does not displace the result.
When only the title matches, mark a shortened page preview with an
ellipsis. Keep complete characters at the cutoff.
Manual results keep page numbers beside the reference. When space is
tight, omit the decorative icon and move the page number below the title.
Keep the Open manual action inside the cover.
In Filter by model, remove old choices as soon as the technician changes
or clears the text. A temporary error must offer a retry with the same
text. Apply the model only when the technician picks a matching row.
A search with a selected model, including a unit's Service manual,
must confirm the same model ID in the response. Reject a missing or
unexpected scope before showing any page, fault code or part. The
technician can clear the Library filter to search across models.
On the Library tab, show offline status in the header. Put the manual
and page selectors directly below the cover so the first screen at
320 × 568 and normal text size fits search, the current manual and the
return to the active visit. With enlarged text, use the visible model
filter as the label when it names just one model. Keep the page count
and download state on the cover and give the title the full width.
Show Text saved separately from a complete download and mark pages that
have only text offline. Retry only the missing scans. Keep the unit
selected when narrowing matches to fault codes, wiring, parts,
procedures, specifications or other pages. Use the same model and page
type for online results, saved pages and temporary outages. Filter by the
source page before limiting results. Put an exact saved fault code ahead
of partial matches, ignoring case. Let the technician clear the page
type without losing the search. From saved results, load up to 20 fault
codes, 20 parts and 20 matching pages per batch. Indicate when more are
available. Search part numbers and descriptions even where the page text
omits the number. Within each saved batch show exact fault codes and
exact part numbers first, then partial matches. A fault description
that mentions a part must leave that part's own result above it.
Show the description and open the cited page as in live search.
For parts and fault codes, include the manual title and page number in
the button's accessible name. Announce the part description or the
visible likely causes along with the result.
Check that each downloaded part belongs to the referenced document and
page before replacing the saved index. Keep previously saved text and
scans on upgrade. Refresh the index at the next automatic download.
Append the next batch on request. Keep earlier matches usable after a
failed read and allow a retry. If several manuals are saved, allow search
within one of them, including manuals outside today's assignments when no
model is selected. Match the document ID, model and page type together.
Keep the manual filter on reconnect. Clear it on a model change, or
clear both filters when the search is cleared. Show the count above the
two filters so a narrow screen cannot squeeze it to a column of letters.
Keep the first result in reach while typing. From the end of the list,
Clear search returns to the search field. Keep the button in place from
the moment it appears at the end of the results, even after a filter
change. In a browser, measure the matches already requested together
and keep the full manual index virtualized. Show all page types returns
to the top with the same words. Returning from a page keeps the selected
result in view.
Opening a page offline uses its local image
or readable text, including when the online page was recently open. Keep the
warnings and text readable when a scan fails. Offer to retry the scan online,
distinguish a temporary in-memory copy from a saved page and restore missing
scan files on the next download. Read the current saved copy when returning
offline, even if an earlier text-only copy of that page is still in memory.
Check that a citation opens the requested page. A temporary server error
can use saved text and warnings. A 403, 404 or 410 removes that page, its
scan, parts and fault-code links. A manual download already in progress
must leave out the refused page and references, even if the response
arrives later. Keep the remaining pages available. Mark the download
incomplete and let the technician request a fresh copy. A new response
can restore an authorized page. Remove its old matches from open searches
and late results too, keeping other matches in order. Keep Done reading
in reach at all text sizes.

If the assistant stops, keep the session open. For a unit with a matching
manual, show its saved fault codes with links to the source pages and a
button to search the manual, even offline. Offer retry for temporary errors
and manual close-out even if there is no matching manual.

Before displaying a stored check, verify its server review and the fields
used on the phone. Reject unsupported payload versions, malformed parts
or probabilities, and readings outside the catalog’s physical limits.
Each suggested part number must occur in full in a verified manual quote.
A similar revision or past repair cannot establish compatibility.
Use the service’s Unicode scalar limits. Keep the step unavailable if the
scale cannot be drawn with finite values. A rejected check never restores
an older instruction or removes a technician’s safety stop.

Safety notes use the full text column above
the step and the conclusion. Day previews only the unanswered step, with
safety notes above it. Do not repeat completed instructions while waiting for
the next step or after an error. Keep the visit action above the tab bar
while safety notes scroll. Reading help includes the same safety notes.
On the active step, the technician sees what to do before
the assistant's likely cause. A source row includes the claim and opens its manual page
or past fix. Unconfirmed sources say so.

On a diagnosis, put the connection and queue status in the visit header.
Keep it in view while scrolling the check. Reserve the same space for a
saved visit, live data, offline work and sync trouble. Tap to see sync
status, retry a delayed send or review a rejected change. Losing a signal
must not move a choice or swap the measurement screen for a blank dial.
Show the instrument when the technician has entered a value. Show
“Draft saved” only after the value and unit reach local storage.
If saving the latest digits or unit fails, keep them on screen. Offer retry
on the keypad without moving its keys and on the step without submitting
a reading. Back from a visit waits for a pending write. If it fails, let
the technician keep editing or explicitly leave the unsaved change behind.
Keep any previous saved value. A failed write cannot block a later check
or prevent the removal of a visit the technician may no longer see.
Keep the step number and test label together. Move a long previous
value to its own line before breaking the step label.

Leave instructions and warnings visible while looking for a saved reading.
Open the keypad only once the phone can restore its value or has confirmed
there is none. If the lookup fails, offer Check again and keep the draft
intact. If Day cannot read the draft, let the technician retry on the
step preview. Continue visit still opens the instructions. Never show
Synced while the reading is still unknown.

The reading editor names the measurement above its blank readout. The unit
selector sits below the digits. On short phones with large text, use a
unit button beside the value to keep the decimal key clear of Record.
Expand choices on request and keep the digits when changing units. In
the shortest windows the header can show the step number. Keep the full
title in Help and available to screen readers. Keep the whole quantity
on the display. For a long reading at large text, shorten the action
and include the full value and unit in its accessibility hint.
Twelve keys occupy four fixed rows of three, with at least 64 dp per key. Process
even rapid sequences of digits in order. Allow 15 digits, enough for the
full resistance range and small decimals. Keep the first excess digit
visible, including in a reopened draft. Explain the limit and block
recording until the technician corrects the value. For a number beyond the
selected unit’s hard limits, show both limits and the unit. Explain a
malformed decimal separately. Use the same guidance on the instrument,
a correction and the repair check. Keep the digits and update the limits
in place when changing units. Give the expected range and the comparison
separate lines in both units. Keep the keypad in the same position even
when the converted tolerance needs more digits. An unusual but allowed reading still needs
confirmation. A change by one dial increment must retain the reading’s
decimal precision.
Apply every plus or minus press in order, including several presses before
the next frame, on both a new reading and a correction. If a technician
presses Record or Save before the adjusted number appears, keep editing.
Only submit a number the technician could see when they pressed the button.
The expected value and range comparison stay beside the reading. Reserve
space for the comparison. Distinguish the measured value from the difference
to the nearest limit. Label the difference as above or below range on the
instrument and in the conclusion. Keep the label below the dial, clear of
the ticks. When the keypad has little space, show Above range or Below range,
then High or Low if even that would wrap. Keep the full difference on the
instrument and in the accessible name. Abbreviate the scale marks where
needed, never the reading. Keep entered digits and unfinished decimals visible on
Day and the instrument. In the log, let Correct wrap below a long value.
Show warnings below the keypad without shifting
the keys. Bring an unusual value and its confirmation into view on request.
Require a fresh confirmation after any change to the digits or unit. On a compact
phone all twelve keys fit with the readout at standard text size, including
a 320 dp screen with 496 dp left between Android system bars. Keep the display
in view while scrolling for help unless the window or text size requires the
whole editor to scroll. Help replaces the keypad and submit action with safety
notes, the full step, its sources and a return to the keypad. Opening a source
and going back restores the unsubmitted digits, unit and confirmation for that step.
Keep each unfinished measurement in SQLite `sync_meta` under its server,
technician, visit and card sequence. Starting or clearing a later reading
cannot replace one from an earlier check. Read older single-draft entries
on their own card until edited, recorded or discarded. Check the owner on
every write. Day resumes only the current card. Profile must open the
selected step even when two readings belong to the same visit. Group
those drafts together in check order. When a technician follows a draft
link, keep the next question out of reach until the reading opens or
they choose to view the visit. Identify the step, offer a retry if the
phone cannot read it and explain if no draft is available. If the same
visit is open twice, show the latest saved edit or deletion in both views.
Clearing a resumed value keeps the keypad open for the next entry. While a
reading or skip for that card is in the outbox, count it once as a change,
including during retry or review. Keep the draft recoverable if the change
is refused and discarded. Only the matching event and values from that
technician retire the recovery copy. A different answer to the same
check cannot confirm it. When the queue includes a recovery copy, tell
the technician during discard where to find the unsent reading.
When a different phone completes the step, allow review of the earlier
draft beside the recorded response. Only the owner may remove it after
confirmation. Recheck the draft, assignment and recorded result against
the saved visit when confirming deletion, even with the review still open.
A compact phone uses a horizontal scale
in place of the dial. Only an explicit record action submits the value.
The keypad, instrument and correction editor require a unit compatible with
the measurement, even when offline. A technician can add a note or skip a
measurement with a reason. Typed answers are available on questions and inspections.
For temperature, gauge pressure and differential pressure, start a new
measurement in the company’s preferred system. Keep the unit controls in a
fixed order across both phones, the keypad and the correction editor. Show
°C before °F, kPa before psig and Pa before in. WC. The keypad follows the meter
unit the technician selects, including when a draft resumes. Express the dial,
expected range and difference in that unit. Convert a tolerance as a difference.
Compare the unrounded reading against the original range with the same tolerance
boundary as the server. Keep the entered precision and unit in the visit log
and transcript, including small nonzero readings. Show the rounded company
equivalent alongside it when the units differ. Keep a recheck in the first
reading’s unit.
Reopen saved quantities as plain decimal digits with a point when needed.
Avoid grouping, exponent notation and added zeros. A small nonzero reading
must stay nonzero even when the device formatter limits fractional digits.

A technician can correct the last reading or typed answer even after a
conclusion. In the correction button, keep a short result beside its
label. When they do not fit on one line, drop the separator and start the
whole reading or answer on a new line. Keep every digit and the unit
visible even at the largest text size.

Require a change to the current number, unit or answer before
submitting. Formatting the same number or adding spaces does not count.
Repeated corrections target the original event. Send the ID of the result
being edited, including when it is a correction awaiting sync. If another
result arrives while the editor or keypad is open, stop the save. Show the
saved result and the unsent edit together until the technician returns to
review the check. While correcting, keep the visit log available for
reference. Hide More actions and the log’s Correct button until the
editor or review closes. Opening and closing the log must preserve the
proposed value. Never apply the edit to a different answer. Back from
the correction editor, including Android Back, returns to the check
without submitting or leaving the diagnosis. Back from its keypad first
returns to the editor.

Use a three-line preview for a previous typed response on the next
question or inspection. Keep Correct beside it and open the full text
in the editor. While sending or waiting, keep the answer preview short
and open its complete entry in the visit log on tap. The preview never
changes the text sent to the server.

In the visit log,
show the complete step title, current answer and most recently replaced
answer. Keep all earlier answers in order in the completed transcript.
Check each citation separately. Link only pages and previous repairs the
server confirmed for this session. Hide unsupported directions, claims,
parts and hypotheses, including on older cached steps that lack evidence
review. Keep observations and corrections in order. A paused step offers
human review or a manual report. Day shows the same pause, reason and
warnings. Offer to view the visit without implying an answer, instructions
or sources are available. A request for another check is explicit.
Never record these actions as an observation. Show all choices equally,
without preselection or an example answer inferred from the title.
Offer a way to skip an unsafe check. With no confirmed reference for a
reading, open the visit log.
Label the suggested cause with a visible Details action. Show the latest
measurement and observation or answer, including corrections. Tap Your
answer to read it in the visit log. Allow the full cause to wrap on a
small screen. In the suggested repair, repeat the precautions and source
warnings before the proposed work. Give each part number a full line
above its description. Offer one tap to copy only the identifier. Confirm
success in the sheet. If the clipboard is unavailable, keep the number
selectable and explain how to copy it manually.
Keep model confidence and likelihood percentages out of the field UI.
From there, a technician can open the cited manual page or past repair.
Hide the sheet while that record is open.
Back returns to the same suggestion without submitting a decision.
Accepting or rejecting a proposal names its card sequence, even offline.
Only an explicit acceptance of the current proposal counts on a repair.
Name that action Accept & review. Returning to a saved repair from the
conclusion or More actions must not submit a decision. A technician can
return to review without submitting the same decision twice. If a manual
draft for this unit exists when they choose the suggestion, show their
notes and offer to resume the manual draft. Require confirmation before
replacing it. A changed unit never gets that shortcut.

For an assigned job already on the server, Visit follow-up opens a plan
without ending the job or diagnosis. Show the current result, named owner
and next update date on the job when available. Wait for an outstanding
unit change or closing action before editing. Record temporary work, a
needed part, approval or lead review, or an inability to verify. Ask for
the work and current service, next action, owner and update date.

When a technician chooses **Unable to verify** during close-out, explain
that closing ends any active follow-up. On a synced, assigned job, offer
**Plan a follow-up** once the repair draft is saved. Open the job plan,
including from a guided session. Keep the unsubmitted repair separate,
so the technician can go back to it without sharing or losing their work.

Store an unfinished plan as an account-scoped draft that can be resumed
from Profile. Preserve the job version, unit and retry key across restarts.
Offline edits remain on the phone until the technician checks the current
plan and explicitly saves online. A changed version or unit blocks posting.
Keep the draft for comparison until the user confirms discard. Never use
a draft as a customer update. Offer selectable text and explicit copy from
the current saved plan or the work action and explicit service result in a
confirmed repair. Keep technical notes separate. Copy never sends a message.

At **Work completed**, explain that the text can appear in a customer
update and point to **Service notes** or **Codes & notes**. At the notes
field, identify the team as the audience. Make both hints available to
screen readers. A validation error takes precedence until corrected.

Label the full internal summary **Copy office notes** on both repair
screens. Use one labelled action for it. Keep the two copy buttons
locked through the clipboard write. A pending or failed office check
must replace any earlier customer confirmation. Dismissing the office
preview, changing reports or leaving the screen also clears that
confirmation. After returning from the saved report, keep the updated
facts and review status. Clear any copy failure from the earlier screen.

From the close-out receipt and the saved report, check the confirmed repair
again before copying either message online. A newer version or different
handoff text must update the displayed report and require a second tap.
Keep the clipboard unchanged on lost access, connection failure, a mismatched
unit or a switch away from the report during the check. Offer the customer
message only when online. The separate internal summary is still available
for a queued close-out or a saved report offline. On a refusal, remove
the confirmed report from the receipt as well as the saved record. Never
fall back to showing its earlier local draft.

Use the same service result in the offline report preview and after sync.
Keep the technician's selection in the draft for the same unit, proposal and
check. If these change or a refused unit is replaced, retain the written
work for review and require a fresh decision on restoration.

A technician can enter a follow-up measurement in the original unit during
repair review. The report encodes it as the first line of the service notes
with the visible step number, source event sequence (ref) and original reading.
In older reports the number labelled step was the event sequence. Match those
headers by sequence only and preserve an unchanged measurement verbatim.
The same notes travel through
offline sync, edits and export. Reopening the report shows a comparison only
if the line still matches the source reading. In the editor, show the matched
measurement separately from the text field. Let the technician change it,
remove it or undo removal before saving. Save changes only when the report
would differ from the opened version. Before leaving an edited report
without saving, offer to keep editing or explicitly discard the changes.
Keep the form on screen while saving. Hold the submitted values read-only
during an edit submission so new typing cannot silently disappear.
Restore editing after a failed save. Leave immediately after success
or when no changes remain. A change to the text alone keeps the original
check. A conflict preserves the technician's own reading in
their copy and the updated report shows only the new version's evidence.
Give both bars the same scale, width and origin, even with enlarged text.
Show the expected value above them. Mark the same target interval above
both bars with a neutral bracket. A single mark is a reference without a
band. Include zero, both readings and the whole interval on that scale,
even when only the expected range extends below zero. Keep the numbers,
units and follow-up verdict in text.
Keep the matched comparison out of the free-text notes on the report.
Allow the full width for each service detail and its value. If the source
cannot be verified, leave the complete text available.

Use the same [job-note format](14-domain.md#6-deterministic-fsm-job-note-summary-fixgo)
on the phone and the server. Before sync, include the reviewed unit and serial.
Use the entered symptom, then the diagnosis symptom or the reported fault.
Prefer the confirmed summary once available. Copying the service summary
displays the copied text and offers a return to the report or the queue.
Mark the summary sensitive on Android. When clipboard access fails, leave
the full summary selectable for manual copying.

### Reviewing a saved follow-up

On the job, check this person's local draft on each return. Offer to
continue a draft offline. When the office already has a plan, distinguish
that owner's commitment from any unsent edit, including for screen readers.

Use the company calendar for Today, Tomorrow and the native date picker even
if the phone is in another time zone. Start the picker on the draft date
or the first eligible day, whichever is later. An overdue office commitment
requires a later date. On Android, switch from the month grid to the system
date wheels when a short or narrow window or enlarged text would clip the
calendar. Preserve the tentative selection when the layout changes. Apply it
only on confirmation. Cancelling must preserve even a partial draft.
Accept eight digits in year, month, day order or a
YYYY-MM-DD date. Keep incomplete input in the local draft and prevent
submission of impossible dates. Check for a past date in company time on
the phone and on the server. A date is still valid today. Flag an overdue
update on both the job and plan if either clock says the date has passed.
Keep the old date and action for correction. Do not offer the customer
message until an active owner and a current date are confirmed. On both native
apps the office must explicitly report that the plan is not overdue. If the
date or its status is missing or malformed, keep the plan visible with a
warning, withhold the customer preview and leave the clipboard untouched.

Show the current owner and customer update first. While the phone checks
the office plan, identify the check and keep any previous customer promise
out of view. Do not offer to copy or replace it until the check succeeds.
Keep local drafts available. On return to the app, supersede an outstanding
refresh of a saved plan. The office may have changed it in the meantime.
Check the saved plan again on **Copy customer update**, even when the app
has stayed open. If it changed, show the revised plan for review and wait
for a new tap. If the check fails or the technician leaves the screen,
leave the clipboard untouched. Copying never sends an update. Keep the
result beside the copy button and offer manual selection if the verified
update cannot be copied. Require **Edit follow-up**
to change a saved plan. If the job changed, show the current plan beside
the unsent draft before discard.
Even when the job version matches, show the office plan before a restored
or offline draft can replace it. Require a separate choice to continue
editing. Compare using the selected result, owner, date and unsent text.
Identify any missing details. Keep the unsent draft out of the customer
preview. Leave the owner unset on a new draft started without the office
plan. A response for a different job cannot supply a customer preview.
Only clear a submitted draft after a newer revision for the same job and unit.

### Asking for help during a visit

Label stopped cards as Paused. A technician has no question to answer
until the session receives a new supported step.

Offer **Ask a lead** on a stopped step, when guidance is unavailable and
in the visit menu. Keep the previous observation and its correction button
visible below safety information. A stop cannot accept a new diagnostic answer. A safety stop
can accept feedback but cannot solicit an alternative step. A technician
can still open the manual, record their own report or leave a follow-up.
For an assigned job, offer **Plan a follow-up** directly on the safety
stop and in the manual report. Repeat the stop before the repair fields.
Keep earlier observations in the log without prompting a new measurement.
Exclude any draft follow-up reading and ask for a fresh service decision.
Use neutral prompts. If an older draft used the disputed suggestion, hide
its cause and any unreviewed work and parts. Show the technician’s notes,
keep the original on the phone until discard or confirmed end, and never submit
the old draft. Identify the unit by its recorded details throughout the report.

Only a deliberate send to another active lead or administrator creates a
request. Explain that this is an in-app inbox. For urgent help, use the
company's direct contact procedure. Show the recipient and distinguish a
server receipt, an explicit acknowledgement and a reply. Refresh while a
question is waiting. On native phones check every 20 seconds while this
screen is open and online. Keep the current message and cancellation
action available during the check. Recheck the visit, assignment and
question history, with only one automatic check at a time. A newer
action, screen or foreground session supersedes the read. Drop refused
records and honor revocation even after leaving the screen.

In the native inbox and conversation show the company date, time and
short time zone for each question. Use the zone in effect at each
acknowledgement, reply or cancellation, including on a saved copy.
Repeat the date when the company day changes. The clock can show the
same hour twice when daylight saving time ends.

Cancellation requires confirmation. A closed visit or an unavailable
recipient must never cause automatic rerouting.

Day and Profile link leads and administrators to requests addressed to them.
Opening a request changes nothing. Show the latest synced evidence read-only,
including corrections, notes and protected photo links. Keep replies outside
the model transcript and customer report. Restrict all of these routes and
visit follow-up to the signed-in navigator, including direct links.

Save unsent questions by visit and replies by request on the current account's
phone. Drafts lists the destination without the message body. Never enqueue
or send on reconnect. Retain the request ID on an unchanged retry. Clear a
draft only on explicit discard or a matching receipt, including a later read
after a lost response. Preserve a competing edit for copying or discard.
On native phones, verify the question, visit, job, sender, recipient,
request time and the evidence for the returned status. A retry can return
the same question already acknowledged, answered, cancelled or ended. Never
retire the draft on a partial receipt, a conflicting status or an offline
copy. Offer a refresh before another attempt when delivery is uncertain.

When the technician opens a visit or checks requests, keep confirmed replies
with its saved copy. Offline, show the question, author, reply and company
times under **Saved replies**. A copy can be out of date. Reconnect for
pending requests, recipients, new replies, sending or cancellation. Do not
save a directory or a lead's inbox. Remove the copy on refusal of the job,
session or request history, or when the account's read cache is cleared.

## 7. Web verification build

`npx expo export --platform web` produces a single-page build that exercises the same
screens against a real server in Chromium. It is a verification target, not a product.

- One bundle: `expo-router` `asyncRoutes.web` is off, so every screen is in the first
  download and works offline after it loads, as on a phone.
- Serve the verification build's route HTML with `Cache-Control: no-store`.
  Replacing a bundle on the same origin must preserve saved work and load
  the chosen build on every route, even if the new export has an older timestamp.
- `expo-sqlite` runs as WebAssembly, which needs cross-origin isolation:
  `metro.config.js` sends `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: credentialless`, and a server hosting the build must too.
  A web dialog must own focus and respond to Escape from its first
  visible frame. In a photo detail, return to the same entry in the log.
  Dismiss dialogs immediately on close so a menu cannot take focus back
  from the next screen’s first field. Respect reduced motion on native
  dialogs, including the reading keypad and service summary.
  Use a profile with persistent site storage. A browser may handle
  asynchronous SQLite reads but lack synchronous worker calls. Record
  pending access removals immediately in a separate localStorage key per
  removal. Carry over any pending SQLite markers before opening saved
  work. Keep the old marker until the new one is stored.
  If the browser cannot open the database,
  offer retry and explain how to check site storage without clearing unsent work.
- The bearer token is kept in `localStorage` (`src/auth/credentials.web.ts`), page images are
  not saved for offline use, and hold-to-talk is hidden because browsers record WebM,
  which the API does not accept.
- The same Expo Router tab bar serves Day, Library and Profile on web and phones.

## 8. How to verify

- `just mobile-check`: frozen install, `tsc --noEmit`, `expo lint` with no warnings, and
  the Jest suites (offline cache and outbox against SQLite, sync engine, SSE parsing,
  step model, units, formatting, OpenAPI contract).
- `TestFieldToOfficeFlow` covers CSV preview, rejected rows, assignment,
  signed-out deep links, an unsupported part, offline help, lost receipt,
  a second signed-in phone, a copied customer update, a return visit,
  parts used, the exported work order and same-fault reopening. A second
  company starts with an administrator alone. Invite a lead and technician,
  link a model to a PDF rendered locally with scripted analysis, import
  sites, equipment and jobs, read the page offline, save an unverified
  report without signal and reconcile it to the original reference.
- `just mobile-e2e` and the mobile browser job in CI export the web build
  and run both journeys in `cmd/server/mobile_e2e_test.go`.
  `TestMobileFieldFlow` starts a disposable PostgreSQL 18 cluster and the
  real server with a scripted model provider and an in-memory object store, seeds one
  synthetic tenant, then `scripts/mobile-e2e.py` drives Chromium through a field day:
  sign in with an emailed code; identify a unit from a fake-camera nameplate; diagnose
  with a reading resumed after reload, correct it offline and again with the next
  check open. Require an answer to that check and use the latest reading in the
  conclusion, handoff and saved report. Drop a successful conclusion reply,
  reopen Day with the replay held and confirm the same event ID appears
  exactly once before and after the phone reports it synced. Reopen the
  edited repair draft offline. Add a follow-up reading
  and copy the FSM summary; look up a fault code and zoom its page; read the unit's
  history; create a job and cancel another with no signal; settle the resulting conflict
  under Needs attention; check Profile and sign out. The scripted checkpoints are checked with axe
  (WCAG 2.2 A/AA). Fail on page exceptions and console errors. Exclude
  Chromium’s resource errors for the interrupted requests and refused writes
  the flow deliberately exercises. It needs Chromium
  (`google-chrome` or `CHROME_BIN`), Playwright, Pillow, `AXE_CORE_JS` and `PG_BINDIR`;
  set `MOBILE_E2E_SHOTS` to keep a screenshot of each step and `MOBILE_E2E_WIDTH` /
  `MOBILE_E2E_HEIGHT` to choose the viewport. CI runs it on every pull
  request and keeps the screenshots as an artifact.
- Native builds are checked on devices with `npx expo run:ios` / `run:android`; the
  e2e run does not cover the camera, haptics, secure storage or hold-to-talk on phones.

### Review decisions on the phone

Refresh a report when opening it, including from a new receipt. A lead may
already have reviewed it and ended the technician's edit window.
Keep the review date separate from the repair outcome. A held label requires
a lead decision, even for a saved record. Show older held labels without a
source as unknown. Distinguish a possible automatic callback from a confirmed
one. Show the field team note with the report. Keep it out of the service
summary, clipboard handoff and customer copy.
