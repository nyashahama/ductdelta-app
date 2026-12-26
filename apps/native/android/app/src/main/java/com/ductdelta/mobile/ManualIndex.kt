package com.ductdelta.mobile

import org.json.JSONArray
import java.time.Instant

/** One copy of each shared page. Replacing a model replaces its parts, codes
 * and page membership together. Expiring storage URLs stay in memory only. */
class ManualIndex(saved:Record = obj()) {
    val models = saved.rows("models")
    val byID = saved.obj("pages").let { data -> data.keys().asSequence().associateWith { data.obj(it) } }
    val snapshot get() = obj("models" to JSONArray(models),"pages" to Record(byID))
    fun page(id:String) = byID[id] ?: obj()
    fun model(id:String) = models.firstOrNull { it.id == id } ?: obj()
    fun pages(modelID:String = "",document:String = ""):List<Record> {
        val all = if (modelID.isEmpty()) byID.values else model(modelID).strings("ids").mapNotNull { byID[it] }
        return all.filter { document.isEmpty() || it.str("document_id") == document }
            .sortedWith(compareBy({ it.str("document_title") }, { it.str("document_id") }, { it.int("number") }))
    }
    fun exact(modelID:String,document:String,number:Int):Record? =
        if (number <= 0 || document.isEmpty()) null else pages(modelID,document).singleOrNull { it.int("number") == number }
    fun neighbour(id:String,delta:Int,modelID:String = ""):Record? {
        val current = byID[id] ?: return null
        if (delta != -1 && delta != 1) return null
        return exact(modelID,current.str("document_id"),current.int("number")+delta)
    }
    fun matches(modelID:String,text:String,kind:String):List<Record> {
        val selection = models.filter { modelID.isEmpty() || it.id == modelID }
        val list = selection.flatMap { it.rows("fault_codes") } + selection.flatMap { it.rows("parts") } + pages(modelID)
        val query = text.trim()
        val keys = listOf("document_title","text","code","meaning","part_number","description")
        return list.distinctBy { it.id }.filter { item ->
            (kind.isEmpty() || item.str("kind") == kind) && (query.isEmpty() ||
                keys.any { item.str(it).contains(query,true) } || item.strings("probable_causes").any { it.contains(query,true) })
        }
    }
    fun removing(id:String):ManualIndex {
        val kept = models.map { model ->
            if (id !in model.strings("ids")) model else model.adding(obj(
                "ids" to JSONArray(model.strings("ids") - id),"checked" to 0,
                "parts" to JSONArray(model.rows("parts").filter { it.str("page_id") != id }),
                "fault_codes" to JSONArray(model.rows("fault_codes").filter { it.str("page_id") != id })))
        }
        return ManualIndex(obj("models" to JSONArray(kept),"pages" to Record(byID - id)))
    }
    fun accept(bundle:Record,model:String,title:String):ManualIndex {
        val invalid = ServiceError(0,"These references don't match the unit or source pages. Refresh the unit and try again.")
        if (model.isEmpty() || bundle.str("equipment_model_id") != model ||
            listOf("pages","fault_codes","parts").any { bundle.optJSONArray(it)?.length() != bundle.rows(it).size }) throw invalid
        val items = bundle.rows("pages")
        val fresh = mutableMapOf<String,Record>()
        val positions = mutableSetOf<Pair<String,Int>>()
        for (item in items) {
            val number = item.int("number")
            val document = item.str("document_id")
            val old = byID[item.id]
            if (item.id.isEmpty() || document.isEmpty() || number <= 0 || number == Int.MAX_VALUE ||
                item.optJSONArray("warnings")?.length() != item.strings("warnings").size || item.opt("text") !is String ||
                item.str("document_title").isEmpty() || fresh.containsKey(item.id) || !positions.add(document to number) ||
                old != null && (old.str("document_id") != document || old.int("number") != number)) throw invalid
            val copy = Record(item,item.keys().asSequence().toList().toTypedArray())
            copy.put("scan",item.str("image_url").isNotEmpty())
            copy.remove("image_url")
            fresh[item.id] = copy
        }
        val entry = obj("id" to model,"title" to title,"checked" to Instant.now().epochSecond,"ids" to JSONArray(items.map { it.id }))
        for ((key,kind) in listOf("parts" to "parts","fault_codes" to "fault_table")) {
            entry.put(key,JSONArray(bundle.rows(key).map { row ->
                val source = fresh[row.str("page_id")] ?: throw invalid
                if (row.id.isEmpty() || source.str("document_id") != row.str("document_id") ||
                    source.int("number") != row.int("page_number")) throw invalid
                row.adding(obj("kind" to kind,"document_title" to source.str("document_title")))
            }))
        }
        val remaining = models.filter { it.id != model }
        val shared = remaining.flatMap { it.strings("ids") }.toSet()
        val pages = byID.filterKeys { it in shared } + fresh
        return ManualIndex(obj("models" to JSONArray(listOf(entry)+remaining),"pages" to Record(pages)))
    }
}

data class Scan(val id:String,val bytes:Int,val used:Long) {
    val saved get() = obj("id" to id,"bytes" to bytes,"used" to used)
}

fun scanEvictions(scans:Collection<Scan>,bytes:Int,protected:Set<String>,limit:Int = 250_000_000):List<String>? {
    if (bytes <= 0 || bytes > limit) return null
    var over = scans.sumOf { it.bytes.toLong() } + bytes - limit
    if (over <= 0) return emptyList()
    val removed = mutableListOf<String>()
    for (scan in scans.sortedWith(compareBy({ it.used }, { it.id }))) {
        if (scan.id in protected) continue
        removed.add(scan.id)
        over -= scan.bytes
        if (over <= 0) return removed
    }
    return null
}
