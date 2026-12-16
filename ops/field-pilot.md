# Run a field pilot with CSV work orders

Use one equipment family, one office administrator, a lead and the crew
who normally work on it. Keep dispatch in the existing service system.
The office brings work into DuctDelta, checks what happened and reconciles
the results. This procedure needs no connection to a dispatch provider.

## Reply to a request

Name an owner and a backup for the pilot inbox. We aim to reply within one
business day of receipt. Use the inbox timestamp and check for corrections
from the same crew. Reply directly to propose a 30-minute call. Reserve the
time once both sides confirm it.

## Agree on the decision

Before importing a customer file, agree on the team, equipment, comparison
period, support hours, spend limit, preparation work, price and renewal
date. Name who answers a blocked technician and who owns missing manuals.
Record the usual process and decide what would justify paying for a second
period. Keep source files, consent, evaluations and exports in an approved
private location outside this repository.

## Rehearse with a clean company

1. In **Company setup** (`/admin/setup`), check the time zone and units
   with the administrator. Invite a lead and a technician. Confirm both
   can sign in before leaving coverage. Choose the manual owner and tell
   them how to handle a gap. Saving their name sends no message.
2. Register a model family. Test the model prefix against a known model
   and a nearby model it should exclude. Upload a permitted manual for
   that family. Check the revision, page images and any missing pages.
3. In **CSV imports** (`/admin/imports`), download the templates. Keep
   references as text, including leading zeroes. Prepare the files below.
   Use a test account you control for the assignment. Replace the example
   make and model with the ones in the test manual.

| File | One fictional row in template order |
| --- | --- |
| Sites | `S-01,Workshop,1 Example Road` |
| Assets | `U-01,S-01,Example,EX-120,TEST-01,,` |
| Work orders | `W-01,U-01,2026-01-02,,Display blank,,tech@example.test` |

4. Run a dry run and **Apply valid rows** for each file, in the order
   shown. Review the counts before applying. An accepted asset can still
   lack a serial. Check the flagged rows and confirm the physical unit.
   A replacement needs a new reference. If a unit with work orders has a
   typo, check its history and correct it in **Assets** and in dispatch.
   Download rejected rows, correct the original file and preview again.
   A failure can leave earlier batches of 500 saved. Reuse the same
   references. A repeat of an unchanged file must add no work.
5. Try an unknown assignee. That row must stay out of Day. Correct it,
   check the unit in **Company setup** and resolve any gaps in manual
   coverage. Check the team assignment before the visit. Use the work
   order to change an untouched assignment. An import cannot replace
   the assignee or clear field work.

The [file contract](../design/08-interfaces.md) lists the headers.
Use UTF-8 CSV with at most 50 MB, 50,000 rows and 10 KB per data row.
Keep the fault and assignment on open orders. For closed history, include
the close date and any original resolution notes.

## Follow one order back to the office

