package com.ductdelta.mobile

import org.junit.Assert.*

// The disposable server has no object for this syntactically valid key.
// Its response should be identical to one following an upload sweep.
internal suspend fun expiredPhotos(field: Workspace, visit: String, photo: ByteArray) {
    val prefix = "t/" + field.profile.obj("tenant").id + "/uploads/"
    val shot =
        event(visit, "photo", obj("caption" to "Control enclosure", "key" to prefix + uuid7()))
    field.enqueueWithCapture(listOf(shot), shot.id, photo, "photo")
    field.sync()
    val refused = field.queue.single()
    assertEquals(404, refused.int("status"))
    assertTrue(captureKey(refused).isEmpty())
    assertArrayEquals(photo, field.capture(refused))
    val review = requireNotNull(field.queueReview(visit))
    assertEquals(shot.id, review.retryID)
    field.sync()
    assertEquals(review, field.queueReview(visit))
    field.retryCapture(review)
    field.sync()
    assertTrue(
        field.queue.firstOrNull()?.str("error") ?: "Missing photo response",
        field.queue.isEmpty(),
    )
    val events =
        field.get("/sessions/$visit").rows("events").filter { it.id == shot.obj("body").id }
    assertEquals(1, events.size)
    assertEquals("Control enclosure", events.single().obj("payload").str("caption"))
    assertNull(field.capture(refused))

    val job = uuid7()
    val site = uuid7()
    val asset = uuid7()
    val body =
        obj(
            "id" to asset,
            "manufacturer_text" to "Synthetic",
            "model_text" to "Q2",
            "serial" to "ZZ11",
            "site_id" to site,
            "nameplate_photo_key" to prefix + uuid7(),
        )
    val plate = change(job, "/assets", body)
    val link =
        change(job, "/jobs/$job", obj("asset_id" to asset), "PATCH", 1)
            .put("unit_preview", body.adding(obj("site_name" to "Sample lab")))
    field.enqueueWithCapture(
        listOf(
            change(job, "/jobs", obj("id" to job, "reported_fault" to "Load test")),
            change(
                job,
                "/sites",
                obj("id" to site, "name" to "Sample lab", "address" to "30 Test Rd"),
            ),
            plate,
            link,
        ),
        plate.id,
        photo,
        "photo",
    )
    field.sync()
    assertEquals(listOf(plate.id, link.id), field.queue.map { it.id })
    assertEquals(404, field.queue.first().int("status"))
    assertEquals(plate.id, field.syncSelection(link.id))
    val unit = requireNotNull(field.queueReview(job))
    assertEquals(plate.id, unit.retryID)
    field.retryCapture(unit)
    field.sync()
    assertTrue(
        field.queue.firstOrNull()?.str("error") ?: "Missing unit response",
        field.queue.isEmpty(),
    )
    val assignment = field.get("/jobs/$job")
    assertEquals(asset, assignment.str("asset_id"))
    assertEquals(2, assignment.int("version"))
    val nameplate = field.image("/v1/assets/$asset/nameplate")
    assertEquals(listOf(-1, -40), nameplate.take(2).map { it.toInt() })
}
