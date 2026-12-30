package com.ductdelta.mobile

import java.net.URL
import java.util.Base64
import org.json.JSONArray
import org.junit.Assert.*

internal suspend fun manualReport(field: Workspace, asset: String) {
    val photo = Base64.getDecoder().decode(System.getenv("FIELD_PHOTO"))
    val plate = field.upload(photo, "photo")
    val identified = field.request("/assets/identify", "POST", obj("photo_key" to plate))
    assertEquals("AR-48TC", identified.obj("fields").obj("model").str("value"))
    suspend fun create(job: String, issue: String) {
        field.enqueue(
            listOf(
                change(
                    job,
                    "/jobs",
                    obj("id" to job, "asset_id" to asset, "reported_fault" to issue),
                )
            )
        )
        field.sync()
        assertTrue(field.queue.isEmpty())
    }
    val job = uuid7()
    val id = uuid7()
    create(job, "Controller blank")
    val fix =
        obj(
            "id" to id,
            "root_cause" to "Worn contact",
            "action" to "Replaced contact",
            "accepted_brain_conclusion" to false,
            "service_result" to "unverified",
            "notes" to "Verification: Office closed",
            "fault_codes" to JSONArray().put("E3"),
            "refrigerant" to
                JSONArray()
                    .put(obj("refrigerant" to "R-410A", "charged_lb" to 1.25, "recovered_lb" to 0)),
            "parts_used" to JSONArray().put(obj("part_number" to "CT", "quantity" to 1)),
        )
    field.enqueue(
        listOf(
            change(
                job,
                "/jobs/$job/close",
                obj("fix_record" to fix, "expected_asset_id" to asset, "expected_fix_count" to 0),
            )
        )
    )
    field.sync()
    assertTrue(
        field.queue.firstOrNull()?.str("error") ?: "Missing close response",
        field.queue.isEmpty(),
    )
    val path = "/fix-records/$id"
    val report = field.get(path)
    assertEquals(job, report.str("job_id"))
    assertTrue(report.str("fsm_summary").contains("Unable to verify"))
    val patch =
        obj(
            "action" to "Replaced and checked contact",
            "service_result" to "restored",
            "notes" to "Verification: Display working",
        )
    field.enqueue(listOf(editChange(report, patch)))
    field.sync()
    assertTrue(
        field.queue.firstOrNull()?.str("error") ?: "Missing edit response",
        field.queue.isEmpty(),
    )
    val latest = field.get(path)
    assertTrue(latest.int("version") > report.int("version"))
    assertTrue(latest.str("fsm_summary").contains("Repaired and checked"))
    field.enqueue(listOf(editChange(report, obj("action" to "Conflicting edit"))))
    field.sync()
    assertTrue(field.queue.first().str("error").isNotEmpty())
    assertEquals(patch.str("action"), field.cached(path).str("action"))
    field.discard(id)
    directReportEdits(field, latest)

    val second = uuid7()
    val symptom = "Outdoor fan will not start. No cooling."
    create(second, symptom)
    val visit = field.beginDiagnosis(diagnosisRequest(second, asset, symptom, emptyList(), obj()))
    val screen = Route(Page.VISIT, visit, second)
    val order = field.get("/jobs/$second")
    val log = field.get(screen.path)
    val tools = visitTools(screen, order, log, field.profile.obj("user").id, field.queue, field.epoch)
    val source = requireNotNull(visitCapture(tools, log))
    val scope = PhotoScope(field.epoch, screen, PhotoPurpose.Visit(source))
    val picking = PhotoReview().begin(scope)
    val review = picking.complete(requireNotNull(picking.token), scope, photo)
    val fields = mapOf("note" to "Synthetic display")
    field.saveDraft(screen.draft, Record(fields))
    val saved = field.commitPhoto(review, screen, fields, fields["note"])
    val eventID = requireNotNull(saved.row).obj("body").id
    assertEquals(eventID, field.queue.first().obj("body").id)
    field.sync()
    assertTrue(
        field.queue.firstOrNull()?.str("error") ?: "Missing photo response",
        field.queue.isEmpty(),
    )
    val events = field.get("/sessions/$visit")
    assertEquals(
        "Synthetic display",
        events.rows("events").first { it.id == eventID }.obj("payload").str("caption"),
    )
    // The API strips metadata and re-encodes each referenced photo.
    val image = field.image("/v1/sessions/$visit/events/$eventID/photos/1")
    assertEquals(listOf(-1, -40), image.take(2).map { it.toInt() })
    assertTrue(
        image.map { it.toInt() }.windowed(9).contains(listOf(-1, -64, 0, 17, 8, 0, 64, 0, 80))
    )
    assertEquals(listOf(-1, -39), image.takeLast(2).map { it.toInt() })
    assertArrayEquals(image, field.image("/v1/sessions/$visit/events/$eventID/photos/1"))
    expiredPhotos(field, visit, photo)
}

