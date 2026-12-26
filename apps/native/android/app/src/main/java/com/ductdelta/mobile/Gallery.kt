package com.ductdelta.mobile

data class PhotoEntry(val event:String,val address:String,val change:String)

// Snapshot the gallery on tap so a refresh can't renumber or move the current photo.
data class PhotoGallery(val title:String,val entries:List<PhotoEntry>,val index:Int) {
    val label get() = if (entries.size == 1) title else title + " " + (index + 1) + " of " + entries.size
    companion object {
        fun nameplate(asset:String):PhotoGallery? {
            val path = "/v1/assets/$asset/nameplate"
            if (EvidenceImage.parse(path) == null) return null
            return PhotoGallery("Nameplate",listOf(PhotoEntry("",path,"")),0)
        }
    }
}

fun photoGallery(session:String,events:List<Record>,selected:Record,number:Int,queue:List<Record>):PhotoGallery? {
    if (number !in 1..photoCount(selected)) return null
    val issue = selected.str("kind") == "symptom"
    val step = !issue && selected.obj("payload").int("for_card_seq") > 0
    val title = if (issue) "Issue photo" else if (step) "Step photo" else "Visit photo"
    val rows = if (issue || step) listOf(selected) else events.filter {
        it.str("kind") == "photo" && it.obj("payload").int("for_card_seq") == 0
    }.sortedBy { it.int("seq") }
    val entries = mutableListOf<PhotoEntry>()
    var index:Int? = null
    for (row in rows) {
        val change = if (row.flag("pending")) queue.firstOrNull {
            it.str("resource_id") == session && it.str("blob") == "photo" && it.obj("body").id == row.id
        }?.id.orEmpty() else ""
        if (row.flag("pending") && change.isEmpty()) continue
        for (n in 1..photoCount(row)) {
            val path = "/v1/sessions/$session/events/" + row.id + "/photos/$n"
            if (EvidenceImage.parse(path) == null) continue
            if (row.id == selected.id && n == number) index = entries.size
            entries.add(PhotoEntry(row.id,path,change))
        }
    }
    return PhotoGallery(title,entries,index ?: return null)
}
