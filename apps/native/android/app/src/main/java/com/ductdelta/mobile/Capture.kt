package com.ductdelta.mobile

// Nameplates and visit evidence carry upload keys in different places.
fun captureKey(row: Record): String {
    val body = row.obj("body")
    return if (row.str("path") == "/v1/assets") body.str("nameplate_photo_key")
    else body.obj("payload").str("key")
}

fun replacingCaptureKey(row: Record, key: String?): Record {
    val next = json(row.toString())
    val body = next.obj("body")
    if (next.str("path") == "/v1/assets") body.put("nameplate_photo_key", key)
    else body.put("payload", body.obj("payload").put("key", key))
    return next
}

fun wireMutation(row: Record): Record =
    obj().also { wire ->
        for (field in
            listOf("id", "resource_id", "method", "path", "body", "if_match", "idempotency_key")) {
            if (row.has(field)) wire.put(field, row.get(field))
        }
    }

val mediaFields = listOf("plate", "issueAudio") + (0 until 10).map { "issuePhoto$it" }

fun draftFiles(drafts: Record): Set<String> =
    drafts
        .keys()
        .asSequence()
        .flatMap { draft ->
            val fields = drafts.obj(draft)
            mediaFields
                .map { fields.str("_$it") }
                .filter {
                    it.isNotEmpty() && runCatching { java.util.UUID.fromString(it) }.isSuccess
                }
        }
        .toSet()
