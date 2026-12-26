package com.ductdelta.mobile

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.json.JSONArray

class PhotoCommit(val fields: Map<String, String>, val row: Record? = null)

// Recheck the account, assignment and current instruction on every use.
private fun Workspace.photoJob(scope: PhotoScope, route: Route): Record {
    expireIfNeeded()
    if (!signedIn || updateRequired || scope.epoch != epoch || scope.route != route) changed()
    val id = if (route.page == Page.VISIT) route.context else route.id
    val source = cached("/jobs/" + id)
    val job = jobView(if (source.length() == 0) obj("id" to id) else source, queue)
    val user = profile.obj("user").id
    if (id.isEmpty() || job.id != id) changed()
    if (scope.purpose == PhotoPurpose.Nameplate) {
        val allowed = if (job.flag("pending")) job.flag("can_identify") else assignedWork(job, user)
        if (route.page != Page.IDENTIFY || !allowed || job.int("version") != route.version)
            changed()
    }
    return job
}

private fun changed(): Nothing =
    throw ServiceError(0, "This job or step changed. Discard the photo and review the work order.")

fun validVisitCaption(text: String) =
    text.isNotBlank() && text.codePointCount(0, text.length) <= 500 && '\u0000' !in text

fun Workspace.commitPhoto(
    photo: PhotoReview,
    route: Route,
    fields: Map<String, String>,
    caption: String? = null,
): PhotoCommit {
    val scope = photo.scope ?: changed()
    val token = photo.token ?: changed()
    if (
        caption != null &&
            (scope.purpose != PhotoPurpose.VisitNote ||
                !validVisitCaption(caption) ||
                caption != fields["note"]?.trim())
    ) {
        throw ServiceError(0, "Review the note before using it as a caption.")
    }
    val job = photoJob(scope, route)
    val user = profile.obj("user").id
    return when (val purpose = scope.purpose) {
        PhotoPurpose.Nameplate ->
            PhotoCommit(
                stageNameplate(
                    route.draft,
                    forNewPlate(fields),
                    photo.bytesForUse(token, scope) ?: changed(),
                )
            )
        PhotoPurpose.Issue -> {
            if (
                !assignedWork(job, user) ||
                    job.flag("pending") ||
                    job.int("version") != route.version ||
                    route.context.isEmpty() ||
                    job.str("asset_id") != route.context ||
                    job.obj("asset").id != route.context
            )
                changed()
            PhotoCommit(
                stageIssuePhoto(route, fields, photo.bytesForUse(token, scope) ?: changed())
            )
        }
        PhotoPurpose.VisitNote,
        is PhotoPurpose.Inspect -> {
            val visit = displayVisit(keepingSteps(cached(route.path), job.obj("session")))
            if (visit.id != route.id || !visitWritable(job, visit, user, queue)) changed()
            val bytes =
                photo.bytesForUse(
                    token,
                    scope,
                    if (missingStep(visit)) null else currentCard(visit),
                ) ?: changed()
            val details =
                if (purpose is PhotoPurpose.Inspect) obj("for_card_seq" to purpose.seq)
                else if (caption != null) obj("caption" to caption) else obj()
            attach(route.id, bytes, "photo", details, route.draft, fields)
            PhotoCommit(emptyMap(), queue.last())
        }
    }
}

fun FieldModel.discardPhoto() {
    if (busy) return
    photo = PhotoReview()
    error = ""
}

fun FieldModel.usePhoto(caption: String? = null) {
    val token = photo.token ?: return
    if (!photo.hasPreview) return
    perform {
        if (photo.token != token) return@perform
        val purpose = photo.purpose
        if (purpose == PhotoPurpose.Nameplate && !workspace.offline && actionWait == 0) {
            readPlate(photo)
            return@perform
        }
        val commit = workspace.commitPhoto(photo, route, fields, caption)
        photo = PhotoReview()
        clearForm()
        fields = commit.fields
        if (commit.row != null) finishSave(listOf(commit.row), route)
        else if (purpose == PhotoPurpose.Nameplate) results = obj()
    }
}

fun FieldModel.removePlate() {
    if (busy || photo.pending || field("_plate").isEmpty()) return
    try {
        val kept = workspace.removePlate(route, fields)
        clearForm()
        fields = kept
        results = obj()
        notice = ""
        error = ""
    } catch (_: Exception) {
        error = "Couldn’t remove the photo. Check the work order and try again."
    }
}

fun FieldModel.plateFlag(name: String) = plateWarning(fields, name)

suspend fun FieldModel.readPlate(preview: PhotoReview? = null) {
    if (actionWait > 0) return
    val original = fields
    val target = route
    transferProgress = "Reading nameplate"
    val read =
        try {
            workspace.scanPlate(target, original, preview) {
                route == target && fields == original && photo.token == preview?.token
            }
        } finally {
            transferProgress = ""
        }
    photo = PhotoReview()
    clearForm()
    fields = read.fields
    // Staging always drops the previous upload key. Remember only the
    // completed upload for this file, retaining the bytes for sync.
    if (preview != null)
        fields["plate"]?.let {
            set("plate", it)
            flush()
        }
    results = read.match?.let { obj("items" to JSONArray().put(it)) } ?: obj()
    notice = read.notice
}

private fun plateSite(fields: Map<String, String>) =
    fields.filterKeys {
        it in listOf("site", "address", "siteId", "selectedSite", "siteVersion", "_jobSite")
    } + ("mode" to "new")

