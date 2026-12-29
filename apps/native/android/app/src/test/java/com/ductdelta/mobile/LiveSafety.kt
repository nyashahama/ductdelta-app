package com.ductdelta.mobile

import kotlinx.coroutines.delay
import org.junit.Assert.*

internal suspend fun stopOffline(
    field: Workspace,
    unit: String,
    offline: Workspace,
    restart: () -> Workspace,
) {
    val symptom = "Outdoor fan will not start. No cooling."
    val job = uuid7()
    field.enqueue(
        listOf(
            change(job, "/jobs", obj("id" to job, "asset_id" to unit, "reported_fault" to symptom))
        )
    )
    field.syncFieldChanges()
    assertTrue(field.queue.isEmpty())
    val visit = field.beginDiagnosis(diagnosisRequest(job, unit, symptom, emptyList(), obj()))
    val route = Route(Page.VISIT, visit, job)
    val order = field.get("/jobs/$job")
    for (attempt in 1..20) {
        if (currentCard(field.get(route.path)) != null) break
        delay(600)
    }

    // The phone can stop guidance before the server knows about the concern.
    offline.restore()
    val saved = offline.cached(route.path)
    val card = requireNotNull(currentCard(saved))
    val draft = StepDraft(card.int("seq"))
    val note = "Access panel RTU_2 is damaged."
    val fields = mapOf(draft.feedback to "unsafe_suggestion", draft.details to note)
    val report = requireNotNull(draft.report("feedback", saved, fields))
    val queued = offline.queueStepReport(route, order, report, fields)
    val stopped = offline.displayVisit(saved)
    assertNull(currentCard(stopped))
    assertEquals(VisitStrings.safetyWaiting, VisitDelivery(stopped, offline.queue).safety)
    assertTrue(runCatching { offline.sync() }.exceptionOrNull() is java.io.IOException)
    val before = field.get(route.path, save = false)
    assertFalse(before.rows("events").any(::safetyStop))
    val phone = restart().apply { restore() }
    val pending = phone.displayVisit(phone.cached(route.path))
    assertEquals(listOf(queued.id), phone.queue.map { it.id })
    assertNull(currentCard(pending))
    assertEquals(VisitStrings.safetyAwaiting, VisitDelivery(pending, phone.queue).safety)

    // A later observation must not restart guidance or contact a lead.
    phone.syncFieldChanges()
    assertTrue(phone.queue.isEmpty())
    val observation = event(visit, "note", obj("text" to "Waiting for assistance."))
    phone.enqueue(listOf(observation))
    phone.syncFieldChanges()
    assertTrue(phone.queue.isEmpty())
    val updated = phone.get(route.path)
    val events = updated.rows("events")
    val reports = events.filter { it.str("kind") == "feedback" }
    assertEquals(listOf(queued.obj("body").id), reports.map { it.id })
    assertEquals(note, reports.single().obj("payload").str("note"))
    assertTrue(events.any { it.id == observation.obj("body").id })
    assertTrue(events.any { it.str("kind") == "step_card" && safetyStop(it) })
    assertFalse(events.any { reviewedCard(it)?.int("seq") == draft.seq })
    assertNull(currentCard(updated))
    assertEquals(VisitStrings.safetyRecorded, VisitDelivery(updated, phone.queue).safety)
    val help = phone.get(route.path + "/help", save = false)
    assertTrue(help.rows("requests").isEmpty())
    val again = restart().apply { restore() }
    assertTrue(again.queue.isEmpty())
    assertNull(currentCard(again.displayVisit(saved)))
}
