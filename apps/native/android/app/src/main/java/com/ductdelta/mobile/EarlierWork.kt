package com.ductdelta.mobile

// Only a server-scoped owner written by the earlier client is eligible.
fun earlierOwner(origin: String, user: String) =
    "#" + origin.replace(":", "%3A").replace("/", "%2F") + "#" + user

const val earlierFailure =
    "Couldn’t verify earlier work. Keep this installation and contact your lead before removing it."
internal val identifier = Regex("[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}")

class EarlierFile(row: Record, change: Record) {
    val name = row.str("local_uri").substringAfterLast('/')
    val size = row.str("bytes").toInt()

    init {
        val folder = row.str("local_uri").removeSuffix(name)
        val absolute =
            folder.startsWith("file:///") &&
                (folder.endsWith("/Documents/pending/") || folder.endsWith("/files/pending/"))
        val photo = row.str("kind") == "photo"
        val label = change.str("path") == "/v1/assets"
        val ref = row.str("local_ref")
        require(folder == "pending/" || absolute)
        require(name.length == 40 && identifier.matches(name.take(36)))
        require(name.lowercase().endsWith(if (photo) ".jpg" else ".m4a"))
        require(size in 1..((if (photo) 15 else 20) shl 20))
        require(row.str("content_type") == if (photo) "image/jpeg" else "audio/mp4")
        require(photo || row.str("kind") == "audio")
        require(
            if (label) photo
            else
                change.str("path").endsWith("/events") &&
                    change.obj("body").str("kind") == row.str("kind")
        )
        require(ref.startsWith("local://") && !row.str("uploaded_key").startsWith("local://"))
        require(captureKey(change) == row.str("uploaded_key").ifEmpty { ref })
    }
}

class EarlierWork(val rows: List<Record>, val notes: List<Record>, val owner: String = "") {
    val files = mutableMapOf<String, EarlierFile>()
    val changes: List<Record>
    val isEmpty
        get() = changes.isEmpty() && notes.isEmpty()

    init {
        require(rows.distinctBy { it.id }.size == rows.size)
        changes =
            rows.map { item ->
                val resource = item.str("resource_id")
                val allowed =
                    when (item.str("method")) {
                        "POST" ->
                            listOf(
                                "/v1/jobs",
                                "/v1/sites",
                                "/v1/assets",
                                "/v1/jobs/$resource/close",
                                "/v1/jobs/$resource/cancel",
                            ) +
                                listOf("events", "abandon", "conclusion", "close").map {
                                    "/v1/sessions/$resource/$it"
                                }
                        "PATCH" -> listOf("/v1/jobs/$resource", "/v1/fix-records/$resource")
                        else -> error(earlierFailure)
                    }
                require(
                    identifier.matches(item.id) &&
                        identifier.matches(resource) &&
                        item.str("path") in allowed
                )
                require(item.str("status") in setOf("pending", "syncing", "needs_attention"))
                var row = wireMutation(item).put("body", json(item.str("body_json")))
                for (key in listOf("idempotency_key", "if_match")) if (row.str(key).isEmpty())
                    row.remove(key)
                runCatching { json(item.str("unit_preview_json")) }
                    .getOrNull()
                    ?.let { row.put("unit_preview", it) }
                if (item.has("local_uri")) {
                    files[item.id] = EarlierFile(item, row)
                    row.put("blob", item.str("kind"))
                    if (item.str("uploaded_key").isEmpty()) row = replacingCaptureKey(row, null)
                }
                require(!captureKey(row).startsWith("local://"))
                val saved = item.str("created_at")
                if (saved.isNotBlank() && runCatching { java.time.Instant.parse(saved) }.isSuccess)
                    row.put("queued_at", saved)
                val interrupted =
                    item.str("status") == "syncing" ||
                        item.str("status") == "pending" &&
                            (item.str("attempts").toIntOrNull() ?: 0) > 0
                if (interrupted && (!row.has("blob") || captureKey(row).isNotEmpty()))
                    row.put("awaiting_confirmation", true)
                if (item.str("status") == "needs_attention") {
                    val code = item.str("last_status_code").toIntOrNull() ?: 0
                    row.put("status", code).put("error", refusal(code, obj()))
                    // Expo used the mutation ID as the event ID. Read the exact
                    // machine code only, never put the old server message in Sync.
                    val reason = item.str("last_error")
                    if (item.str("path") == "/v1/assets" || row.obj("body").id == item.id) {
                        if (
                            code == 410 &&
                                reason.startsWith("file_missing:") &&
                                item.str("path") == "/v1/assets" &&
                                (row.str("blob") == "photo" || captureKey(row).isNotBlank())
                        ) {
                            row.put("blob", "photo")
                            if (captureTarget(row) == CaptureTarget.PLATE) {
                                row.put("capture_issue", captureStamp(row))
                                row.put("error", "The earlier nameplate photo is missing.")
                            }
                        } else {
                            val match =
                                listOf("upload_not_found", "invalid_transition").firstOrNull {
                                    reason.startsWith("$it:")
                                }
                            if (match != null)
                                row =
                                    refusedCapture(row, obj("code" to match), restored = true)
                                        ?: row
                        }
                    }
                    if (code == 409 && item.has("server_current")) {
                        runCatching { json(item.str("server_current")) }
                            .getOrNull()
                            ?.let { current ->
                                unitConflict(row, current)?.let { row.put("existing_unit", it) }
                                repairConflict(row, current)?.let {
                                    row.put("confirmed_repair", it.summary)
                                }
                            }
                    }
                }
                row
            }
    }
}
