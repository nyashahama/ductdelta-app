# DuctDelta native field apps

Run commands from the repository root. Both apps bundle
[`shared/units.json`](shared/units.json), the offline
[Data & privacy explanation](shared/data-use.txt) and resources from
[`apps/mobile/assets`](../mobile/assets).

| Client | Tools |
| --- | --- |
| SwiftUI for iPhone, iOS 17+ | Use macOS with Xcode, an iPhone simulator runtime and XcodeGen 2.44.1. [CI](../../.github/workflows/native.yml) prefers stable Xcode 26 on Apple silicon and uses the Intel host default for a compact phone. |
| Jetpack Compose, Android 8+ (API 26) | Use JDK 17, Android SDK platform 37.2 (compile), platform tools and the Gradle 9.9.4 wrapper. The target remains API 36. Export `ANDROID_HOME` or set `sdk.dir` in `apps/native/android/local.properties`. |

## Run a preview

Debug defaults to `http://127.0.0.1:8787`. Leave the Xcode build setting
`DUCTDELTA_ORIGIN` and Gradle property `ductDeltaOrigin` unset for loopback.
Gradle requires HTTPS for any explicit origin, including Debug.
Start the synthetic server in a separate terminal with Python 3.9+.

```sh
python3 apps/native/checks/fixture.py
```

**iPhone** — Generate the project from [project.yml](ios/project.yml).
Choose the DuctDelta scheme and an iPhone simulator in Xcode, then press Run.
Regenerate after changing the spec or adding source files.

```sh
(cd apps/native/ios && xcodegen generate && open DuctDelta.xcodeproj)
```

To run a tested build directly, download the ios-preview-ARM64
(Apple silicon) or ios-preview-X64 (Intel) artifact from the native workflow.
Extract the outer archive and boot a single iPhone simulator in Xcode.
These commands use the app that CI tested, archived, unpacked and launched.

```sh
ditto -x -k DuctDelta-simulator.zip .
xcrun simctl install booted DuctDelta.app
xcrun simctl launch booted com.ductdelta.mobile.nativepreview
```

**Android** — Boot one emulator with `adb` on your path. Forward the device's
loopback port to the host, install the debug APK and launch it.

```sh
adb reverse tcp:8787 tcp:8787
(cd apps/native/android && ./gradlew installDebug)
adb shell am start -W -n com.ductdelta.mobile.nativepreview/com.ductdelta.mobile.MainActivity
```

Enter `alex@example.test`, tap **Send code** and enter `123456`. Continue
the Civic Center visit and save a reading of 54 °F. Look for
**Is the fan running?** The fixture supports a limited walkthrough and
resets on restart.

### Use the local Go API