// Earlier builds removed a photo by blanking _plate, leaving its read behind.
private fun forNewPlate(fields: Map<String, String>) =
    if ("_plate" in fields || "plate" in fields) plateSite(fields) else fields

fun plateWarning(fields: Map<String, String>, name: String): String? {
    val value = fields["_check_$name"] ?: return null
    if (value != fields[name].orEmpty().trim()) return null
    return if (value.isEmpty()) "Not found on the label" else "Check this against the label"
}

class PlateRead(var fields: Map<String, String>) {
    var match: Record? = null
    var notice = "Review every field against the nameplate."

    fun apply(response: Record) {
        val scan = response.obj("fields")
        val next = fields.toMutableMap()
        fields = next
        for (name in listOf("manufacturer", "model", "serial", "voltage", "refrigerant")) {
            val item = scan.obj(name)
            val value = item.str("value").trim()
            // Re-reading this file must respect a correction, including a cleared value.
            if (next[name].isNullOrBlank() && "_read_$name" !in next && value.isNotEmpty()) {
                next[name] = value
            }
            if (!next[name].isNullOrBlank()) next["_read_$name"] = "1"
            val confidence = (item.opt("confidence") as? Number)?.toDouble() ?: 0.0
            if (value.isEmpty() || confidence !in 0.8..1.0) next["_check_$name"] = value
            else next.remove("_check_$name")
        }
        val make = next["manufacturer"].orEmpty().trim()
        val model = next["model"].orEmpty().trim()
        val serial = next["serial"].orEmpty().trim()
        val existing = response.obj("existing_asset")
        // Refresh a suggested model without overwriting an explicit manual selection.
        val previous = next.remove("_read_modelId")
        if (previous != null && previous == next["modelId"]) {
            next.remove("modelId")
            next.remove("matched")
        }
        if (
            make.isEmpty() ||
                !make.equals(scan.obj("manufacturer").str("value").trim(), ignoreCase = true)
        )
            return
        val id = response.obj("equipment_model").id
        val chosen = !next["modelId"].isNullOrEmpty() && next["matched"] == "$make|$model"
        if (
            !chosen &&
                id.isNotEmpty() &&
                model.isNotEmpty() &&
                model.equals(scan.obj("model").str("value").trim(), ignoreCase = true)
        ) {
            next["modelId"] = id
            next["_read_modelId"] = id
            next["matched"] = "$make|$model"
        }
        if (
            existing.id.isNotEmpty() &&
                serial.isNotEmpty() &&
                serial == scan.obj("serial").str("value").trim() &&
                serial == existing.str("serial") &&
                make.equals(existing.str("manufacturer_text"), ignoreCase = true)
        ) {
            next["mode"] = "existing"
            match = existing
            notice = "Possible match. Compare the unit and site before linking."
        }
    }
}

fun Workspace.removePlate(route: Route, fields: Map<String, String>): Map<String, String> {
    photoJob(PhotoScope(epoch, route, PhotoPurpose.Nameplate), route)
    val file = fields["_plate"]
    if (file.isNullOrEmpty() || drafts.obj(route.draft).str("_plate") != file)
        throw CancellationException()
    val kept = plateSite(fields)
    saveDraft(route.draft, if (kept.size == 1) null else Record(kept))
    return kept
}

// Keep the previous file and corrections durable until the technician's
// replacement has finished reading. A cancelled upload cannot commit.
suspend fun Workspace.scanPlate(
    route: Route,
    fields: Map<String, String>,
    preview: PhotoReview?,
    current: () -> Boolean,
): PlateRead {
    val scope = preview?.scope ?: PhotoScope(epoch, route, PhotoPurpose.Nameplate)
    val file = fields["_plate"].orEmpty()
    suspend fun check() {
        currentCoroutineContext().ensureActive()
        if (
            !current() ||
                scope.purpose != PhotoPurpose.Nameplate ||
                drafts.obj(route.draft).str("_plate") != file
        )
            throw CancellationException()
        photoJob(scope, route)
    }
    check()
    val bytes =
        (if (preview == null) stagedMedia(file) else preview.preview)
            ?: throw ServiceError(0, "Choose a new photo.")
    val read = PlateRead(if (preview == null) fields else forNewPlate(fields))
    var key = read.fields["plate"].orEmpty()
    try {
        if (key.isEmpty()) key = upload(bytes, "photo")
        check()
        val name = fields["site"].orEmpty().trim()
        val site =
            fields["siteId"]?.takeIf {
                it.isNotEmpty() && name.isNotEmpty() && name == fields["selectedSite"]
            }
        val response =
            request("/assets/identify", "POST", obj("photo_key" to key, "site_id" to site))
        read.apply(response)
    } catch (issue: ServiceError) {
        if (issue.retryAfter > 0 || issue.status !in listOf(422, 503)) throw issue
        if (issue.status == 422) key = ""
        read.notice = "Couldn’t read the label. Type the details or try another photo."
    } catch (_: java.io.IOException) {
        read.notice = "Photo saved on this phone. Type the details or retry when connected."
    }
    check()
    if (preview != null) read.fields = stageNameplate(route.draft, read.fields, bytes)
    read.fields = if (key.isEmpty()) read.fields - "plate" else read.fields + ("plate" to key)
    if (preview == null) saveDraft(route.draft, Record(read.fields))
    return read
}
