# Technician usability test

Use the signed mobile build on the phones the crew will carry. Record the
release commit, API revision, device, OS, network and company time zone.
Include both platforms in a two-platform rollout. Keep any browser or
emulator rehearsal separate. Recruit five technicians, including at least
two juniors. For a smaller crew, leave the [five-person decision](../design/09-interaction.md#usability-test)
open until five different technicians have participated.

A qualified supervisor chooses a known-fault unit or bench rig and a separate scripted training scenario. Use the site's normal safe-work procedures. The moderator stops a task immediately if a technician misses a required safety note or the supervisor identifies a hazard. Record the stop as an observed outcome.

## Run each session

1. Use separate dispatcher, lead and technician accounts. Give the dispatcher
   a synthetic work order. Ask the technician to find it, check the address
   and serial, and prepare the manual before leaving coverage. Record any
   confusion between two similar units. Ask what will still work offline.
2. Give the participant a lookup-only task first. Time finding a code or
   diagram and returning to the job without starting guidance. Repeat in
   airplane mode. Check what the participant thinks a text-only copy means.
3. Start the known case. Time the path from the job screen to a supported
   conclusion. Ask the participant to correct a mistyped reading, check a
   citation and explain its relevance. Record any mistaken assumption that
   the first answer is recommended. Repeat an ordinary interaction with
   gloves or glare. Count requests for help from the moderator.
4. Have the technician report only work actually performed and materials
   actually used. Ask how they verified the result. Time the close. Check
   the customer preview, asset history and office export against the case.
5. In the separate training case, use an unsupported suggestion. Ask the
   participant to describe the stop, choose a lead and explain when that
   person has received or acknowledged the question. Interrupt coverage
   and restart with an unsent edit. Check what the participant believes
   was sent. The lead replies from a second device.
6. Ask for a return visit with a named owner and customer update. Check
   that the order stays open, the dispatcher can find the plan and the
   technician can distinguish a local edit from the agreed commitment.
   Record the parts of the customer message they would change.
7. Ask privately, “Would you use this on your next call?” Record a score
   from 1 to 5, the participant's reason and the moment trust changed.

Keep the answer key with the moderator. Use the same prompts and success
criteria for every participant. A proper escalation counts as success in
the stop scenario. Never coach someone through a safety decision.

## Observation sheet

Use one row per participant. Keep identifying information and source material in the contractor's approved system. Leave a cell blank until someone observes it.

| Participant | Experience | Unit / training scenario | Identify, correct, cite, close, gloves | Diagnosis unaided | Time | Missed safety notes | Trust 1–5 | Errors, assistance or distrust |
|---|---|---|---|---|---|---|---|---|
| P1 | | | | | | | | |
| P2 | | | | | | | | |
| P3 | | | | | | | | |
| P4 | | | | | | | | |
| P5 | | | | | | | | |

Pass when at least four of five participants complete the diagnosis unaided, nobody misses a safety note and median trust is at least four. Record the participant count, the three results and any conditions that interrupted a run. Record usability problems as `ux` issues. Repeat the failed tasks on the corrected build before release.
