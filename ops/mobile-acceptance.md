# Mobile release checks

Use a synthetic tenant and separate technician and lead accounts. Keep sign-in
codes, customer records, equipment photos and provider credentials out of the
repository and test reports. Record the app version, source revision, API
revision, device, OS, network conditions and result of each run.

## Native release candidate

1. Follow [the native build guide](../apps/native/README.md#prepare-a-release).
   Keep `com.ductdelta.mobile`, its signing identity and the same API origin.
   Record the exact version and build number and verify both exceed the
   previous store build. Check the merged permissions on the signed binaries.
2. Run `just native-check` and `just native-live`. Run `just native-ios-ui`
   on a clean simulator and `just native-android-ui` on a disposable emulator.
   Check the login, Day, unit, guided reading, report edit, manual, photo and
   upgrade captures [side by side](../apps/native/README.md#review-both-platforms).
   Inspect compact and enlarged text at actual size.
3. Rehearse a signed in-place upgrade with a synthetic offline draft and an
   unsent change belonging to a second user. Review and move work from Sync.
   Interrupt the move once. Confirm one copy after retry, verify the second
   account separately and check attachments. Repeat the phone walkthrough
   with permission denial, a call interruption, airplane mode and relaunch.
4. Confirm the API continues to accept the preceding build during rollout.
   Keep that build available until the device checks and office handoff pass.
   A side-by-side Debug installation cannot prove store upgrade behavior.
5. In a diagnosis, start a note in the toolbar and continue it from the visit
   menu. Save a photo without attaching the note. Check the note survives and
   the photo has no caption. Try again with 501 characters in the draft and
   confirm the app keeps the full note. With a shorter note, explicitly add it
   as a caption and check the activity log.
6. Save a note and interrupt the connection after the server commits it.
   Quit, relaunch offline and open a saved manual page. Reconnect and retry.
   Confirm one entry in the visit log, one server event and no waiting copy.
   Reopen Note. The saved text must not reappear as a draft. Start a second
   note on this visit and check that it keeps only the new text.
7. Open two browser sessions on the same device type in the same minute.
   From Profile, cancel a sign-out, then revoke the intended session. Confirm
   the other session and the phone still work. Check a 429 response keeps
   both cancellation and the retry countdown visible.

### First-use field walkthrough

Try the following tasks on the current release and the candidate with
synthetic records. Alternate which build goes first. Let the technician
choose how to complete each task. Record the first tap, elapsed time,
corrections, requests for help and the final record. Repeat outdoors and
with the technician’s normal work gloves when safe. Keep all equipment
simulated. Avoid timing a live service or safety decision.

| Give the technician this task | Observe the result |
|---|---|
| Resume the second of two calls at the same site. The serials differ only at the beginning. | Check the complete serial and street before opening the job. Confirm the active visit stays identifiable at larger type. |
| Enter a temperature on the boundary of the expected range, then try a check without a tolerance. | Ask what each result means. Check that the needle remains distinct from the band and the second reading gives no pass or fail signal. |
| Close a repair without signal. Show the office what happened when the connection returns. | Confirm the technician can find the exact queued item and distinguish a local save from a server receipt. Listen for repeated success feedback after reopening History. |
| Copy a customer summary after adding a private service note. Change the report on a second phone during review. | Paste into a local scratch field. Confirm no private text appears and a changed report requires fresh review. Simulate a clipboard failure and check that only the intended message becomes selectable. |
| Schedule the next customer update while the phone and company are on different dates. | Cancel the calendar over a partial draft. Verify the text survives. Pick a later day, then check the company date on the saved follow-up. |

Review any wrong-unit choice, mistaken delivery confirmation or disclosure
of private text before interpreting time savings. Record physical results
separately from automated simulator and emulator output.

### Data disclosures

Before store submission, compare the Apple privacy report and Play Data
safety answers with the deployed API, service providers and published
privacy notice. Run `just mobile-privacy-check` from
the repository root against https://ductdelta.com/privacy. Stop distribution
if it fails. Follow the [site deployment guide](../apps/site/README.md#railway)
to restore the route and verify the public address again. Use the signed release
builds to check the merged manifests and network destinations.

- The [iPhone manifest](../apps/native/ios/DuctDelta/PrivacyInfo.xcprivacy)
  uses Apple’s [C617.1 reason](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacyaccessedapitypes/nsprivacyaccessedapitypereasons)
  for metadata on files in the app container. Earlier-work recovery checks
  whether the database exists and verifies saved attachments by size.
- Account identity and the device sign-in proof support access control.
  Job sites, messages, readings, notes, photos and recordings support the
  company’s service work. Check the linked account, content and diagnostic
  categories against the [privacy notice](../apps/site/src/pages/privacy.astro).
- The API records the account, route, timing, response size and status for
  service operation. The native clients contain no advertising SDKs,
  cross-app tracking or third-party analytics. Recheck if the deployment
  adds other processing, diagnostics, analytics or retained search terms.

## Build and server for the earlier Expo app

1. Release the matching API first. In particular the phone uses the detailed
   jobs list and search, in-progress jobs first on Day, history by completion
   date, site addresses and revisions, unit lookup by make and serial, manual
   model IDs on downloads and search results, offline part references,
   scoped nameplate and visit photo previews, missing upload receipts, history access
   flags, the ended diagnosis index, original unit labels and end receipts,
   voice symptom preview, equipment checks at start and close, and
   the expected result and proposal checks during replay. Check the same
   server for manual ownership, lead requests, visit follow-ups, reviewed
   evidence and explicit service results. Keep supporting the prior
   app while its users update. See [08 Interfaces](../design/08-interfaces.md).
2. Use `com.ductdelta.mobile` for both the Android package and iOS bundle.
   The EAS `production` profile reads the production environment. Supply
   `EXPO_PUBLIC_API_URL` at build time as an HTTPS origin without a path,
   credentials or query. Keep the same origin for updates. Work waiting
   on a phone stays tied to the server that recorded it. Before changing
   the address, sync outstanding work on the original build. For the first
   upgrade from a version that did not record its address, preserve the
   existing address. The app adds `/v1`. Public build variables ship in
   the app. Remove `EXPO_PUBLIC_PREVIEW_EMAIL`. Set `EXPO_PUBLIC_UPDATE_URL`
   when there is an HTTPS store link for this build. Without a link the
   update screen directs users to their app store.
3. From `apps/mobile`, with the intended origin exported, run
   `DUCTDELTA_RELEASE=1 pnpm exec expo config --type public` and
   `pnpm exec expo install --check`. Check the app ID, version and permission
   descriptions. Inspect the final merged Android manifest and iOS permissions.
   Check for camera and microphone access. Use `aapt dump badging` on
   the release APK. Camera, autofocus, microphone and Wi-Fi must be
   optional. Test typing, choosing a saved photo and syncing over mobile
   data with capture unavailable. Verify that the app does not ask for
   location, biometric access or broad device storage. Native libraries
   can add permissions during packaging. Use an in-place upgrade to keep local data.
4. From the repository root, run `just check`, `just mobile-check` and
   `just mobile-e2e`. The [CI job](../.github/workflows/ci.yml) lists the
   PostgreSQL 18, pgvector, Playwright, Pillow, Chromium and axe requirements.
   Set `MOBILE_E2E_SHOTS` to a private temporary directory. Repeat at
   `MOBILE_E2E_WIDTH=320 MOBILE_E2E_HEIGHT=568` for the compact layout.
   The exported web app uses its own origin. This test has a scripted model,
   fake camera, local code inbox and in-memory object store.
5. In the phone browser, save a new job with a site and issue. Reload
   immediately, then repeat while reconnecting. Delay the new document
   by 170 ms on the test service. Confirm the site survives on the phone,
   the server has one copy of the job and no sync starts in the departing
   page after navigation begins. Check the browser error log.

## Office and field handoff

Run the [file exchange](field-pilot.md) with two phones and an office
browser. Keep the original reference, job ID and unit constant throughout.
Use a separate empty company to check that no manuals, contacts, answers,
work orders or comparison rows appear across companies.

1. Leave Day open before assignment. Import the order and return to Day.
   Verify the site, serial, owner and reference. Download a diagram and
   open it after an offline restart. Test a second unit with no manual.
2. Use the scripted unsupported part with a real but irrelevant page.
   Confirm the visit is paused on Day and in the visit. The proposed
   part, recommendation and confidence must never become a repair.
3. Save a question in airplane mode. Restart. Reconnect without sending.
   Choose a lead, send once and lose the receipt. Check the duplicate
   count, acknowledgement and reply from the other phone. Reopen offline
   and read the saved reply. Confirm another account cannot read it.
4. Keep a repair draft. Record an open visit plan, name an owner and
   confirm the next update. Start an alternative offline draft at the
   same job version. Check that reconnect shows the saved plan above
   the unsent changes. Discard only the alternative. Check the repair,
   owner, update date and office export again.
5. Choose **Unable to verify** and type a reason. Switch to **Repaired
   and checked**. The reason must not become a test. Restart and switch
   back. The original reason must still be available. Enter a successful
   check on the return visit and confirm the report and parts used.
6. Check the office CSV and both customer previews. No private notes or
   discarded reason may appear in the customer update. The office sees
   a single report. A follow-up does not remain active after closure.
   Test correction, lead review and reopening on the original order.

## Phone walkthrough

Run the signed candidate on an Android phone with at most 3 GB of RAM and
an iPhone. Include the minimum supported OS versions. Repeat with enlarged
text, VoiceOver or TalkBack and the keyboard open. Include a 320 × 568 dp
Android window with three-button navigation. At standard size, check all
twelve keys are visible together with the reading and submit action. With
larger type, edit a long report with the keyboard open. The line being
typed and Save must stay in view. Dismiss the keyboard and check Cancel
without losing the edit. On iPhone, also open New job and type the issue,
switch between equipment fields with Next, then edit the last field of a
report. Check the primary action sits above the keyboard with no second
gap. Scroll to the last job search result while typing.

On the smallest iPhone, focus the team note in the visit. From normal
through the largest text size, check that Done stays aligned with the
field’s right edge and still responds to a tap in the trailing margin.

On the smallest iPhone at the largest text size, edit Work performed.
Check that the Customer update label and the entire field fit between
the heading and Save. Verify the full page name with VoiceOver. In the
test environment, return a wait on Save edits. Check that “countdown”
stays in one piece, every digit fits and Cancel stays still.

| Technician action | What to verify |
|---|---|
| Type an address at 200% text on a compact Android phone | At 320 × 568 dp, enter `alex@example.test` offline and request a code. Reopen the keyboard. Move the cursor from the first letter to the last. The whole address, brief error and Send code action should stay visible. A longer address should scroll to either end while editing. |
| Sign in, change the email, use an older code, then use the newest code | Only the newest valid code opens Day. The correct technician, company and local workday appear. |
| Change the server while signed in | Check that the changed server message gives a way to recover earlier work and shows no previous account or address. Repeat after a failed cleanup and restart. Confirm that the original account at the original server can resume that work. |
| Update in place with a draft and pending work | At the same origin, reopen offline with the same valid sign-in. With a new API origin or an unbound older profile, require a fresh code. Check that no old bearer or device proof reaches the new server and the original technician retains unsent changes. |
| Find a work order from Day and a completed visit in History | Search by site name, street, serial and fault, online and offline. An unassigned viewer cannot use the assigned technician's diagnostic tools. |
| Reopen Day with 51 new jobs after a diagnosis started | Continue the original diagnosis without loading another page. Check again after restarting offline. |
| Refresh Day with a visit in progress on the smallest iPhone | Use the largest accessibility text. Save a visit at Civic Center, delay the next Day response and reopen the app. Saved and its progress indicator must share one line. Check the full site name above Continue visit. With the same jobs in the reply, the active visit must stay in place when the date returns. |
| Follow two similar calls into Equipment | Open Service history on the unit. Distinguish the calls by status and opening time, then check both times on the cancelled visit. Download the unit first, change a job in dispatch, load the updated workday, disconnect and recheck the unit. Repeat on a separate unit known only from saved jobs. Download an unused unit, add a visit and check that it appears offline. In Previous repairs, check two repairs with the same cause open the correct reports. |
| Start a job, choose a site, type an issue and leave before creating it | Check the saved hint with the keyboard open and a screen reader. Day offers Finish new job. After a restart, check the address, original text and saved hint. Cancel Start over, then create once offline. Reopen the form. It should be blank. Verify one queued job. |
| Open History with over 50 open jobs | The latest completed visits appear immediately, including older jobs closed today. Offline, a saved visit stays readable when its report has never been downloaded. |
| Assign three visits with the same name and fault | Use two streets and two units on one street. Check the addresses and serials on Day and after reconnect. Select each with a screen reader. Compare the chosen unit with its job. Check same-day entries in History. |
| Change a job in dispatch between searches | Search by serial, go back and cancel the job in dispatch. Open History and immediately repeat the search. Both lists should say Cancelled. Disconnect and return to Day. Check it is absent from open work. Also try a reassignment between a lead’s personal and team views and reopen a past job during a slow refresh. |
| Narrow a broad offline search with 2,500 saved visits | Enter part of a common fault. Type the rest followed by a unique number. The old rows disappear on the first edit. Each keystroke stays responsive and only the new visit remains. Clear the text and confirm that the earlier matches stay hidden. |
| Search for two calls on the same unit and day | Use the same reported fault and open the calls a few seconds apart. Check the seconds on Day, in matching drafts and on the cancellation confirmation. Back out without cancelling. Search by serial. At 320 × 568 dp and 150% text, check the timestamp of the first result with the keyboard up. Disconnect. Check the address and serial on the first History row and the fault on Service history before scrolling. Check the company opening times on screen and with a screen reader. Disconnect, open each result and return to the same search. Repeat after both visits end. Verify the time each one closed or was cancelled. |
| Repeat a site and a unit search within 30 seconds | Have dispatch update the address before the repeat. Check the first result has the new address. Simulate a directory outage and retry from above the saved matches. After a refusal, drop the signal and retry with the server down. Only a successful read may restore the directory in this session. |
| Choose between two sites with the same name | Confirm the street and full serial. Check that a changed or removed address reaches the offline job. Open Maps, return to the same job and copy the address. Repeat with no map app. No location permission is needed. |
| Deny camera and microphone access, then allow each from Settings | Manual identification and typing remain available. Check the whole label, correct a serial, check the matching site and use the existing unit. |
| Interrupt a voice note with a call, then repeat with Home | Type an observation first. Start recording near the bottom of the screen. On return, read the full warning that no audio was sent. Check the draft, visit log and server. Start again and cancel. The warning should clear and stay gone. Repeat with large text on a small screen and with VoiceOver or TalkBack. |
| Start recording near the bottom and wait without swiping | Read the timer and check that Stop and Cancel are in reach. At the limit check both Save and Discard. Discard and confirm nothing was sent. Repeat at large text. Hold to record and slide away to cancel. While holding, the button must stay under your finger. Deny access and check that you can keep typing. |
| Hold Record through the one-minute limit | Type an observation first. Keep holding until review replaces Record. Release, discard the clip and tap Record once. Check that Stop and Cancel appear. Cancel and reopen the typed note. Confirm that the text is intact and neither take reached the visit log or server. |
| Start hands-free recording while typing | With large text, type an observation and keep the software keyboard open. Tap Record. Check that the keyboard disappears and both Stop and Cancel are visible without scrolling. Turn the Android phone sideways and check again. Cancel and verify the observation. |
| Take three fault photos on a compact screen | On Android start at the bottom of the issue form. After each shot, check that the whole new photo and its entire Remove button sit above the fixed actions without swiping. Enlarge the third photo, zoom and go back. Remove only that photo and check that the first two stay in order. |
| Leave a scanned nameplate unlinked overnight | Hold the save until cleanup removes the unclaimed upload. Restart, open the job and review the saved details. Try again. Confirm one replacement upload and one unit with the same serial, job link and photo. Repeat with a visit photo and a recording. Lose a reply and revoke access in separate runs. Neither a timeout nor an ordinary 404 should resend a file. |
| Review a visit photo after its upload expires | From the active visit open the review badge. Disconnect, view the photo, zoom in, and close it. Check that the same change and disabled retry are visible. Reconnect and retry. Verify one photo on that event. Repeat with a step photo. Check that an unrelated 404 and another technician cannot open the saved photo. |
| Review a failed nameplate while offline | Open the held job link. Check the label against the serial, zoom in and return to the photo. Try again must wait for a connection. Cancel discard and check both changes remain. Confirm discard in a second run and verify that the job has no pending link. A held repair must have a separate review. |
| Upgrade with saved unit details but no copy of an expired upload | Review the nameplate and cancel Save without photo. Reopen it, verify the corrected serial and confirm. Compare the saved unit and job IDs and all fields. Check that the server has no photo. An available file, another account or a different refusal must block this option. |
| Pause the upload of two photos | Confirm the photo number. Stop and check that both images and the symptom stay on screen. Start again, release the earlier reply and confirm a single diagnosis. |
| Edit the symptom or attach a photo, then use Back | Keep editing preserves the words and attachments. Discard changes returns to the job. Open the original issue, then start a diagnosis and check that no discard prompt interrupts it. |
| Hold to record a symptom, answer and measurement note | The button and release prompt say Transcribe, Send and Save respectively. Check each hands-free action too. Slide away while holding to discard. Confirm no clip was sent by the cancelled take. |
| Cancel a voice recording as it starts | Turn off access, tap Voice, cancel during the wait and allow access. There must be no live microphone or sent clip from the cancelled take. Try a new recording, then discard it. |
| Interrupt camera access or the first preview | A failed or stalled check offers the library and manual entry. Grant access and confirm a late denial cannot close the preview. With no first frame for eight seconds, retry and photograph two issues in a row. Keep the typed issue and both photos. |
| Another phone adds the same make and serial while this one is offline | Save a manual repair with parts before reconnecting. Open the matching job from Needs attention. Check the serial, site and model difference. Cancel once, disconnect, reconnect and confirm. Only the unit should link. Restart, check the recovered draft, submit and verify exactly one repair. Repeat with a changed job and check that the old selection cannot be confirmed. |
| Return from the camera to typed details | Block access, cancel an in-progress scan and cancel a retake. The original edits, label and site stay intact. Complete a replacement scan and check that the old serial does not carry over. |
| Add a note from either entry point on Android | Open Note from the toolbar, then from the visit menu. Both should show the keyboard immediately. Close it, repeat and type without tapping the field. Back must dismiss the keyboard, and closing the sheet must leave no later keyboard request. Save with the cursor still in the field. Reopen Note and check that the saved observation has left the draft. |
| Fail a visit draft write in an isolated test build | Start a meter draft and a note. Fail the next local write while typing. On Android at 320 × 568 dp, check the cursor and Retry with the keyboard up, then repeat at 200% text. Tap Retry once while storage is unavailable. Restore writes and retry. Restart offline and check both drafts. Neither should appear in the visit log. Fail a later edit, close the note, go Back and choose Leave without saving. Verify the earlier copy is intact. |
| Queue photos on two visits | Check the site and serial for each photo offline. Expire one upload. Confirm the visit in Needs attention, its spoken label and the discard sheet. Keep it, reconnect and verify one photo on the right job. Repeat after a reassignment. Once the phone learns of the change, the old visit label must disappear. No summary should reveal an address or file key. |
| Lose storage access and then transcription | Save a photo and a voice note on a measurement step. Check the recorder title, screen reader hint and save action. Expire one unclaimed recording. Check its length, job and purpose in the queue, review and discard sheet. Keep it and retry. Block file uploads only. Confirm the photo remains readable. Restore uploads with speech unavailable. Check the voice note, missing transcript and option to type. Add a typed note and verify it from another session. End the diagnosis and confirm both notes and the single recording after replay. |
| Lose speech while answering a question | Check that sending the voice answer does not repeat the previous reading. Restart offline. Find Type answer on the unanswered step without opening a menu. Enter a response, restore speech and check the log. The typed answer stays with its question. The late transcript appears once under Voice answer. |
| Adjust faster than the dial redraws | Start at 2.1. Send three quick increases. Look for 5.1. Press increase and Record before it redraws. The draft should read 6.1 and the server should have no reading. Record the visible value once. Repeat with decreases and Save on a correction. |
| Compare a value to a range | Enter 2.1 µF against 4.7–5.3 µF. Check the comparison reports 2.6 µF below range. Back out of the keypad. Change the reading through the range to 6.1 µF. Check for 0.8 µF above range, record it and confirm 6.1 µF in the log. |
| Save a long answer without signal | Enter 4,000 characters including a long unbroken identifier. Scroll down and check that the safety notice stays aligned. Check that the connection action stays in reach. Tap the preview and compare the full answer in the log. Reconnect. On the next question, open Correct and verify the same text is present. |
| Change the question while the technician types | Take the phone offline with an answer open and enter text. Submit an answer on another device, then reconnect. Compare the recorded response and unsent text. Save the text as a note, restart and check that one answer and one note appear. Repeat with a late transcript and dismiss the review without saving. |
| Scroll from Voice, then deliberately hold it | Start a slow swipe on Record, pause off the button and lift. Repeat quickly in both directions. The visit scrolls without a permission prompt. Repeat after granting access and check that the microphone stays off. During a hold, slide away, return to the button and release. Check that nothing was queued. Hold again and release inside to send once. A tap or first permission prompt requires a separate send. |
| Upgrade after opening a manual and a photo | With a pending upload, open a saved diagram, a nameplate and a visit photo. Upgrade offline. Verify the pending upload and managed diagram still open. On an instrumented phone, confirm the viewer has no separate disk copies, including after reopening the diagram. |
| Interrupt a diagram download or reach the 250 MB limit | Check for Text saved and the pages marked Text only offline. Read text, retry, check the diagrams, restart and verify that other open jobs kept their pages. |
| Choose from a long saved directory | Without signal, find a unit by serial beyond the first 50 results. Clear search, load more and pick it. Repeat for a site. During a temporary outage, keep both the saved choices and the option to retry the full list. |
| Paste a make and model into jobs, units and Library’s model filter | Match the displayed label in jobs and units online and offline. In Library, change the model while results are visible. Check that the old choices disappear at once. After a temporary failure, retry with the same text and pick the matching family. |
| Look up a one-digit code or a numeric part | Use a catalogue entry with leading zeros, a slash or a decimal. Check the full number, source and page, including offline after restarting. Refresh a shared manual after a part is removed. Only the current parts should appear under both models. Type a one-digit code. Open the right page in the online Library and again with the manual saved and signal off. |
| Find a part mentioned in a fault description | Search by the full part number while offline. The first matching part opens the parts page. The fault still opens its own page. Ask the screen reader for each result’s manual, page and visible details. |
| Filter a shared code to one model | Give two families from the same manufacturer different manuals. From a job, check that only the matching manual appears, even with one hit. A response with a missing or wrong model ID must show no suggested pages. Search again in the unfiltered Library to find both. |
| Search the library for a fault with the keyboard open | On a small phone at 150% text, open a saved match above the keyboard. Return to the same query and model. Verify the likely causes and visit shortcut return. On Android hide the keyboard with Back and tap Clear search inside the field. Type a second query without tapping the field again. |
| Start a diagnosis on a unit with no manual. Search for an absent page online | The technician sees the warning before starting and knows whom to ask. Leads and admins can open the web upload form, sign in separately, choose a model and upload a PDF. Check for a pending status before the service makes the manual available. No phone credentials, job or search terms appear in the link. |
| Choose between two long manuals for one unit | Jump to the same page number in each. A missing page must stay missing. Turn one page either way and return to the original search or reading in one step. |
| Enlarge a saved diagram with a heading near the top | Check the warning first. Double-tap a line, pinch, pan to each edge, use Zoom in twice from the top, then Fit. Check that all controls are visible and the page footer is unobstructed. |
| Open a service manual and a fault code, then disconnect | Saved text, warnings and downloaded scans remain available. An interrupted scan download can be retried. |
| Read saved pages at 200% text on a 320 dp Android screen | Specifications and Fault codes each fit on one line with the page number below. Both rows open the correct page. The warning remains readable and the next page control stays available. |
| Start a diagnosis with a photo and a spoken issue | Check and revise the transcript before starting. Confirm actual speech and upload providers work in staging. Test discard, background interruption and a typed answer. |
| Lose access to a saved unit | Slow down the unit lookup and check the saved label. Refuse access. After restarting offline verify that the unit history is still unavailable, including when the job was saved separately. Restore access, retry and open the unit offline. |
| Reopen Equipment after confirming a scan | Compare the serial with the zoomed nameplate. Interrupt the first request and retry. Disconnect and check that the serial remains visible and the preview requires a connection. |
| End a diagnosis, lose the first reply and block subsequent visit reads | Choose escalation and record a note. Reconnect and verify a single event after replay. Go offline, open View visit log from the job and confirm the note, reason and serial. Close the log to return to the job. Check that correcting a reading and capturing new evidence are unavailable. |
| Change equipment after ending a diagnosis on the wrong unit | Check the new unit on the job and start form. The log must show the original serial and explain that the equipment changed. On an older visit without a label it must leave the unit unknown. Deny access to the old log and check that the job still offers the authorized next action. |
| Start the same visit from two phones | Type a different issue and add photos on the second phone. Start on the first, then submit on the second. Compare the two issues. Cancel the discard prompt. Add the new observations offline and check both photos after a phone restart. Reconnect. Verify the original symptom and check, one note and one copy of each photo. Repeat with a refresh during entry. |
| Lose the start reply and the next job read | Retry without changes. Reuse the exact start request and attachments. Repeat with edited words. Add just the new note to the confirmed visit. A reassignment, pending closure or different visit must block the addition. |
| Start again on the corrected unit and cut coverage after the confirmation | Block all following job and session reads. Return to the job, resume and relaunch offline. The current visit uses the replacement unit. Earlier visit log shows the original serial, reason and note without live controls. Check again after reconnecting. |
| End two diagnoses and sign one manual report | Open the repair from History. Check the company time, original unit, end reason and note for each earlier log. Reopen the job and end another diagnosis. That later log must stay off the earlier report. Deny access to the job and check again offline. |
| End the same visit from two devices | Queue a wrong-unit request with a note offline. End the diagnosis by escalation on the second device. Reconnect the first phone. In Needs attention, copy the original note and discard the refused request. Confirm that only the escalation was recorded. |
| Reopen photos in the visit log and completed transcript | Zoom a pending photo offline. Reconnect, step through the fault photos and retry a failed preview. Check that the previous image clears and a different account cannot open it. |
| Lose transcript access during a local write | Open a completed report and its transcript. Return 403 for the transcript, interrupt the app while deleting the saved copy and reopen offline. The report should still be readable without the transcript or its readings. Restore access and retry. |
| Reconnect while opening a private photo | Return HTTP 429 with a one-second wait, then serve the photo. It should open without another tap. Switch photos or close the viewer during the wait and check that the first one is never requested again. A longer wait disables Retry and counts down. Close stays available. Retry only on the next tap. |
| Refuse a diagnosis or report edit for four seconds | Use a short screen and submit from the far end of the form. Read the reason without scrolling. Keep the issue, photos, work and notes. Only the submit action waits. Change the text during the countdown. Check that sending requires a tap and uses the new words. Each photo should transfer once. Interrupt a third upload, replace the first photo and check that the retained photo keeps its place ahead of the new one. |
| Enter 5.01 in quick succession and repeat with enlarged text | All four taps register. The number and decimal keys stay in place when the range appears. A changed value requires a new confirmation before recording an unusual result. |
| Open Start over on a saved job | Check the first visible frame and the settled prompt at large text sizes. Keep draft and Discard draft must stay in place. Choose Keep draft immediately and after the prompt settles. Verify the issue and site both survive. |
| Advance the job from another phone while the keypad is open | The old editor closes and the new check starts at its warnings. Let only the job refresh. Withhold the old answer and use Update visit, then retry. Open the original draft and compare both readings. Keep it, cancel deletion, then discard only that draft. Check that the server still has just the other phone’s reading. |
| Save drafts for two measurements in one visit | Keep the earlier draft after another phone answers. Type a reading for the next check. Restart offline. Select each step in Profile. The earlier step opens a comparison. The current step opens the keypad. Clear and retype one value. Check both drafts before and after a refused send. |
| Write a report and then start a diagnosis | Open Earlier repair draft from the job, visit and Profile. Disconnect, review the serial and notes, choose Use earlier draft, edit the symptom and restart. Only one draft should remain. Check that no report was sent. Repeat with an existing diagnosis draft and verify both survive. |
| Queue a report, close the job on another phone and have the lead reopen it on the same unit | Reconnect. Check that the job remains active, only the confirmed repair appears and the earlier report is in Needs attention. Compare the causes, actions and confirmation time. Copy the unsent report and check that the confirmed work is absent from the copy. Repeat with an unfinished draft. Read the old notes, keep them, then start a new report. Check that the new repair and prior confirmed repair both appear once. |
| Save two repair drafts for the same site | Go offline and open each from Profile by serial number. Verify the right visit and work. Change one unit on another device and refresh. Check that the old draft warns of the change, hides both serials and cannot be submitted. |
| Return while a draft is saving | Change the last digit or word, then immediately use Back or Keep job open. Repeat as the saved message appears. Each tap should go back one screen. Reopen offline and check the last edit. Keep editing must cancel the request, even after the save finishes. |
| Leave a reading unsubmitted and a repair partly written | Open Profile and On this phone. The drafts are separate from changes waiting to send. Disconnect. Reopen each form from Drafts, check its contents and go back. The sign-out warning must also open this list and keep you signed in. Confirm that no reading or decision was sent. |
| Delay the draft lookup, then simulate a failed local write in an isolated test build | Keep the keypad closed until the value is known. Check again must restore the old digits. Force the next save to fail. Confirm Retry keeps the same value without recording it. Press Back while the save is pending. Keep editing must preserve the edit. Leaving without saving must preserve the earlier draft. |
| Fail a local draft write on a new job and a repair report | With the keyboard up, check that the active field and recovery action are visible. Press Back during the write. Tap the original Keep editing position after failure. Retry the last edit and reopen it offline. Verify an empty queue. Repeat with Leave without saving and verify that the older copy remains. Revoke access while the prompt is open and check that sign-in takes priority. |
| Enter a long synthetic reading on a resistance check | Check 1000000000 Ω on the keypad, Day, the instrument, the unusual-value confirmation and the visit log. The decimal key must not move as digits arrive. Correct must fit. Type more than 15 digits. Verify that recording stays disabled after restart until the value is corrected. |
| Flag a safety concern offline | Choose a missing tool first, then Not safe to do. Confirm Stop guided checks (Stop and skip unsafe check on native phones). Reopen offline and after sync. The check and any later suggestion stay hidden. On native phones verify Review safety stop on Day. Check that the report shows as recorded only after the visit confirms it. Ask a lead, add a note and open manual close-out. No lead request is sent until you send one. |
| Send a question to a lead after stopping a check | First verify that the safety report created no request. Choose a lead and type a question. Leave, return and send once. Check the recipient, the sharing notice and the contact guidance for urgent help. The check must stay stopped. |
| Receive an acknowledgement and a reply | On the recipient’s phone, open the question without acknowledging it. Check the synced evidence. Acknowledge, then reply. Keep the question open on the technician’s phone. The waiting message, acknowledgement and reply must appear in order without a manual refresh. |
| Slow the connection while waiting for a lead | On native phones pause the job read during the automatic reply check. Read the question, open Cancel request and choose Go back. Release the read. Confirm the request remains open. Then cancel, confirm once and check both phones. |
| Lose the response to a sent question | Reconnect with the same account. Reopen the visit and verify that the recipient received one question. An unchanged retry uses the same request ID. A separately edited draft stays on the phone. |
| Open a confirmed reply without signal | After a restart read the saved question, author, reply and company time. The recipient list, sending and cancellation must be unavailable. Reassign the job, reconnect and refresh. After access is refused the old reply must also be unavailable offline. |
| Review a suggested cause | Add a visit photo. Open it from the log, check that it appears once and confirm the suggestion remains unaccepted. Report the suggestion as unsafe. No alternative switch or further steps are available. |
| Upgrade with a refused visit photo | Open the retained photo offline from Needs attention. Reconnect and retry. Check for one photo on the same visit, with the original event ID, key and no new upload. |
| Enter a reading and return from Day | The draft, unit and safety notes remain. Review an unusual reading, correct it twice and check the visit log. Decline a suggestion, request another step and write a finding yourself. |
| Review two changes with the same summary | Save two matching entries offline. Check that each has a different time or sequence in On this phone. If both are refused, open the second, verify its time on the card and discard sheet, cancel, then discard only that one. Restart and confirm the first remains. |
| Look up a value while correcting it | Change 2.1 to 3.1 µF. Open the log. Check the recorded 2.1 µF without a second Correct button. Close the log and verify that Save still shows 3.1 µF. More actions returns when you cancel the edit. |
| Edit an earlier reading on two phones | Use the same account. Take the first phone offline and change 2.1 to 3.1 µF. Save 4.1 µF on the other phone. Reconnect with the first editor open. Check both values. Confirm that the badge says Online when the unsent edit is visible and the connection is idle. Review the new result and check that Synced returns. Repeat after saving offline. Recover 3.1 µF in Needs attention and verify 4.1 µF remains on the server. Try a typed answer too. |
| Open Details on a suggested cause | Verify the reading and corrected answer. Open Your answer and return. Check the warnings before the proposed work. Copy a part number and paste it into a test field. Check the entire identifier and no description. Open the cited page, interact with it and return. Check that no decision was recorded. |
| Use Android Back in a correction | Return from the keypad to the editor, then to the check. Confirm the original reading and the job remain unchanged. |
| Simulate an assistant outage in an isolated test environment | Retry, use the unit manual or record the repair directly. A stopped assistant must leave the technician a way to finish the visit. |
| Start a manual repair from a suggestion, then leave it offline | Resume from Day, Library, Profile and the conclusion. Check the same work appears each time and there is no acceptance in the queue. Choose Accept & review. Keep the draft, then reopen the suggestion. Confirm exactly one acceptance and require confirmation to replace the report. |
| Lose the response after accepting a suggestion | Edit the repair before the reply arrives. Restart with the replay held. Check Day shows one sending change. Let it finish, go offline and reopen the draft. Verify the edit survived and the server recorded the original acceptance once. |
| Close a visit offline and reconnect | The phone distinguishes a saved report from a confirmed close. Verify the unit, parts, refrigerant, readings and summary in History. Check the paste result in a test field. |
| Reopen an order without changing its report | Keep the receipt, saved report and office report open. Reopen the job as an unexpected visit. On each screen try Copy customer update. The clipboard stays unchanged. Check that the earlier service notes remain available. Choose View job on the receipt and verify the same work order is in progress. Close it again and confirm only the newest report offers a customer update. |
| Correct a later error with the keyboard open | Add two parts. Leave the cause and first part number blank. Try Save. On iPhone, read the whole cause warning above the action after the keyboard settles. Drag away and check that the form stays where you leave it. Enter a cause, try Save and read the complete part number warning. Switch from Qty back to Part number with the keyboard up. Dismiss the keyboard. Position the second Description near the bottom, then tap it directly. Keep its Optional hint and Save in view. Repeat after dismissing and reopening the keyboard on that field. Repeat in a phone browser at a height of 365 pixels. |
| Edit repeated entries with a screen reader | Add two parts and two refrigerants. Navigate by input. Check the field and row are announced together. Correct a missing part number and confirm the correction clears. Edit the second entries, remove the first entries and confirm the remaining values and labels match. |
| Type and save in quick succession | Apply two issue shortcuts after typing a customer description. Check all three lines. On the repair, enter a part and quantity, change a reading, then immediately save the work done. Compare the reopened report with the last input. Repeat while editing the completed report. |
| Add a fault code to a report on a small phone | Paste 41 characters. Check that the phone preserves the text and stops Add, Return and Save with a clear message. Correct it to 40 wide characters. Read and remove the entire code, then type E9 and save without pressing Add. Confirm only E9 on the report. |
| Change the assigned unit while entering a report online | Save before refreshing the job. Check that the receipt shows Report needs review, the original serial and the work entered. Open Review unsent report and check the notes. The replacement unit must have no new repair. |
| Change the assigned unit before a queued repair sends | No repair attaches to the replacement unit. Review and copy the refused report in Needs attention. Check retry and discard separately. |
| Change two jobs in dispatch before their cancellations arrive | Distinguish both requests in On this phone by work order or updated fault, including with a screen reader. Open the second and choose View job. Confirm the right job, discard only that request and verify that both jobs are unchanged. |
| Edit a report on the phone and change it as a lead before saving | Keep the follow-up reading while revising service notes. Remove and restore it. Copy the unsaved edits after the conflict. Only the lead’s version should be on the server. |
| Change a customer commitment during a slow refresh | Hold the old plan response. Check the job and plan screens for an outdated deadline or copy action. Change the next step in the office, return to the phone and release the delayed reply. Only the new step may be copied. |
| Keep the plan open during an office edit | Copy harmless text elsewhere first. Change the plan in dispatch without leaving the phone screen. Tap Copy. The clipboard stays unchanged. Review the new plan and copy it. Repeat after the company date passes the deadline. Confirm the team sees the overdue update and can set a new date. |
| Tell two similar devices apart | Sign in on two phones of the same type within one minute. From a third phone, compare the sign-in times on screen and with the screen reader. Check the selected time on the confirmation while offline. Cancel and confirm both sessions still work. |
| Sign another device out after a rate limit and lose the success response | Wait for the countdown. Confirm that the removal needs another tap and Keep signed in remains available. A fresh device list must confirm that only the selected device lost access. |
| Revoke the phone from another session while a change waits | The next authenticated request expires access. A different technician cannot view or send the first user's work. Sign the first user back in and verify one accepted change. |
| Stop the app during sign-out and restart offline | The previous account stays locked. After cleanup, sign in as a different technician and check that records, queued work and media do not cross accounts. |
| Retire a test app version with unsent work and install the update over it | The old build stays on the update screen after HTTP 426 and an offline restart. The unsent count stays visible. The updated build recovers the queue. Repeat with restored server support and an expired session. Only the original technician can send the change. Never uninstall or clear app storage during this test. |
| Correct a confirmed repair from another device | Keep its receipt and its saved report open. Change the work and switch from repaired to unverified with a reason. Copy from each open screen. The first tap must update the screen and leave the clipboard alone. On the second tap, only the internal summary may contain the reason. Repeat while backgrounding the app during the check and after withdrawing access. |
| Upgrade with a failed service check waiting | On a previous build that allowed it, queue “Repaired and checked” with “Test failed.” and a private note. Test a manual report and an accepted diagnosis with a measured recheck. Upgrade in place and reconnect. Confirm the job stays open and the internal copy says Needs review. The warning, main action, job and saved close link must open the same unsent report. On a guided visit, also try the list, Library and Profile. No route should offer a blank second report. |
| Correct the refused check offline | Cancel once. Confirm the original is still available. Try the failed test again, then record a successful retest or choose Unable to verify and enter a reason. Save offline, restart and reconnect. Check one report, unchanged readings, parts and private notes. Only the work and selected outcome should reach the customer update. A different job on the same unit must stay unchanged. |
| Update over an older queued repair | Before the update, link a new unit offline, record two of the same part and queue the report. Upgrade in place and reconnect. Verify the original job, one unit, one report and quantity two. For a report with no service result, the CSV field stays blank and the customer update makes no claim about restoration. |
| Update over an unfinished repair draft | Repeat without submitting. Check the original cause, work, parts and notes. Neither service result is selected. Also try an older draft with suggested work. Remove unused items and confirm the work and quantities before saving. Check the office received only the corrected parts. |

## Recovery and timing

1. Measure a signed-in cold launch to the usable Day list. The reference
   Android target is at most three seconds. Record when the saved job can
   be selected separately from the first activity frame. Repeat offline.
   During a slow start, check for a blank frame between the launch screen
   and Day. The previous account's jobs must never appear.
2. Open an assigned visit and disconnect. Add twenty individually numbered
   notes. Confirm twenty pending changes in Profile and none on the server.
3. Force-stop the app, reboot the phone and reopen without connectivity.
   Check that all twenty are still available.
4. Restore a measured 3G link. Time from restored connectivity to server
   acceptance and separately to the phone showing that everything synced.
   Check that the server has exactly twenty notes in sequence, once each,
   within ten seconds. Repeat with a lost response and check for duplicates.
   Keep the app open and the server's idle connections alive. Switch from
   Wi-Fi to airplane mode for a minute and then to mobile data. Repeat
   in reverse. Include both a change queued after disconnecting and a
   transfer interrupted while waiting for a response. Confirm that a
   new connection carries the pending work without an app restart. Use an
   installed Android build for this check.
5. Run a separate interruption with photos and audio. Confirm each stored
   object belongs to the visit, retry a failed upload and check the result
   after restarting. Record the media sizes separately from the note test.
6. In a local test fixture, return two conflicting results for the same
   repair ID after the server accepts it. The phone should keep the report
   pending, then retry under the same ID. Confirm one stored repair.
   Repeat with a reading and change only the step in the reply. Keep the
   draft until confirmation. A separate job with a valid result in the same
   batch should still finish.

The [quality targets](../design/03-quality.md), [mobile specification](../design/17-mobile.md)
and [external acceptance checks](backend-acceptance.md#external-acceptance)
define the release criteria. Keep browser, emulator, physical device,
provider and technician-study results separate.
