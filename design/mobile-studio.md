# Studio mobile screen index

Use the [interactive prototype](https://www.figma.com/proto/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?page-id=14%3A4300&node-id=16-4436&starting-point-node-id=16%3A4436&scaling=scale-down) beside the [mobile route tree](17-mobile.md). Select a chapter to open its first frame in Figma.

The 251 states below include intermediate keypad values, network conditions,
corrections and different outcomes of the same visit. Components render those
states from the current user, job, readings, permissions and queued changes.
The nine prototype review menus are navigation aids for the design file.

This is a source map. Browser coverage is defined in [the field-day test](../scripts/mobile-e2e.py).
Camera, speech, the system photo picker, device permissions and physical
safe areas also need checks on iOS and Android.

| Chapter | App screen or component | Figma state keys |
|---|---|---|
| [1. On site](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=16-4436) | ActiveVisit, ReadingInstrument, StepCardView, ConclusionCard, CloseOut | `day`, `read`, `observe`, `review`, `fix` |
| [2. The workday](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=17-4672) | Day, job details, StepHistory, equipment and History | `queue`, `visit`, `activity`, `asset`, `history` |
| [3. Start and identify](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=17-5122) | New job, FramedCamera, identification and equipment review | `new`, `job`, `scan`, `plate`, `unit` |
| [4. Lookup and return](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=17-5579) | Library, model filters, manual page and zoom | `library`, `search`, `manual`, `alertPage`, `partPage` |
| [5. Profile and access](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=18-5188) | Profile, Sync, Devices and Sign out | `profile`, `sync`, `devices`, `remove`, `logout` |
| [6. Get back to work](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=18-5550) | Sign-in, verification, Day and App details | `signin`, `code`, `invalid`, `empty`, `about` |
| [7. Repair and handoff](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=18-5887) | FixRecordForm, CloseOut, RepairEvidence and ServiceSummary | `parts`, `gas`, `notes`, `done`, `copied` |
| [8. No connection](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=18-6187) | Day, SessionFlow, outbox, Sync and saved Library | `offHome`, `offRead`, `queued`, `retry`, `cached` |
| [9. Capture in context](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=19-5818) | FramedCamera, TalkButton, AnswerSheets and skip reasons | `camera`, `photo`, `record`, `note`, `skip` |
| [10. Corrections](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=19-6159) | SessionFlow correction, StepHistory, ConclusionCard and CloseOut | `change`, `revised`, `observe160`, `review160`, `fix160` |
| [11. Other readings](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=19-6686) | ReadingInstrument, StepCardView, ConclusionCard and CloseOut | `high`, `observe170`, `review170`, `fix170`, `done170` |
| [12. Saved values](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=19-7252) | ReadingInstrument, CloseOut, StepHistory and note entry | `low`, `done160`, `highChange`, `revisedHigh`, `added` |
| [13. Unsent changes](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=19-7792) | Sync, Needs attention and rejected change details | `queueState`, `conflict`, `lead`, `noteCopied`, `discard` |
| [14. Site and history](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=20-6710) | Equipment, fix record, identification and AssetPicker | `prior`, `prior2`, `existing`, `typed`, `unmatched` |
| [15. Starting the check](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=20-6973) | Start diagnosis, ProgressFeed and manual job close | `symptom`, `loading`, `bakery`, `manualClose`, `bakeryDone` |
| [16. Exceptions](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=20-7258) | StepCardView, session recovery, manual page and other checks | `unverified`, `outage`, `paused`, `modePage`, `alternate` |
| [17. Repair decisions](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=20-7520) | ConclusionCard, different finding, RepairDetails and Day | `otherCheck`, `disagree`, `own`, `edit`, `closed` |
| [18. Search and details](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=20-7872) | Library filters, empty search, manual detail and zoom | `filter`, `nothing`, `zoom`, `zoomAlert`, `zoomPart` |
| [19. Access and recovery](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=21-7381) | FramedCamera, TalkButton, validation and Update | `permission`, `noPhoto`, `noMic`, `validation`, `update` |
| [20. Workday changes](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=21-7608) | Day, job details and cancellation confirmation | `civic`, `cancel`, `cancelCivic`, `cancelled`, `cancelledCivic` |
| [21. Session details](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=21-7943) | Sync, Devices, Needs attention, parts and manual page | `synced`, `removed`, `discarded`, `partAdd`, `zoomMode` |
| [22. Change equipment](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=21-8206) | Identification, AssetPicker, equipment and expected range | `scanAtlas`, `assetConfirm`, `civicCheck`, `choose`, `range` |
| [23. Other offline readings](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=21-8548) | ReadingInstrument, outbox and Sync | `offLow`, `offHigh`, `queued160`, `queued170`, `causes` |
| [24. Reading revisions](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=22-8153) | StepHistory, corrected readings and hypotheses | `editValue`, `from160`, `revision160to165`, `from170`, `revision170to165` |
| [25. Sites and units](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=29-8540) | SitePicker, AssetPicker and duplicate equipment review | `sites`, `siteSearch`, `siteNew`, `siteReady`, `dupe` |
| [26. Manual reading](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=29-8875) | ReadingSheet keypad, unit selector and value preview | `pad`, `pad1`, `pad16`, `pad165`, `units` |
| [27. Reading safeguards](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=29-9326) | ReadingSheet unit conversion, confirmation and validation | `inch`, `wrongUnit`, `unusual`, `verifyValue`, `impossible` |
| [28. Session controls](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=29-9683) | SessionFlow menu, feedback and abandon | `menu`, `feedback`, `feedbackOnly`, `abandon`, `ended` |
| [29. Answer and revise](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=30-9149) | AnswerSheets, correction, conclusion rejection and job details | `typedAnswer`, `textChange`, `answerSaved`, `reject`, `endedJob` |
| [30. Trust and progress](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=30-9466) | StepCardView, hypotheses, ProgressFeed and retry | `safetyCheck`, `likelihood`, `uncertain`, `waitingLong`, `interrupted` |
| [31. Session recovery](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=30-9777) | SessionFlow error states, outbox and skip reasons | `rejectedAnswer`, `limit`, `stopped`, `lostSession`, `skipReason` |
| [32. Library access](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=30-10027) | Library model search, empty results and role-specific access | `models`, `modelHits`, `modelEmpty`, `noBooks`, `leadBooks` |
| [33. Manual reading and saved pages](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=30-10318) | Manual page, saved search, warnings and offline text | `warningPage`, `warningText`, `savedSearch`, `textOnly`, `offlineModel` |
| [34. Access to the app](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=31-9852) | Launch, sign-in, expired credentials and configuration | `splash`, `expired`, `badEmail`, `limited`, `unconfigured` |
| [35. Account protection](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=31-10079) | Sign out, Profile, Devices, access errors and Update | `pendingSignout`, `pendingProfile`, `deviceOffline`, `roleDenied`, `upgradeLink` |
| [36. Offline creation](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=31-10419) | New job, job details, identification, SitePicker and start | `newOffline`, `jobOffline`, `plateOffline`, `offlineSites`, `offlineStart` |
| [37. Camera and assignment](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=31-10731) | FramedCamera, system photo picker and identification | `cameraIntro`, `torch`, `photos`, `analysing`, `unreadable` |
| [38. Workday loading and cache](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=31-11006) | Day loading, offline cache, retry and symptom capture | `fresh`, `savedJobs`, `jobsError`, `firstUnit`, `symptomPhoto` |
| [39. Close-out preparation](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=32-10624) | Close session, draft fallback, manual repair and reviewed record | `findingFull`, `drafting`, `fallback`, `writeFix`, `reviewed` |
| [40. Offline handoff](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=32-10959) | CloseOut, ServiceSummary, Sync and retry | `offClose`, `queuedClose`, `offCopied`, `sending`, `retryLater` |
| [41. Rejected changes](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=32-11255) | Needs attention, dependency and access errors | `retryChange`, `dependency`, `syncDenied`, `gone`, `clearAttention` |
| [42. Unavailable records](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=32-11522) | Job, equipment, manual page, fix record and search errors | `jobMissing`, `unitMissing`, `pageMissing`, `reportMissing`, `searchError` |
| [43. Local records and loading](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=32-11743) | Equipment, fix record, Devices and rejected submission | `cachedAsset`, `cachedFix`, `loadingRecord`, `deviceError`, `rejectedClose` |
| [44. History and evidence](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=33-11299) | History, saved report, step log, ServiceSummary and new job | `historyRich`, `recordRich`, `transcript`, `copyPrior`, `blankJob` |
| [45. Entry and uploads](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=33-11645) | Identification, AssetPicker, StepCardView and repair validation | `uploadPlate`, `searchUnit`, `unitNoHits`, `beginReading`, `emptyRepair` |
| [46. Back to work](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=45-14238) | Library, Profile, History and the report shortcut | `postLib`, `postMe`, `recent`, `recent160`, `recent170` |
| [47. Corrected reports](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=44-13945) | ServiceSummary and Day after close | `copied160`, `closed160`, `copied170`, `closed170` |
| [48. After a correction](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=45-14658) | Library, Profile, Sync and the report shortcut | `postLib160`, `postMe160`, `postLib170`, `postMe170`, `postSync` |
| [49. Low and normal readings](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=47-14619) | ReadingSheet numeric entry | `key3`, `key35`, `key7`, `key75` |
| [50. At or above the limit](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=47-15011) | ReadingSheet numeric entry and range checks | `key12`, `key120`, `key160`, `key17`, `key170` |
| [51. Check the result](https://www.figma.com/design/JlfaTdlhYKdUka7G4tLjZe/DuctDelta?node-id=47-15503) | ReadingInstrument gauge and numeric comparison | `measure35`, `measure75`, `measure120` |
