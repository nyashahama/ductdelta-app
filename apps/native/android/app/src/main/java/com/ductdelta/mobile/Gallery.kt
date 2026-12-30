package com.ductdelta.mobile

data class PhotoEntry(
    val event: String,
    val address: String,
    val change: String,
    val draft: DraftPhoto? = null,
) {
    val key
        get() = draft?.let { it.slot + "-" + it.file } ?: address
}

data class DraftPhoto(val route: Route, val slot: String, val file: String, val epoch: Long)

fun Workspace.draftGallery(route: Route, file: String): PhotoGallery? {
    if (!signedIn || updateRequired || route.page != Page.START || !identifier.matches(file))
        return null
    val fields = issueFields(route)
    val entries =
        issuePhotos(fields).map { slot ->
            PhotoEntry("", "", "", DraftPhoto(route, slot, fields["_" + slot].orEmpty(), epoch))
        }
    val selected = entries.indexOfFirst { it.draft?.file == file }
    return if (selected < 0) null else PhotoGallery(MediaStrings.issue, entries, selected)
}

// Keep draft identifiers local. Recheck every slot even when the viewer
// is already open because another action can remove or reorder the photos.
fun Workspace.draftImage(entry: PhotoEntry): ByteArray {
    expireIfNeeded()
    val missing = ServiceError(0, MediaStrings.unavailableDraft)
    val photo = entry.draft ?: throw missing
    if (
        !signedIn ||
            updateRequired ||
            photo.epoch != epoch ||
            photo.route.page != Page.START ||
            photo.slot !in photoSlots ||
            photo.file.isBlank() ||
            issueFields(photo.route)["_" + photo.slot] != photo.file
    )
        throw missing
    val job = jobView(cached(photo.route.path), queue)
    if (
        job.id != photo.route.id ||
            photo.route.context.isBlank() ||
            job.str("asset_id") != photo.route.context ||
            !assignedWork(job, profile.obj("user").id)
    )
        throw missing
    return stagedMedia(photo.file) ?: throw missing
}

// Snapshot the gallery on tap so a refresh can't renumber or move the current photo.
data class PhotoGallery(val title: String, val entries: List<PhotoEntry>, val index: Int) {
    // A second tap can arrive before the buttons recompose. Consume a tap
    // only on the page that displayed it, even after returning to that index.
    internal fun moveFrom(displayed: PhotoGallery, offset: Int): PhotoGallery {
        if (this !== displayed || (offset != -1 && offset != 1)) return this
        val target = index + offset
        return if (target in entries.indices) copy(index = target) else this
    }

    val caption
        get() = if (entries.size == 1) title else MediaStrings.title(title, index + 1, entries.size)

    // Nonbreaking spaces keep the position on one line in the viewer.
    // Thumbnails and spoken announcements use ordinary word boundaries.
    val label
        get() = caption.replace('\u00a0', ' ')

    companion object {
        fun nameplate(asset: String): PhotoGallery? {
            val path = "/v1/assets/$asset/nameplate"
            if (EvidenceImage.parse(path) == null) return null
            return PhotoGallery(MediaStrings.nameplate, listOf(PhotoEntry("", path, "")), 0)
        }
    }
}

fun photoGallery(
    session: String,
    events: List<Record>,
    selected: Record,
    number: Int,
    queue: List<Record>,
): PhotoGallery? {
    if (number !in 1..photoCount(selected)) return null
    val issue = selected.str("kind") == "symptom"
    val step = !issue && selected.obj("payload").int("for_card_seq") > 0
    val title =
        if (issue) MediaStrings.issue else if (step) MediaStrings.step else MediaStrings.visit
    val rows =
        if (issue || step) listOf(selected)
        else
            events
                .filter { it.str("kind") == "photo" && it.obj("payload").int("for_card_seq") == 0 }
                .sortedBy { it.int("seq") }
    val entries = mutableListOf<PhotoEntry>()
    var index: Int? = null
    for (row in rows) {
        val change =
            if (row.flag("pending"))
                queue
                    .firstOrNull {
                        it.str("resource_id") == session &&
                            it.str("blob") == "photo" &&
                            it.obj("body").id == row.id
                    }
                    ?.id
                    .orEmpty()
            else ""
        if (row.flag("pending") && change.isEmpty()) continue
        for (n in 1..photoCount(row)) {
            val path = "/v1/sessions/$session/events/" + row.id + "/photos/$n"
            if (EvidenceImage.parse(path) == null) continue
            if (row.id == selected.id && n == number) index = entries.size
            entries.add(PhotoEntry(row.id, path, change))
        }
    }
    return PhotoGallery(title, entries, index ?: return null)
}