private suspend fun directReportEdits(field: Workspace, report: Record) {
    val origin = field.origin
    val storage = MemoryStore()
    val api = liveTransport(origin)
    val office = Workspace(origin, api, storage)
    val email = "dispatch@example.test"
    office.authenticate(email)
    office.authenticate(email, URL("$origin/__e2e/code?email=dispatch%40example.test").readText())

    fun stage(client: Workspace, source: Record, changes: Record): StagedEdit {
        val route = Route(Page.EDIT, source.id, source.str("asset_id"), source.int("version"))
        val fields = reportEditFields(source.adding(changes))
        val patch =
            Record(
                source,
                arrayOf(
                    "action",
                    "root_cause",
                    "notes",
                    "service_result",
                    "parts_used",
                    "refrigerant",
                    "fault_codes",
                ),
            )
        return client.stageEdit(route, source, fields, patch.adding(changes))
    }
    // Dispatch opened the same version and still has the original action.
    val action = "Replaced contact and tested display twice"
    val cause = "Worn controller contact"
    val first = stage(field, report, obj("action" to action))
    val route = first.route
    val original = office.get(route.path)
    val stale = stage(office, original, obj("root_cause" to cause))
    assertEquals(route, stale.route)
    val saved = field.sendEdit(first)
    assertTrue(saved.reason, saved.accepted)
    assertEquals(route.version + 1, saved.current.int("version"))
    assertEquals(action, field.cached(route.path).str("action"))
    assertFalse(field.drafts.has(route.draft))
    assertTrue(field.queue.isEmpty())

    // Check the real precondition response, then restart before handling it.
    try {
        office.request(route.path, "PATCH", stale.row.obj("body"), stale.key, route.version)
        fail("A stale report overwrote the technician's edit")
    } catch (failure: ServiceError) {
        assertEquals(412, failure.status)
        assertEquals("version_mismatch", failure.code)
        assertEquals(report.id, failure.current.id)
        assertEquals(route.version + 1, failure.current.int("version"))
        assertEquals(action, failure.current.str("action"))
    }
    val restored = Workspace(origin, api, storage).apply { restore() }
    val draft = restored.drafts.obj(route.draft)
    assertEquals(cause, draft.str("root_cause"))
    assertEquals(report.str("action"), draft.str("action"))
    val retry = stage(restored, original, obj("root_cause" to draft.str("root_cause")))
    assertEquals(stale.key, retry.key)
    val conflict = restored.sendEdit(retry)
    assertFalse(conflict.accepted)
    assertTrue(conflict.reason.isNotEmpty())
    assertEquals(route.version + 1, conflict.current.int("version"))
    assertEquals(action, conflict.current.str("action"))
    assertEquals(cause, restored.drafts.obj(route.draft).str("root_cause"))
    assertTrue(restored.queue.isEmpty())

    // Reapply just the reviewed correction to a fresh copy of the report.
    val latest = restored.get(route.path)
    assertEquals(report.str("root_cause"), latest.str("root_cause"))
    val reviewed = stage(restored, latest, obj("root_cause" to draft.str("root_cause")))
    assertNotEquals(stale.key, reviewed.key)
    val updated = restored.sendEdit(reviewed)
    assertTrue(updated.reason, updated.accepted)
    assertFalse(restored.drafts.has(reviewed.route.draft))
    val confirmed = field.get(route.path, save = false)
    assertEquals(route.version + 2, confirmed.int("version"))
    assertEquals(action, confirmed.str("action"))
    assertEquals(cause, confirmed.str("root_cause"))
    assertEquals("restored", confirmedResult(confirmed))
}
