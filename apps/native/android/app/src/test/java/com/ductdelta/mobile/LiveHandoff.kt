package com.ductdelta.mobile

import java.net.URL
import java.time.LocalDate
import org.junit.Assert.*

internal suspend fun handoff(tech: Workspace, asset: String) {
    val origin = tech.origin
    val lead = Workspace(origin, API(origin, true), MemoryStore())
    val email = "dispatch@example.test"
    lead.authenticate(email)
    lead.authenticate(email, URL("$origin/__e2e/code?email=dispatch%40example.test").readText())
    val recipient = lead.profile.obj("user").id
    val job = uuid7()
    val symptom = "Outdoor fan will not start. No cooling."
    tech.enqueue(
        listOf(
            change(job, "/jobs", obj("id" to job, "asset_id" to asset, "reported_fault" to symptom))
        )
    )
    tech.sync()
    assertTrue(tech.queue.isEmpty())
    val path = "/jobs/$job/follow-up"
    val state = tech.get(path, false)
    val version = state.obj("job").int("version")
    val owner = tech.profile.obj("user").id
    assertTrue(state.rows("owners").any { it.id == owner })
    val plan =
        obj(
            "owner_id" to owner,
            "result" to "awaiting_part",
            "summary" to "Part on order",
            "next_action" to "Check stock",
            "update_by" to LocalDate.now().plusDays(2).toString(),
        )
    val key = uuid7()
    val original = tech.get("/jobs/$job")
    val repair = Route(Page.REPAIR, job, asset, version)
    val planning = Route(Page.PLAN, job, asset, version)
    assertEquals(version, original.int("version"))
    tech.saveDraft(
        repair.draft,
        obj(
            "_evidence" to "\nclear\n\n",
            "action" to "Inspected fan",
            "part0" to "FAN",
            "symptom" to "No fan noise",
            "_fixCount" to "0",
        ),
    )
    val planDraft = planFields.associateWith { plan.str(it) } + mapOf("_key" to key)
    tech.saveDraft(planning.draft, Record(planDraft))
    tech.submitPlan(planning, plan, key)
    val saved = tech.get("/jobs/$job")
    assertEquals(job, saved.id)
    assertEquals(asset, saved.str("asset_id"))
    assertTrue(saved.int("version") > version)
    val replayed = tech.request(path, "POST", plan, key, version)
    assertEquals(saved.int("version"), replayed.int("version"))
    val latest = tech.followUp(job, saved)
    val moved = Route(Page.REPAIR, job, asset, saved.int("version"))
    assertFalse(tech.drafts.has(repair.draft))
    assertEquals("Inspected fan", tech.drafts.obj(moved.draft).str("action"))
    assertEquals("FAN", tech.drafts.obj(moved.draft).str("part0"))
    assertEquals(job, latest.obj("pending").str("job_id"))
    assertEquals(plan.str("summary"), latest.obj("pending").str("summary"))
    val visit = tech.beginDiagnosis(diagnosisRequest(job, asset, symptom, emptyList(), obj()))
    val current = tech.get(moved.path)
    val log = tech.get("/sessions/$visit")
    val earlier = requireNotNull(tech.earlierRepair(moved))
    assertTrue(earlier.canMove)
    assertTrue(earlier.text.contains("No fan noise"))
    val report = tech.adoptEarlierRepair(earlier)
    assertEquals(current.int("version"), report.version)
    val fields = tech.drafts.obj(report.draft)
    assertEquals("Inspected fan", fields.str("action"))
    assertEquals("FAN", fields.str("part0"))
    assertEquals("No fan noise", fields.str("symptom"))
    assertEquals(
        symptom,
        reportSymptom(current, log, fields.keys().asSequence().associateWith { fields.str(it) })
            .reference,
    )
    assertFalse(fields.has("accepted"))
    assertFalse(fields.has("result"))
    assertTrue(tech.queue.isEmpty())
    // The plan response has no diagnosis. A queued end on its visit must
    // still prevent a stale form from changing the office commitment.
    val activePlan = tech.followUp(job, current)
    val editing = requireNotNull(tech.planRoute(activePlan.obj("job"), job))
    val edited = plan.adding(obj("summary" to "Call the customer first"))
    val retry = uuid7()
    tech.saveDraft(editing.draft, edited.adding(obj("_key" to retry)))
    tech.enqueue(listOf(change(visit, "/sessions/$visit/abandon", obj("reason" to "wrong_asset"))))
    val failure = runCatching { tech.submitPlan(editing, edited, retry) }.exceptionOrNull()
    val unchanged = tech.get(path, false)
    assertEquals(plan.str("summary"), unchanged.obj("pending").str("summary"))
    assertEquals(editing.version, unchanged.obj("job").int("version"))
    assertEquals(retry, tech.drafts.obj(editing.draft).str("_key"))
    val retained = tech.drafts.obj(report.draft)
    assertEquals(fields.length(), retained.length())
    for (name in fields.keys()) assertEquals(fields.get(name), retained.get(name))
    assertTrue(failure is ServiceError)
    assertEquals(PlanStrings.checkJob, failure?.message)
    tech.discard(visit)
    tech.saveDraft(editing.draft, null)

    val help = "/sessions/$visit/help"
    val directory = tech.get(help, false)
    assertTrue(directory.flag("active"))
    assertTrue(directory.rows("recipients").any { it.id == recipient })
    val id = uuid7()
    val question =
        obj("id" to id, "recipient_id" to recipient, "question" to "Which check should I confirm?")
    val sent = tech.request(help, "POST", question)
    assertEquals("sent", sent.str("status"))
    assertTrue(sentQuestion(sent, id, visit, owner, recipient, question.str("question")))
    assertEquals(id, tech.request(help, "POST", question).id)
    val inbox = lead.get("/help", false)
    assertEquals(1, inbox.rows("items").count { it.id == id })
    val request = lead.get("/help/$id", false)
    assertEquals(visit, request.str("session_id"))
    assertEquals(job, lead.get("/sessions/$visit", false).str("job_id"))
    val respond = "/help/$id/respond"
    val ack = lead.request(respond, "POST", obj("action" to "acknowledge"))
    assertEquals("acknowledged", ack.str("status"))
    assertTrue(sameQuestion(ack, request))
    val message = "Confirm the equipment number first."
    val reply = lead.request(respond, "POST", obj("action" to "reply", "reply" to message))
    assertEquals("answered", reply.str("status"))
    assertTrue(sameQuestion(reply, request))
    assertTrue(sentReply(reply, id, recipient, message))
    val history = tech.get(help)
    assertEquals(message, history.rows("requests").first().str("reply"))
    assertTrue(tech.cached(help).rows("recipients").isEmpty())
    assertEquals(0, lead.cached("/help").length())
    val next = uuid7()
    val another = question.adding(obj("id" to next))
    val open = tech.request(help, "POST", another)
    val cancelled = tech.request("$help/$next/cancel", "POST", obj())
    assertEquals("cancelled", cancelled.str("status"))
    assertTrue(sameQuestion(cancelled, open))
    val retried = tech.request(help, "POST", another)
    assertEquals("cancelled", retried.str("status"))
    assertTrue(sentQuestion(retried, next, visit, owner, recipient, another.str("question")))

    // A lost reply must leave the reviewable evidence on this phone.
    val route = Route(Page.VISIT, visit, job)
    val peer = Workspace(origin, API(origin, true), MemoryStore())
    peer.authenticate("alex@example.test")
    peer.authenticate(
        "alex@example.test",
        URL("$origin/__e2e/code?email=alex%40example.test").readText(),
    )
    val other = mapOf("end" to "wrong_asset", "endNote" to "This label says roof unit.")
    val otherJob = peer.get(moved.path)
    val otherLog = peer.get(route.path)
    val otherTarget =
        requireNotNull(visitTools(route, otherJob, otherLog, owner, peer.queue, peer.epoch))
    peer.saveDraft(route.draft, Record(other))
    peer.queueEnd(visitEnding(otherTarget, other, peer.drafts))

    val contact = mapOf("end" to "escalated", "endNote" to "Lead confirmed the equipment number.")
    val target = requireNotNull(visitTools(route, current, log, owner, tech.queue, tech.epoch))
    tech.saveDraft(route.draft, Record(contact))
    val review = visitEnding(target, contact, tech.drafts)
    assertTrue(review.detail.contains("report"))
    tech.queueEnd(review)
    tech.request(
        "/sync",
        "POST",
        obj("mutations" to org.json.JSONArray(tech.queue.map(::wireMutation))),
    )
    assertTrue(tech.drafts.has(report.draft))
    tech.sync()
    assertTrue(tech.queue.isEmpty())
    assertFalse(tech.drafts.has(route.draft))
    assertFalse(tech.drafts.has(report.draft))
    val ended = tech.cached(route.path)
    assertEquals("abandoned", ended.str("status"))
    assertEquals(asset, ended.obj("equipment_at_start").id)
    val logged = tech.cached(moved.path)
    assertEquals(visit, logged.rows("ended_diagnoses").single().id)
    assertEquals("escalated", logged.rows("ended_diagnoses").single().str("reason"))
    peer.sync()
    val rejected = peer.queue.single()
    assertEquals(409, rejected.int("status"))
    assertEquals(
        "Reason\nWrong unit\nNote\nThis label says roof unit.",
        conflictReview(rejected)?.text,
    )
    assertTrue(sendable(peer.queue).isEmpty())
    peer.discardRefusedEvent(requireNotNull(peer.refusedEvent(rejected)))
    assertTrue(peer.queue.isEmpty())
    val online = tech.get(route.path, save = false)
    for (copy in listOf(ended, online)) {
        val entry = copy.rows("events").single { it.str("kind") == "abandoned" }
        assertEquals(contact["endNote"], entry.obj("payload").str("note"))
        assertEquals(owner, entry.str("actor_user_id"))
    }
}
