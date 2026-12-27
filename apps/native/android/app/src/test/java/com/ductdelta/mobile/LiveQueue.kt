package com.ductdelta.mobile

import org.junit.Assert.*

internal suspend fun offlineNotes(
    field: Workspace,
    unit: String,
    offline: Workspace,
    loseReply: Boolean,
    restart: () -> Workspace,
) {
    val symptom = "Outdoor fan will not start. No cooling."
    val job = uuid7()
    field.enqueue(
        listOf(
            change(job, "/jobs", obj("id" to job, "asset_id" to unit, "reported_fault" to symptom))
        )
    )
    field.sync()
    assertTrue(field.queue.isEmpty())
    val visit = field.beginDiagnosis(diagnosisRequest(job, unit, symptom, emptyList(), obj()))
    val path = "/sessions/$visit"
    offline.restore()
    val notes = (1..20).map { event(visit, "note", obj("text" to "Inspection note $it")) }
    for (note in notes) offline.enqueue(listOf(note))
    assertTrue(runCatching { offline.sync() }.exceptionOrNull() is java.io.IOException)
    assertEquals("Offline · 20 waiting", offline.counts.status(offline.offline))
    val before = field.get(path, save = false)
    assertFalse(before.rows("events").any { it.str("kind") == "note" })

    suspend fun checkExactlyOnce(source: Workspace) {
        val updated = source.get(path, save = false)
        val actual = updated.rows("events").filter { it.str("kind") == "note" }
        assertEquals(notes.map { it.obj("body").id }, actual.map { it.id })
        assertEquals(
            (1..20).map { "Inspection note $it" },
            actual.map { it.obj("payload").str("text") },
        )
    }
    if (loseReply) {
        // Exit after the committed request, before reconciling the response.
        val connected = restart().apply { restore() }
        assertEquals(notes.map { it.id }, connected.queue.map { it.id })
        val batch = sendable(connected.queue)
        assertEquals(20, batch.size)
        connected.request(
            "/sync",
            "POST",
            obj("mutations" to org.json.JSONArray(batch.map(::wireMutation))),
        )
        checkExactlyOnce(field)
    }
    val phone = restart().apply { restore() }
    assertEquals(notes.map { it.id }, phone.queue.map { it.id })
    val start = System.nanoTime()
    phone.sync()
    assertEquals("All changes sent", phone.counts.status(phone.offline))
    val elapsed = System.nanoTime() - start
    val phase = if (loseReply) "retry" else "drain"
    println("Kotlin 20-note $phase " + elapsed / 1_000_000 + " ms")
    assertTrue(elapsed <= 10_000_000_000L)
    val final = restart().apply { restore() }
    assertTrue(final.queue.isEmpty())
    checkExactlyOnce(final)
}
