package com.ductdelta.mobile

class PhotoCommit(val fields: Map<String,String>, val row:Record? = null)

// Recheck the account, assignment and current instruction on every use.
fun Workspace.commitPhoto(photo:PhotoReview,route:Route,fields:Map<String,String>):PhotoCommit {
    expireIfNeeded()
    fun changed():Nothing = throw ServiceError(0,"This job or step changed. Discard the photo and review the work order.")
    val scope = photo.scope ?: changed()
    val token = photo.token ?: changed()
    if (!signedIn || updateRequired || scope.epoch != epoch || scope.route != route) changed()
    val id = if (route.page == Page.VISIT) route.context else route.id
    val source = cached("/jobs/" + id)
    val job = jobView(if (source.length() == 0) obj("id" to id) else source,queue)
    val user = profile.obj("user").id
    if (id.isEmpty() || job.id != id) changed()
    return when (val purpose = scope.purpose) {
        PhotoPurpose.Nameplate -> {
            val allowed = if (job.flag("pending")) job.flag("can_identify") else assignedWork(job,user)
            if (!allowed || job.int("version") != route.version) changed()
            PhotoCommit(stageNameplate(route.draft,fields,photo.bytesForUse(token,scope) ?: changed()))
        }
        PhotoPurpose.Issue -> {
            if (!assignedWork(job,user) || job.flag("pending") || job.int("version") != route.version ||
                route.context.isEmpty() || job.str("asset_id") != route.context || job.obj("asset").id != route.context) changed()
            PhotoCommit(stageIssuePhoto(route,fields,photo.bytesForUse(token,scope) ?: changed()))
        }
        PhotoPurpose.VisitNote, is PhotoPurpose.Inspect -> {
            val visit = displayVisit(keepingSteps(cached(route.path),job.obj("session")))
            if (visit.id != route.id || !visitWritable(job,visit,user,queue)) changed()
            val bytes = photo.bytesForUse(token,scope,if (missingStep(visit)) null else currentCard(visit)) ?: changed()
            val details = if (purpose is PhotoPurpose.Inspect) obj("for_card_seq" to purpose.seq)
                else obj("caption" to fields["note"]?.trim()?.ifBlank { null })
            attach(route.id,bytes,"photo",details,route.draft,fields)
            PhotoCommit(emptyMap(),queue.last())
        }
    }
}

fun FieldModel.discardPhoto() {
    if (busy) return
    photo = PhotoReview()
    error = ""
}

fun FieldModel.usePhoto() {
    val token = photo.token ?: return
    if (!photo.hasPreview) return
    perform {
        if (photo.token != token) return@perform
        val purpose = photo.purpose
        val commit = workspace.commitPhoto(photo,route,fields)
        // The journal owns the photo before any upload or label recognition.
        photo = PhotoReview()
        clearForm()
        fields = commit.fields
        if (commit.row != null) finishSave(listOf(commit.row),route)
        else if (purpose == PhotoPurpose.Nameplate && !workspace.offline) readPlate()
    }
}

suspend fun FieldModel.readPlate() {
    if (actionWait > 0) return
    val bytes = workspace.stagedMedia(field("_plate")) ?: throw ServiceError(0,"Choose a new photo.")
    try {
        val key = workspace.upload(bytes,"photo")
        set("plate",key)
        val site = field("siteId").takeIf { it.isNotEmpty() && field("site") == field("selectedSite") }
        val response = workspace.request("/assets/identify","POST",obj("photo_key" to key,"site_id" to site))
        val scan = response.obj("fields")
        for (name in listOf("manufacturer","model","serial","voltage","refrigerant")) {
            val value = scan.obj(name).str("value")
            if (value.isNotEmpty() && field(name).isEmpty()) set(name,value)
        }
        if (field("manufacturer") == scan.obj("manufacturer").str("value") && field("model") == scan.obj("model").str("value")) {
            set("modelId",response.obj("equipment_model").id)
            set("matched",field("manufacturer") + "|" + field("model"))
        }
        if (response.obj("existing_asset").id.isNotBlank()) {
            set("mode","existing")
            results = obj("items" to org.json.JSONArray().put(response.obj("existing_asset")))
            notice = "Possible match. Compare the unit and site before linking."
        } else notice = "Review every field against the nameplate."
    } catch (issue:ServiceError) {
        if (issue.retryAfter > 0 || issue.status !in listOf(422,503)) throw issue
        notice = "Couldn’t read the label. Type the details or try another photo."
    } catch (_:java.io.IOException) {
        notice = "Photo saved on this phone. Type the details or retry when connected."
    }
}
