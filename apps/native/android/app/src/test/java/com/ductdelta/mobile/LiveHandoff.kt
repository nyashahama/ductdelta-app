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
        obj("_evidence" to "\nclear\n\n", "action" to "Inspected fan", "part0" to "FAN"),
    )
    tech.saveDraft(planning.draft, plan.adding(obj("_key" to key)))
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
    val help = "/sessions/$visit/help"
    val directory = tech.get(help, false)
    assertTrue(directory.flag("active"))
    assertTrue(directory.rows("recipients").any { it.id == recipient })
    val id = uuid7()
    val question =
        obj("id" to id, "recipient_id" to recipient, "question" to "Which check should I confirm?")
    assertEquals("sent", tech.request(help, "POST", question).str("status"))
    assertEquals(id, tech.request(help, "POST", question).id)
    val inbox = lead.get("/help", false)
    assertEquals(1, inbox.rows("items").count { it.id == id })
    assertEquals(visit, lead.get("/help/$id", false).str("session_id"))
    assertEquals(job, lead.get("/sessions/$visit", false).str("job_id"))
    val respond = "/help/$id/respond"
    assertEquals(
        "acknowledged",
        lead.request(respond, "POST", obj("action" to "acknowledge")).str("status"),
    )
    val message = "Confirm the equipment number first."
    val reply = lead.request(respond, "POST", obj("action" to "reply", "reply" to message))
    assertEquals("answered", reply.str("status"))
    val history = tech.get(help)
    assertEquals(message, history.rows("requests").first().str("reply"))
    assertTrue(tech.cached(help).rows("recipients").isEmpty())
    assertEquals(0, lead.cached("/help").length())
    val next = uuid7()
    tech.request(help, "POST", question.adding(obj("id" to next)))
    val cancelled = tech.request("$help/$next/cancel", "POST", obj())
    assertEquals("cancelled", cancelled.str("status"))
}
