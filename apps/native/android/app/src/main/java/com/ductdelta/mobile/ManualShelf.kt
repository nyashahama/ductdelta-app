package com.ductdelta.mobile

import androidx.compose.runtime.*
import kotlinx.coroutines.*
import java.io.IOException

data class ManualUnit(val id:String,val model:String,val name:String)
fun manualUnit(asset:Record):ManualUnit? {
    val model = asset.str("equipment_model_id")
    if (asset.id.isEmpty() || model.isEmpty()) return null
    val title = listOf(asset.str("manufacturer_text"),asset.str("model_text")).filter { it.isNotEmpty() }.joinToString(" ")
    return ManualUnit(asset.id,model,title.ifEmpty { "Unit manual" })
}

fun manualAssignments(jobs:List<Record>,user:String):List<ManualUnit> {
    val latest = jobs.groupBy { it.id }.mapValues { (_,rows) -> rows.maxBy { it.int("version") } }
    val equipment = jobs.map { it.obj("details").optJSONObject("asset") ?: it.obj("asset") }
        .groupBy { it.id }.mapValues { (_,rows) -> rows.maxBy { it.int("version") } }
    return latest.values.mapNotNull { job ->
        if (job.str("assigned_to") != user || job.str("status") !in listOf("open","in_progress")) null
        else equipment[job.str("asset_id")]?.let(::manualUnit)
    }.distinctBy { it.model }
}

class ManualShelf(private val store:ManualStore? = null) {
    var state by mutableStateOf(ManualState())
        private set
    val downloads = mutableStateMapOf<String,Deferred<Unit>>()
    var stale by mutableStateOf(emptySet<String>())
        private set
    var assigned by mutableStateOf(emptyList<ManualUnit>())
    private val protected get() = assigned.map { it.model }.toSet()
    private var closed = false
    fun stop() { downloads.values.toList().forEach { it.cancel() } }
    fun close() { closed = true; stop(); store?.close() }
    private suspend fun update(next:ManualState) {
        currentCoroutineContext().ensureActive()
        if (closed) throw CancellationException()
        if (next.revision > state.revision) state = next
    }
    suspend fun load() {
        val disk = store ?: throw CancellationException()
        update(withContext(Dispatchers.IO) { disk.load() })
    }
    suspend fun fetch(unit:ManualUnit,service:Workspace) = supervisorScope {
        downloads[unit.model]?.let { return@supervisorScope it.await() }
        val task = async(start = CoroutineStart.LAZY) { download(unit,service) }
        downloads[unit.model] = task
        try {
            task.await()
            stale = if (state.index.model(unit.model).optLong("checked",0) == 0L) stale + unit.model else stale - unit.model
        } catch (e:Exception) {
            if (e !is CancellationException) stale = stale + unit.model
            throw e
        } finally { downloads.remove(unit.model) }
        Unit
    }
    private suspend fun download(unit:ManualUnit,service:Workspace) {
        val disk = store ?: throw CancellationException()
        if (closed) throw CancellationException()
        val started = state.revision
        val data = service.get(query("/library/prefetch","asset_ids" to unit.id),save = false)
        update(withContext(Dispatchers.IO) { disk.replace(data,unit.model,unit.name,started) })
        val accepted = state.index.model(unit.model).strings("ids").toSet()
        for (item in data.rows("pages")) {
            if (item.id !in accepted || !state.index.page(item.id).flag("scan") ||
                item.id in state.available || item.str("image_url").isEmpty()) continue
            try { image(item.id,item.str("image_url"),service) }
            catch (e:IOException) { if (!service.signedIn || service.updateRequired || service.offline || e !is ServiceError) throw e }
        }
    }
    suspend fun page(id:String,service:Workspace):Record {
        val disk = store ?: throw CancellationException()
        load()
        try {
            val page = service.get("/library/pages/$id",save = false)
            val old = state.index.page(id)
            if (page.id != id || page.str("document_id").isEmpty() || page.int("number") <= 0 ||
                page.optJSONArray("warnings")?.length() != page.strings("warnings").size ||
                old.length() > 0 && (old.str("document_id") != page.str("document_id") || old.int("number") != page.int("number")))
                throw ServiceError(0,"Check the source page and try again.")
            return page
        } catch (e:IOException) {
            val status = (e as? ServiceError)?.status ?: 0
            if (status == 403 || status == 404 || status == 410) {
                stale = stale + state.index.models.filter { id in it.strings("ids") }.map { it.id }
                update(withContext(Dispatchers.IO) { disk.forget(id) })
            } else if (!closed && service.signedIn && !service.updateRequired && (service.offline || status >= 500 || status == 429))
                state.index.byID[id]?.let { return it.adding(obj("saved" to true)) }
            throw e
        }
    }
    suspend fun image(id:String,address:String,service:Workspace):ByteArray {
        val disk = store ?: throw CancellationException()
        if (closed || !service.signedIn || service.updateRequired) throw CancellationException()
        val cached = withContext(Dispatchers.IO) { disk.read(id) }
        load()
        if (cached != null) return cached
        if (address.isEmpty()) throw ServiceError(0,"This scan needs a connection.")
        val bytes = service.image(address)
        val protect = protected
        update(withContext(Dispatchers.IO) { disk.install(id,bytes,protect) })
        return bytes
    }
}
