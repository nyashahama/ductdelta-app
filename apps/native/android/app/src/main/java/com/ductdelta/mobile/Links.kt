package com.ductdelta.mobile

// UUID.fromString also accepts shortened groups on some Android versions.
private val linkUUID = Regex("[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}")
private fun linkID(value:String):String? = value.takeIf {
    linkUUID.matches(it) && it != "00000000-0000-0000-0000-000000000000"
}?.lowercase()

/** Resolve only a destination. The normal screen load still enforces access
 * and refreshes the record. Neither credentials nor form data come from a URL. */
suspend fun Workspace.resolveLink(address:String,scheme:String = "ductdelta"):Route? {
    expireIfNeeded()
    val prefix = "$scheme://"
    if (!signedIn || updateRequired || scheme.isEmpty() || address.length > 100 || !address.startsWith(prefix)) return null

    // Match the original spelling before any URL decoding or path normalization.
    // Both scheme://job/id and scheme:///job/id are used by mobile senders.
    val path = address.removePrefix(prefix).removePrefix("/")
    val user = profile.obj("user")
    val lead = user.str("role") in listOf("lead","admin")
    when (path) {
        "" -> return Route(Page.DAY)
        "library" -> return Route(Page.LIBRARY)
        "me" -> return Route(Page.PROFILE)
        "profile/about" -> return Route(Page.ACCOUNT)
        "profile/devices" -> return Route(Page.DEVICES)
        "profile/drafts" -> return Route(Page.DRAFTS)
        "find-job" -> return Route(Page.FIND)
        "history" -> return Route(Page.HISTORY)
        "sync","sync/attention" -> return Route(Page.SYNC)
        "help" -> return if (lead) Route(Page.INBOX) else null
    }

    val parts = path.split('/')
    val help = parts.size == 3 && parts[0] == "session" && parts[2] == "help"
    if (parts.size != 2 && !help) return null
    val id = linkID(parts[1]) ?: return null
    return when (parts[0]) {
        "job" -> Route(Page.JOB,id)
        "asset" -> Route(Page.UNIT,id)
        "fix" -> Route(Page.REPORT,id)
        "page" -> Route(Page.DOCUMENT,id)
        "help" -> if (lead) Route(Page.REPLY,id) else null
        "manual" -> {
            val unit = get("/assets/$id")
            if (unit.id != id || !unit.flag("has_manuals")) return null
            val model = linkID(unit.str("equipment_model_id")) ?: return null
            Route(Page.LIBRARY,id,model)
        }
        "session" -> {
            val visit = get("/sessions/$id")
            if (visit.id != id) return null
            val parent = linkID(visit.str("job_id")) ?: return null
            val job = get("/jobs/$parent")
            if (job.id != parent) return null
            if (!visitWritable(job,visit,user.id,queue)) return Route(Page.JOB,parent)
            if (help) Route(Page.HELP,id) else Route(Page.VISIT,id,parent)
        }
        else -> null
    }
}