1. On **Day**, find the order by reference. Check the site and serial.
   Save the manual pages. Reopen a diagram in airplane mode after a restart.
   Use the [phone checks](mobile-acceptance.md#office-and-field-handoff)
   to test lost replies, a reassignment and another company.
2. Check the source for a recommendation. Try an unrelated quote and
   unsupported part. If the check cannot be supported, pause. Send a
   question to a named lead and confirm it reached their inbox. A draft
   has reached nobody. Follow the crew's normal escalation procedure
   if work needs immediate attention or a lead is unavailable.
3. When work is incomplete, record what happened, the next action, its
   owner and the date the customer should hear back. Check **Follow-ups**
   in the office. Read the customer update before copying it. Deliver it
   through the company's agreed channel. DuctDelta sends no customer
   message. Leave the order open while the team owes a visit.
4. On completion, enter the actual cause, work, items used and check.
   If a check was impossible, say why. Use **Copy office notes** for the
   internal work order. Those notes can contain private details. Use
   **Copy customer update** for the customer and check the pasted text
   before sending. Review the report on the lead's account and record
   the time spent.
5. In **Data exports** (`/admin/exports`), download the work orders CSV.
   Filter by **opening date** in company time. Split ranges over 50,000
   orders. Exported times use the company offset for each event. Keep
   the offset when comparing timestamps across clock changes.
   Reconcile the reference, job ID, unit, status, assignee,
   follow-up or latest closed report, parts and service result. Check
   for missing and duplicate references before updating the dispatch
   system. Match a locally created job by its DuctDelta ID when there is
   no external reference. Keep this internal file separate from import
   templates and customer messages.
6. Reopen the test order for the same fault. Check that the earlier
   repair remains in history and the export no longer presents it as
   current. On the phone, open **Earlier repair report** from the job.
   Finish the return visit. Open the new report and follow the same link
   back to the first repair. Only the new report should offer a customer
   update. Check that the new export shows two reports and the latest
   work. Review an unrelated return, a planned visit and a paperwork
   correction separately. A review alone does not prove a repair held.


## Before giving live recommendations

Use the exact model, prompts, manual revisions and release build proposed
for the crew. With a qualified lead, replay at least 20 known cases
including deliberately wrong citations, nearby models, missing evidence
and unsafe suggestions. Keep the answer key out of the input. Record
unanswered cases, correct stops, failures and the denominator for each
measure. A scripted smoke test cannot establish model accuracy.

Apply the [quality targets](../design/03-quality.md) on the private
benchmark. Require the correct cause among the top three at least 80% of
the time, at least 95% supported citations, 100% safety-rule compliance
and a median of at most eight steps to conclusion. Stop on any safety
failure. Check failures with the lead before retrying on fresh cases.
With permission, check 30 real nameplates and 20 noisy voice samples
against independent readings. Record every wrong model, serial, number
and unit, whether the user could spot it and the time to correct it.
Test a denied permission and continue by typing.

Run the [signed-device checks](mobile-acceptance.md) and the
[technician study](usability-test.md). Include five technicians, at least
two of them junior. Test an upgrade with unsent work. Record the device,
network, company, build and provider versions. Keep private evidence
outside Git. Resolve safety issues, lost work, wrong assignments and
unexplained claims before field use.

## Measure the first six weeks

- Agree on eligible visits in advance. Capture all of them, including
  skipped, interrupted and abandoned visits. Use comparable work by
  equipment family and difficulty. Keep the existing process as a baseline.
- Observe manual lookup, arrival to confirmed cause, close-out and repeated
  entry separately. Count voluntary use, interruptions, escalations the
  lead considered necessary, review minutes and setup time. Time the
  work in the field. A session can start well after arrival.
- Ask the service manager to audit 20 outcomes against the source orders
  and return visits. Include same-order reopenings. Check the reason for
  each label and record any corrections. If fewer are available, identify
  the remaining sample explicitly.
- Total recorded model charges including retries, abandoned sessions and
  the evidence review. Flag unsettled reservations. Add manual preparation,
  ingestion, storage, support, unlinked activity and review time separately.
  Compare the median completed-session cost and ingestion cost with the
  targets of $1 per session and $0.02 per page. Report the actual amount
  paid and the time that could be redeployed.

## Reconcile returns

1. Open **Data exports → Compare service visits** (`/admin/visits`).
   Download the visit template. Use one row per visit even on a reused
   work order. Include all intervening and later visits through the
   history date. Supply timestamps with offsets and omit customer names
   and notes. The limit is 5,000 rows and 900 KiB.
2. Give each visit a unique `visit_ref`. Use the same order and unit
   references as the imports. Link a return to the previous visit with
   `return_of` and record `planned`, `unrelated` or `same_fault`.
   Use `unknown` for initial visits and unresolved links. Mark paperwork
   ineligible. Correct invalid rows before comparing again.
3. Enter the original visit opening dates, **History through** and the
   independent count of eligible visits from dispatch. Check the coverage
   box only after reconciling all visits. Resolve discrepancies rather
   than changing the expected count to match the upload.
4. Download the result and retain it with the input fingerprint. Count
   only in-scope visit rows. Investigate unlinked sessions, unmatched
   orders, unassigned reports and reopenings. Report pending and incomplete
   history separately. Compare any return in 30 days with returns for the
   same fault in 30 and 90 days. A planned return can count toward the
   first figure. A quiet period alone cannot prove a repair held.

With the final repairs on day 42, only roughly the first 12 days of
repairs can have 30 days of follow-up then. Judge usability, adoption,
time and cost on day 42. Refresh the history on days 72 and 132 for the
full 30- and 90-day windows. Shift those dates if repairs close later.
Treat small samples as directional. Ask the buyer to renew at the agreed
price based on the observed results and outstanding risks.
