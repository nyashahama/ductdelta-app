package com.ductdelta.mobile

import org.junit.Assert.*

internal suspend fun offlineNotes(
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

    val connected = restart().apply { restore() }
    assertEquals(notes.map { it.id }, connected.queue.map { it.id })
    val batch = sendable(connected.queue)
    assertEquals(20, batch.size)
    // Exit after the committed request, before reconciling the response.
    val start = System.nanoTime()
    connected.request(
        "/sync",
        "POST",
        obj("mutations" to org.json.JSONArray(batch.map(::wireMutation))),
    )
    println("Kotlin loopback 20-note request " + (System.nanoTime() - start) / 1_000_000 + " ms")

    suspend fun checkExactlyOnce(source: Workspace) {
        val updated = source.get(path, save = false)
        val actual = updated.rows("events").filter { it.str("kind") == "note" }
        assertEquals(notes.map { it.obj("body").id }, actual.map { it.id })
        assertEquals(
            (1..20).map { "Inspection note $it" },
            actual.map { it.obj("payload").str("text") },
        )
    }
    checkExactlyOnce(field)
    val retried = restart().apply { restore() }
    assertEquals(notes.map { it.id }, retried.queue.map { it.id })
    retried.sync()
    assertEquals("All changes sent", retried.counts.status(retried.offline))
    val final = restart().apply { restore() }
    assertTrue(final.queue.isEmpty())
    checkExactlyOnce(final)
}
