package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class EarlierTests {
    private val owner = "#https%3A%2F%2Ffield.example.test#tech"
    private val job = uuid7()
    private val changeID = uuid7()
    private val image = uuid7() + ".jpg"
    private val row
        get() =
            obj(
                "id" to changeID,
                "seq" to "4",
                "resource_id" to job,
                "method" to "POST",
                "path" to "/v1/assets",
                "status" to "syncing",
                "body_json" to
                    obj(
                            "id" to uuid7(),
                            "model_text" to "AR",
                            "nameplate_photo_key" to "local://jpg",
                        )
                        .toString(),
                "local_uri" to "file:///old/files/pending/$image",
                "local_ref" to "local://jpg",
                "kind" to "photo",
                "bytes" to "14",
                "content_type" to "image/jpeg",
            )

    @Test
    fun interruptedLegacySendsKeepTheirReceiptStateAndSaveTime() {
        val saved = "2026-03-04T13:02:51Z"
        val send =
            obj(
                "id" to changeID,
                "resource_id" to job,
                "method" to "POST",
                "path" to "/v1/jobs",
                "status" to "pending",
                "body_json" to "{}",
                "created_at" to saved,
            )
        for ((status, retries, expected) in
            listOf(
                Triple("pending", "0", false),
                Triple("syncing", "0", true),
                Triple("pending", "1", true),
                Triple("needs_attention", "2", false),
            )) {
            val item = send.adding(obj("status" to status, "attempts" to retries))
            val queued = EarlierWork(listOf(item), emptyList()).changes.single()
            assertEquals(expected, queued.flag("awaiting_confirmation"))
            assertEquals(saved, queued.str("queued_at"))
            assertFalse(wireMutation(queued).has("queued_at"))
        }
    }

    @Test
    fun readOnlySpecificUploadRefusalsFromTheEarlierOutbox() {
        val expired =
            row.put("status", "needs_attention")
                .put("last_status_code", "404")
                .put("last_error", "upload_not_found: private")
        fun imported(item: Record) = EarlierWork(listOf(item), emptyList()).changes.single()
        val held = imported(expired)
        assertFalse(held.str("capture_issue").isEmpty())
        assertFalse(held.str("error").contains("private"))
        assertFalse(held.has("last_error"))
        assertFalse(
            imported(expired.adding(obj("last_error" to "not_found: upload_not_found:")))
                .has("capture_issue")
        )
        val missing =
            obj(
                "id" to changeID,
                "resource_id" to job,
                "method" to "POST",
                "path" to "/v1/assets",
                "status" to "needs_attention",
                "last_status_code" to "410",
                "last_error" to "file_missing: file",
                "body_json" to obj("id" to uuid7(), "nameplate_photo_key" to "unclaimed").toString(),
            )
        val lost = imported(missing)
        assertFalse(lost.str("capture_issue").isEmpty())
        assertEquals("unclaimed", captureKey(lost))
        assertFalse(
            imported(missing.adding(obj("last_error" to "file_missing-ish: file")))
                .has("capture_issue")
        )
        val refused =
            expired.adding(
                obj(
                    "path" to "/v1/sessions/$job/events",
                    "last_status_code" to "409",
                    "last_error" to "invalid_transition: private",
                    "uploaded_key" to "remote",
                    "body_json" to
                        obj(
                                "id" to changeID,
                                "kind" to "photo",
                                "payload" to obj("v" to 1, "key" to "remote"),
                            )
                            .toString(),
                )
            )
        assertFalse(imported(refused).str("capture_issue").isEmpty())
        assertFalse(imported(refused.adding(obj("id" to uuid7()))).has("capture_issue"))
    }

    @Test
    fun scopedOwnerAndIdentity() {
        assertEquals(owner, earlierOwner("https://field.example.test", "tech"))
        val work = EarlierWork(listOf(row), emptyList())
        val queued = work.changes.single()
        assertEquals(changeID, queued.id)
        assertEquals(job, queued.str("resource_id"))
        assertEquals("photo", queued.str("blob"))
        assertEquals(image, work.files[changeID]?.name)
        assertFalse(queued.has("idempotency_key"))
        assertFalse(queued.has("error"))
        assertFalse(queued.has("local_uri"))
        assertFalse(queued.obj("body").has("nameplate_photo_key"))
        val event =
            row.put("path", "/v1/sessions/$job/events")
                .put("idempotency_key", changeID)
                .put(
                    "body_json",
                    obj("kind" to "photo", "payload" to obj("key" to "uploaded")).toString(),
                )
                .put("uploaded_key", "uploaded")
                .put("status", "needs_attention")
                .put("last_status_code", "409")
        val waiting = EarlierWork(listOf(event), emptyList()).changes.single()
        assertEquals("uploaded", captureKey(waiting))
        assertEquals(changeID, waiting.str("idempotency_key"))
        assertEquals(409, waiting.int("status"))
        assertTrue(sendable(listOf(waiting)).isEmpty())
    }

    @Test
    fun rejectsMismatchedPathsAndAttachmentsBeforeCopying() {
        for (value in
            listOf(
                obj("local_uri" to "pending/../$image"),
                obj("local_uri" to "file:///tmp/$image"),
                obj("local_uri" to "pending/wrong.jpg"),
                obj("kind" to "audio"),
                obj("bytes" to "-1"),
                obj("bytes" to "9999999999"),
                obj("uploaded_key" to "wrong"),
                obj("path" to "/v1/auth/sign-out"),
                obj("path" to "/v1/sessions/" + uuid7() + "/events"),
                obj("method" to "DELETE"),
                obj("body_json" to "{"),
                obj("id" to "bad"),
            )) {
            assertThrows(Exception::class.java) {
                EarlierWork(listOf(row.adding(value)), emptyList())
            }
        }
        assertThrows(Exception::class.java) { EarlierWork(listOf(row, row), emptyList()) }
    }
}
