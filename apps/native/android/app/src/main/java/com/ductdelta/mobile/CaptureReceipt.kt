package com.ductdelta.mobile

// Bind a refusal to the mutation and its exact attachment field. An expired
// upload loses only the remote key. A refused transition keeps that key.
enum class CaptureTarget {
    PLATE,
    VISIT,
    STEP,
    AUDIO,
}

fun captureTarget(row: Record): CaptureTarget? {
    val body = row.obj("body")
    val group = row.str("resource_id")
    val kind = row.str("blob")
    if (
        !validEditID(row.id) ||
            !validEditID(group) ||
            !validEditID(body.id) ||
            row.str("method") != "POST"
    )
        return null
    if (row.str("path") == "/v1/assets") {
        if (kind != "photo" || body.has("kind") || body.has("payload")) return null
        return CaptureTarget.PLATE
    }
    val payload = body.obj("payload")
    if (
        row.str("path") != "/v1/sessions/$group/events" ||
            body.str("kind") != kind ||
            kind !in listOf("photo", "audio") ||
            payload.int("v") != 1 ||
            body.has("nameplate_photo_key") ||
            payload.has("for_card_seq") && payload.int("for_card_seq") <= 0
    )
        return null
    return when {
        kind == "audio" -> CaptureTarget.AUDIO
        payload.int("for_card_seq") > 0 -> CaptureTarget.STEP
        else -> CaptureTarget.VISIT
    }
}

fun captureStamp(row: Record): String =
    localStamp(
        wireMutation(row)
            .put("blob", row.str("blob"))
            .put("status", row.int("status"))
            .toString()
            .toByteArray()
    )

fun refusedCapture(row: Record, problem: Record, restored: Boolean = false): Record? {
    val target = captureTarget(row) ?: return null
    val status = row.int("status")
    val key = captureKey(row)
    if (problem.has("status") && problem.int("status") != status || key.startsWith("local://"))
        return null
    val next =
        if (
            status == 404 &&
                problem.str("code") == "upload_not_found" &&
                (if (restored) key.isEmpty() else key.isNotBlank())
        ) {
            replacingCaptureKey(row, null)
                .put(
                    "error",
                    if (target == CaptureTarget.AUDIO) "This recording’s upload expired."
                    else "This photo’s upload expired.",
                )
        } else if (
            status == 409 &&
                problem.str("code") == "invalid_transition" &&
                key.isNotBlank() &&
                target in listOf(CaptureTarget.STEP, CaptureTarget.VISIT)
        ) {
            row.adding(
                obj(
                    "error" to
                        if (target == CaptureTarget.STEP)
                            "The step changed. This photo can’t be moved to another step."
                        else "The visit changed before this photo was accepted."
                )
            )
        } else return null
    return next.put("capture_issue", captureStamp(next))
}