Stop the fixture and use a fresh simulator or emulator to isolate saved sessions.
Follow [local setup](../../README.md#develop) through `just migrate`. Quote both
database URLs in `.env` and set `HTTP_ADDR=127.0.0.1:8787`,
`BASE_URL=http://127.0.0.1:8787` and `EMAIL_PROVIDER=log` before loading it.
Provision a synthetic company once on a new development database.

```sh
go run ./cmd/admin provision-tenant -name 'Field Lab' -admin-name 'Test Admin' \
  -admin-email admin@example.test
just dev
```

In a second terminal with the same environment run
`METRICS_ADDR=127.0.0.1:9091 just worker`. Launch Debug as above and use the
code in the worker terminal for the provisioned account. See the
[field pilot guide](../../ops/field-pilot.md#rehearse-with-a-clean-company)
to invite a technician and assign synthetic work. On physical iPhones,
loopback reaches the phone itself. Set `DUCTDELTA_ORIGIN` to a reachable
HTTPS origin when building for a phone.

## Editing field wording

Use the English message groups in [FieldKit](ios/Sources/FieldKit/Messages)
and [Android](android/app/src/main/java/com/ductdelta/mobile/messages).
The groups follow the task, such as VisitStrings for checks and
ReportStrings for service reports. Keep complete phrases together, including
accessibility labels, grammatical number and any values they display.
Use separate keys for platform-specific actions.

ScreenStrings provides the titles. Keep draft keys, section identifiers,
API values, existing report markers and the technician’s own comments
independent of any label change. For example, a skip can send the reason
code `no_access` while a technician may type those same characters into a note.
Only the former should appear as “Can’t reach it”.

## Verify

Use `just native-check` for the three host commands below. Use
`just native-live` for the full API run or pass case names, for example
`just native-live ios-reopen android-reopen`. From the same checkout,
`just native-ios-ui` and `just native-android-ui` run the respective device
walkthroughs. The Android recipe builds the APK and checks for an emulator.

```sh
python3 -m unittest discover -s apps/native/checks
(cd apps/native/ios && swift test)
(cd apps/native/android && ./gradlew testDebugUnitTest assembleDebug lintDebug)
```

Python checks the upgrade helper, packaging, theme and shared wording.
[Message tests](checks/test_messages.py) compare common labels, screen
titles and reason codes, and flag English literals in common UI controls. SwiftPM tests FieldKit on
macOS 14+ or Linux (Swift tools 5.9+, plus `pkg-config` and `libsqlite3-dev`
on Linux). Linux excludes SwiftUI and the Apple event stream implementation.
Android unit tests run on the JVM. Both suites skip live cases outside the harness.
`just mobile-check` covers the separate Expo app.

**API integration** — Run `python3 apps/native/checks/live.py` for all sixteen
cases or append any of `ios`, `android`, `ios-help`, `android-help`,
`ios-report`, `android-report`, `ios-reopen`, `android-reopen`, `ios-devices`,
`android-devices`, `ios-safety`, `android-safety`, `ios-queue`, `android-queue`,
`ios-drain` or `android-drain`.
The device cases sign the same technician in twice, revoke one session, then
check both phones against the API. The drain cases save 20 observations offline,
restart and send them. The queue cases also drop the first committed response
before reconciliation, restart and retry. Both verify the original IDs,
order and text on the server and an empty queue after another restart.

For these four tests only, a local HTTP handler delays each sync request and
response by 77 ms plus the body size at 384 kbit/s. The log includes the time
to an API response and the client time from sync to All changes sent. A normal
send or retry has a ten-second limit. This model excludes radio handover, TLS,
packet loss and dynamic bandwidth.

The safety cases stop a check on a disconnected phone. They restore the
queued report after a restart, check the original event ID and note on the
server and verify that the disputed direction stays hidden. No lead request
should be created.

The report cases include an expired visit photo, an expired nameplate and
a duplicate serial at a second site. They check that the server links the
reviewed unit while its dependent repair stays in Drafts.
These tests use serialized in-memory storage and loopback. Run the separate
recovery and timing checks on signed devices for reboot and 3G results.

Install the selected host toolchains,
[Go 1.26.12](../../go.mod), PostgreSQL 18 server binaries and
[pgvector 0.8.7 or 0.8.1](../../design/setup.md#3-local-tools). Set
`PG_BINDIR` if `pg_config --bindir` selects another version. Run as a
non-root user. Each case starts a disposable Unix-socket database, a local
Go API, scripted model and in-memory object store. The harness exercises
native clients without a browser, phone or provider credentials. On the JVM,
only the report PATCH uses the JDK HTTP client because the host version of
`HttpURLConnection` rejects that method. The Android emulators exercise
the production transport for successful and conflicting edits.

**UI and upgrade** — Free port 8787 first. Each script starts its own
fixture. Run them separately on disposable devices.

- `apps/native/checks/ios.sh` selects an iPhone simulator. Start with an
  empty Keychain and app container. Keep simulator signing enabled. The
  script runs the field tour, seeds an earlier database and checks the move
  on the same simulator. Move previous `apps/native/ios/build/*.xcresult`
  bundles aside before rerunning. The field tour has a 30-minute XCTest
  allowance on Apple silicon and 40 minutes on Intel. Individual actions
  have the same deadlines on both hosts. The upgrade test runs separately.
- `apps/native/checks/android.sh` needs the debug APK from `assembleDebug`.
  CI builds a single debug APK and installs that same artifact on Pixel 4
  emulators running API 26, 35 and 36 with animations disabled.
  On those three-button emulators the JDK 17 check in
  [AndroidBars.java](checks/AndroidBars.java) reads the original PNGs
  for a work order, photos, menus, warnings and the date picker. Each
  navigation icon must retain a solid area with at least 3:1 contrast
  against its bar. On API 35 and later the day tour also checks that
  dialogs leave both system bar backgrounds light. This catches the
  dimmed bar even if Android has already switched to light icons.
  The script clears the preview app, changes display and font settings and
  saves screenshots in `apps/native/android-shots/`. On the disposable
  API 35 emulator the tour also checks all three navigation buttons on the
  sign-in screen with system night mode on and restores the original setting.
  In CI it starts with an empty media library, adds two sample photos and
  uses the system picker
  to test three attachments, zoom and removal at 320 × 568 dp. API 36+
  runs the earlier database check.

Both phone walkthroughs request a code, enter two digits and use Change
email to correct the address. The second code field must start empty
and display the corrected address above it. After a rejected code, enter
the next six digits without tapping again.

After sign-in, both walkthroughs restart with a saved workday. The fixture
holds the personal list response while the technician opens a saved work
order. It holds the detail request too, checks that only the saved
summary appears without a diagnosis action, then releases both requests.
The current job must replace that summary before the technician continues.
For those two reads the test server sends only JSON whitespace while it
waits for the walkthrough. The first record byte is withheld until release.
This keeps the connection active on a slow simulator without changing the
production timeouts. An unreleased read ends as an incomplete response.

The device fixture drops the first reply after storing a visit note.
After the offline restart it keeps background retries disconnected.
On the Sync screen, the test waits for an automatic account check to
fail and verifies the pending note is still visible. It then lets the
account refresh from Sync now reconnect. Both walkthroughs require
All changes sent and the server verifies one note, the original request
and a replayed receipt. Only the test server controls the connection.

After an offline restart, check that the job and visit status strips each
provide one Sync button at least 48 points or dp tall. Both tours tap the
center of the visit strip, read the waiting count and return to the same
question. On these two screens XCTest also audits hit regions, accessible
descriptions and text clipping. The iPhone tests also measure the touch
targets for History, both address actions and the photo controls. They
tap near the lower edge of Find a job and Back to check the full touch
area around the symbols. They also tap near the lower edge of Copy
address and Done in the photo viewer, then check for the copy confirmation
and the return to the unit. For the two
full-screen photos and the subsequent work order, iPhone tests also sample
both halves of the status bar. They check for light icons on the navy
viewer and dark icons on the white workspace.

The iPhone tour opens an issue photo from Diagnosis at normal text size.
At the largest accessibility size it uses the Visit log toolbar button
to reach the same photos. Capture 125 shows the visit toolbar. Check that
Visit log, Note and More actions have space between the symbols and keep
their 48 pt touch targets. In capture 124, check that Reset and Done each
fit on a line and the photo number stays with its total. Zoom in five
times to reach the limit. Zoom out once and reset to fit the whole photo.
Only controls that can change the zoom should be enabled.

Capture 126 shows Take photo and Choose photo on the visit at the largest
iPhone text size and on the 320 dp Android issue form at 200%. Both
buttons should fill their own row, camera first, with whole words. Compare
with the same actions at standard size in capture 21.

In capture 129 the Android 15 tour switches to a different private
photo while disconnected. At 200% text on a 568 × 320 dp screen, check
the text inside Try again as well as its touch target. After reconnecting,
one tap must open the selected photo. Check both arrows and Done.

During the offline restart both walkthroughs open the saved Specifications
and Fault codes rows, follow Next page between the two warnings, and
check that Back restores the selected row without scrolling. Captures 90
and 91 show the result after Back. The iPhone checks the whole row fits
in the list. Android checks the heading and saved status even when the
description runs past the bottom of a compact screen. At 320 × 568 dp
with 200% system text, the API 35 emulator checks that each heading fits
on one line above its page number. With an active visit and the offline
banner visible, the list must have at least 228 dp of room to scroll.
The Android preview logs the restored row position, list dimensions
and scroll distances in pixels under DuctDeltaList. On failure the
walkthrough prints those measurements for comparison with the capture.

The Android 15 emulator also turns the offline Day screen sideways at
568 × 320 dp and 200% type. Capture 93 shows the four navigation actions
beside the work list. The check requires Day to be selected, the other
three navigation actions to be available and at least 80 dp for scrolling.
It also checks the full Your day heading, 48 dp touch targets including
the job picker and profile, and a separate Continue visit action below
the list. With three buttons on the side, the tour also checks a window
24 dp shorter to match the space left by the gesture bar. It restores
the rotation setting before continuing in portrait.

On the same emulator, after editing the reported symptom, the tour opens
Leave this issue at 320 × 480 dp with 200% text. Capture 94 shows the
question. After scrolling, capture 95 shows Save for later, Keep editing
and Discard changes in separate rows. The check requires all three actions
to be at least 48 dp tall and wide. It taps Keep editing and verifies the
edited symptom before testing replacement with the original work order text.

On Android the tour force-stops the signed-in app once online and once
with the fixture offline. It checks for an enabled job and records
`online-startup.txt` and `offline-startup.txt`. Android reports the
first frame via `am start -W`. The debug app reports elapsed uptime from
process start to the first ready draw, after the access and loading gates.
These measurements have different starting points. Treat each as one
emulator sample. Repeat on the reference phone with a signed build.

On each phone, edit the prefilled symptom. The walkthrough cancels a
replacement, checks the edited words, then confirms restoring the original.
It declines the system microphone prompt, checks that the reported
problem remains in the text field and continues with a typed symptom.
For the new visit, the test server holds back the first check until the
phone subscribes to the event stream using the saved cursor. Capture 92
shows the live “Searching the manual…” stage. The notification carries an
outdated title. The phone must fetch the stored visit and display its actual
question in capture 22 without waiting for the server to close the stream.

Android can report an open keyboard before the form has resized. The
walkthrough checks the focused field and waits for two matching positions
of the enabled button above the keyboard before taking a screenshot.
Compare Create job in 48, Start diagnosis in 49 and Save edits in 45 and
97. In 46 the keyboard is down. The test taps Start diagnosis and the
second Save edits once at the measured positions with the keyboard open.
It checks for a new visit and an edit confirmation respectively.

Both tours enter 5444 °F, check the correction on the meter, delete
two digits and save 54 °F after reopening the keypad. The service
checks the submitted value.

Both tours start a note from the toolbar, close it and continue typing
from More actions without moving the cursor. On Android 15 at 200% text,
check that the input, Close and Save note all fit above the keyboard
at 320 × 568 dp and 568 × 320 dp. Check landscape with three buttons
and with gestures. When only one row fits, Close moves to the right of
Save note or Retry draft. Each target needs at least 48 dp. Close must
hide the keyboard. After reopening the note, one Back must hide the
keyboard and keep the editor open with the full observation in order.

After Save note and a lost reply, the phone restarts offline. Check the
saved times on the job and visit. Sync must show one queued note and no
draft. The note must stay out of drafts after a successful retry.
While a scheduled account check is still in
flight, one tap on Fault codes must open the saved page. A separate failed
check precedes the explicit retry. Verify a single note on the server.

The signed-in device check distinguishes two similar sessions and retries
a rate-limited sign-out. The tour also
compares same-name sites by street address, searches earlier work, reviews
a newer report after an edit conflict and ends a diagnosis. It checks the
first invalid repair field and the Android 15 compact keyboard layout.
Both iPhones and Android 15 and 16 also correct a 41-character fault code,
add it with Return and remove the full-width entry. On iPhone the test
checks the invalid field, its message, the full report action and the
keyboard dismissal button together, including after Return. It does not
scroll the page or tap the field again to bring those controls back.
In captures 71 and 74, look for space between the red correction and
the fixed action. On a small iPhone, also drag away from an error with
the keyboard open. The form should follow the drag. Try submitting again
to return to the first remaining correction.

Both tours open the visit log from a completed report and check that its
part count, reason for skipping a step, note and rejection explanation
survive the round trip. Capture 98 shows the original note. On the new
diagnosis, capture 99 shows the reasons for reporting a concern after the
technician switches away from Skip this check. Browsing these options
must leave the earlier repair draft and visit intact. Both tours then
select Unsafe suggestion, read the warning and leave it unsent. In
capture 67, check that ending the diagnosis warns about both the unsent
safety concern and the repair draft. Go back keeps the technician’s work.

At Civic Center, the tours disconnect before tapping Stop and skip unsafe
check. Capture 100 shows Day after an offline restart. Capture 101 shows
the warning while delivery is unconfirmed. After reconnecting, capture 102
must show the same stop and a recorded report. The test server checks
that it received just one report for the question about the fan and that
the disputed instruction is gone. You can also submit either type of
safety concern to the sample service before or after the 54 °F reading.
Restart the sample service with fresh app data to reset the example.

Only an explicit question reaches a lead. In the local sample open Ask a
lead, choose Jo Field, type **Review panel access** and send. Jo is a
scripted recipient who acknowledges after 15 seconds and replies after
30 seconds. The phone checks every 20 seconds, so both changes can
arrive together. No external message is sent. The device tours control
those two transitions to check behavior with a slow connection.

In 103, a scheduled check is waiting for the assignment. Open Cancel
request and choose Go back while it waits. In 104, verify that Jo has
acknowledged the question. In 105, look for the reply without refreshing
manually. Restart offline for 106. Check that the saved question and
reply are still readable without offering a directory or a send button.
The sample company uses Chicago time. Check that 07:20 CDT, 07:21 CDT
and 07:22 CDT identify the question, acknowledgement and reply. A reply
on another company day includes its own date.

The seeded upgrade in both iPhone simulators and on Android 16 imports
a visit photo with an expired upload, a new job draft, a refused creation
and a duplicate equipment group from the earlier SQLite schema. The tests
open the original photo, zoom it, retry and check the renewed upload.
They then cancel one comparison, confirm the existing unit at the reviewed
address and reopen the first repair as a draft. The server rejects an
unexpected close or an attempt to replay the refused unit. Only the reviewed
account's original records and photo may disappear from the old store.
The server then retires the running version. Both clients must show the
verified change and draft counts after an offline restart, keep job details
private, and reopen the original queue after a successful access check.

### Review both platforms

Download and extract the **phone-review** artifact from a successful
Native mobile run. Open `review-ios-screens-36.html` in the extracted
folder. Keep the PNG directories beside it. The other indexes pair the
compact iPhone and Android 8, 15 and 16. Click an image to check it at
native size. Each index works offline.

Compare the active visit, safety stop, meter correction, report handoff,
and enlarged text. Verify that both phones show the same next action,
units, warnings and delivery state. The job, manual and enlarged-text
captures have different numbers on each platform. The index pairs them
by meaning and labels any missing counterpart. It cannot judge visual quality.

To rebuild the index from the individual artifacts, extract them into
one folder with a subdirectory per artifact and run from the repository root.

```sh
python3 apps/native/checks/review.py /path/to/captures
python3 apps/native/checks/review.py /path/to/captures --compact --api 26
```

### Validate an unsigned build

Run `just native-android-release-check` and, on macOS, `just native-ios-release-check`.
Both scripts build against the reserved test origin `https://field.example.test`
with build number 8712. They inspect the packaged identifiers, version, URL
scheme, fonts and byte-for-byte contents of the reading unit catalog and
the offline Data & privacy explanation. Review the shared explanation
against the current [privacy notice](../site/src/pages/privacy.astro)
and active service providers before submitting.
The Android script tests the update action in the default private build,
then runs release lint and the release unit suite with the Play listing
enabled. It checks that both the APK and App Bundle contain a launcher icon
for Android 8 and the monochrome layer used by themed launchers. It rejects
a missing origin or an invalid build number. It uses the SDK’s
zipalign (Build Tools 35 or later) to check 16 KiB page alignment of
uncompressed native libraries in the APK. Also verify the final Play split
on a 16 KiB device before distribution. The iPhone script
checks the device family, orientation, appearance, camera and microphone
explanations, privacy manifest and transport exceptions in the compiled app. These builds are
for verification only. The checks use no store credentials and upload nothing.

## Prepare a release

| Build | Bundle or application ID | URL scheme |
| --- | --- | --- |
| Debug | `com.ductdelta.mobile.nativepreview` | `ductdelta-preview` |
| Release | `com.ductdelta.mobile` | `ductdelta` |

Deploy the matching API first. Set `API_ORIGIN` in your shell to its HTTPS
origin. Both release builds reject missing or loopback origins. Omit
credentials, paths, query and fragment. The clients append `/v1`.
Keep the same origin across upgrades
because credentials and pending work are scoped to it. Set `APPLE_TEAM_ID`
to the existing signing team and configure the matching provisioning profile.
Export `DUCTDELTA_BUILD_NUMBER` before building. Use a positive decimal integer
without leading zeros, higher than the latest number in each store, including
numbers assigned by the earlier Expo build service. Keep the number within
Android’s 2100000000 limit.

Leave store links disabled until a listing is available. For a public
release, pass the numeric Apple ID from App Store Connect as the
`DUCTDELTA_APP_STORE_ID` Xcode build setting and enable the production
Google Play listing with `-PductDeltaPlayStore=true` in Gradle.
Private builds direct technicians to their company administrator.
Preview builds never offer store links.

```sh
(cd apps/native/ios && xcodegen generate && \
  xcodebuild -project DuctDelta.xcodeproj -scheme DuctDelta -configuration Release \
  -destination 'generic/platform=iOS' -archivePath build/DuctDelta.xcarchive \
  DEVELOPMENT_TEAM="$APPLE_TEAM_ID" DUCTDELTA_ORIGIN="$API_ORIGIN" \
  DUCTDELTA_BUILD_NUMBER="${DUCTDELTA_BUILD_NUMBER:?Set a new build number}" archive)
(cd apps/native/android && DUCTDELTA_BUILD_NUMBER="${DUCTDELTA_BUILD_NUMBER:?Set a new build number}" \
  ./gradlew -PductDeltaOrigin="$API_ORIGIN" bundleRelease)
```

Validate and export the archive in Xcode Organizer. Gradle produces an
unsigned bundle. Sign with the existing Android upload key and preserve
the app signing identity. Keep keys outside the checkout. Both projects
specify marketing version 2.0.0 and default to local build 2 when no
override is supplied.

The simulator checks seed synthetic SQLite records. Verify a signed in-place
upgrade from the earlier app on physical phones using the
[phone walkthrough](../../ops/mobile-acceptance.md#phone-walkthrough).
Include camera and microphone interruptions, VoiceOver and TalkBack,
offline restart, reboot, reconnect and account isolation. Record the build,
API revision, device, OS and results before release.
