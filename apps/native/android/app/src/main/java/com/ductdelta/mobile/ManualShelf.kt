package com.ductdelta.mobile

import androidx.compose.runtime.*
import java.io.IOException
import kotlinx.coroutines.*
import org.json.JSONArray

data class ManualUnit(val id: String, val model: String, val name: String)

fun manualUnit(asset: Record): ManualUnit? {
    val model = asset.str("equipment_model_id")
    if (!validEditID(asset.id) || !validEditID(model) || asset.opt("has_manuals") == false)
        return null
    val title =
        listOf(asset.str("manufacturer_text"), asset.str("model_text"))
            .filter { it.isNotEmpty() }
            .joinToString(" ")
    return ManualUnit(asset.id, model, title.ifEmpty { "Unit manual" })
}

fun unitManualRoute(id: String, asset: Record): Route? {
    if (id != asset.id || !asset.flag("has_manuals")) return null
    val unit = manualUnit(asset) ?: return null
    return Route(Page.LIBRARY, id, unit.model)
}

fun Workspace.linkedManual(route: Route): ManualUnit? {
    if (!signedIn || updateRequired || route.page != Page.LIBRARY || !validEditID(route.id))
        return null
    val asset = runCatching { cached("/assets/" + route.id) }.getOrNull() ?: return null
    return if (unitManualRoute(route.id, asset) == route) manualUnit(asset) else null
}

fun manualAssignments(jobs: List<Record>, user: String): List<ManualUnit> {
    val latest = jobs.groupBy { it.id }.mapValues { (_, rows) -> rows.maxBy { it.int("version") } }
    val equipment =
        jobs
            .map { it.obj("details").optJSONObject("asset") ?: it.obj("asset") }
            .groupBy { it.id }
            .mapValues { (_, rows) -> rows.maxBy { it.int("version") } }
    return latest.values
        .mapNotNull { job ->
            if (
                job.str("assigned_to") != user ||
                    job.str("status") !in listOf("open", "in_progress")
            )
                null
            else equipment[job.str("asset_id")]?.let(::manualUnit)
        }
        .distinctBy { it.model }
}

class ManualShelf(private val store: ManualStore? = null) {
    var state by mutableStateOf(ManualState())
        private set

    val downloads = mutableStateMapOf<String, Pair<String, Deferred<Unit>>>()

    fun isDownloading(model: String) = downloads.values.any { it.first == model }

    var stale by mutableStateOf(emptySet<String>())
        private set

    var assigned by mutableStateOf(emptyList<ManualUnit>())
    private val protected
        get() = assigned.map { it.model }.toSet()

    private var closed = false

    private class Citation(val page: Record, val epoch: Long, val refusal: Long)

    private class PageRead {
        val refreshed = mutableSetOf<String>()
    }

    private val reading = mutableMapOf<String, PageRead>()
    private val recent = LinkedHashMap<String, Citation>(12, 0.75f, true)

    // Only a checked page can open its temporary scan address. Never put
    // the address on disk or reuse it for a different account or page.
    private class ScanLink(
        val id: String,
        val document: String,
        val address: String,
        val epoch: Long,
        val refusal: Long,
    )

    private var scanLink: ScanLink? = null

    fun stop() {
        downloads.values.toList().forEach { it.second.cancel() }
    }

    fun close() {
        closed = true
        scanLink = null
        recent.clear()
        reading.clear()
        stop()
        store?.close()
    }

    private suspend fun update(next: ManualState, replacing: String? = null) {
        currentCoroutineContext().ensureActive()
        if (closed) throw CancellationException()
        if (
            replacing != null && (recent.isNotEmpty() || reading.isNotEmpty() || scanLink != null)
        ) {
            // A replacement can omit a page, or even the whole document.
            val documents =
                listOf(state.index, next.index)
                    .flatMap { index ->
                        index.model(replacing).strings("ids").map {
                            index.page(it).str("document_id")
                        }
                    }
                    .toSet()
            if (scanLink?.document in documents) scanLink = null
            recent.values.removeAll { it.page.str("document_id") in documents }
            reading.values.forEach { it.refreshed.addAll(documents) }
        }
        if (next.revision > state.revision) {
            state = next
            recent.keys.removeAll { it in next.index.byID }
        }
    }

    suspend fun load() {
        val disk = store ?: throw CancellationException()
        update(withContext(Dispatchers.IO) { disk.load() })
    }

    suspend fun fetch(unit: ManualUnit, service: Workspace) = supervisorScope {
        if (closed || service.manuals !== this@ManualShelf) throw CancellationException()
        val previous = downloads[unit.id]
        if (previous != null && previous.first == unit.model && !previous.second.isCancelled) {
            return@supervisorScope previous.second.await()
        }
        // A corrected model needs a new response. Let any outstanding disk
        // write finish before checking the new match for the same equipment.
        previous?.second?.cancel()
        val task =
            async(start = CoroutineStart.LAZY) {
                previous?.second?.join()
                download(unit, service)
            }
        downloads[unit.id] = unit.model to task
        try {
            task.await()
            stale =
                if (state.index.model(unit.model).optLong("checked", 0) == 0L) stale + unit.model
                else stale - unit.model
        } catch (e: Exception) {
            if (e !is CancellationException) stale = stale + unit.model
            throw e
        } finally {
            if (downloads[unit.id]?.second === task) downloads.remove(unit.id)
        }
        Unit
    }

    private suspend fun download(unit: ManualUnit, service: Workspace) {
        val disk = store ?: throw CancellationException()
        if (closed || service.manuals !== this) throw CancellationException()
        val started = state.revision
        val data =
            try {
                service.get(query("/library/prefetch", "asset_ids" to unit.id), save = false)
            } catch (error: ServiceError) {
                if (error.status in listOf(403, 404, 410)) {
                    update(
                        withContext(NonCancellable + Dispatchers.IO) {
                            disk.checkUnit(unit.id, true)
                        }
                    )
                }
                throw error
            }
        if (data.str("equipment_model_id") != unit.model) {
            update(withContext(NonCancellable + Dispatchers.IO) { disk.checkUnit(unit.id, true) })
            throw ServiceError(0, "The manual match changed. Refresh this unit.")
        }
        update(
            withContext(Dispatchers.IO) {
                disk.replace(data, unit.model, unit.name, started)
                disk.checkUnit(unit.id, false)
            },
            replacing = unit.model,
        )
        val accepted = state.index.model(unit.model).strings("ids").toSet()
        for (item in data.rows("pages")) {
            if (
                item.id !in accepted ||
                    !state.index.page(item.id).flag("scan") ||
                    item.id in state.available ||
                    item.str("image_url").isEmpty()
            )
                continue
            try {
                readScan(item.id, item.str("image_url"), service, fromBundle = true)
            } catch (e: IOException) {
                if (
                    !service.signedIn ||
                        service.updateRequired ||
                        service.offline ||
                        e !is ServiceError
                )
                    throw e
            }
        }
    }

    // Keep up to twelve text copies in access order. Allow 128 KiB of UTF-16
    // per page including warning entries. Never truncate a safety warning.
    private fun remember(page: Record, epoch: Long, refusal: Long) {
        val text = page.str("text")
        val warnings = page.strings("warnings")
        val size =
            warnings.sumOf { it.length + 16L } +
                text.length +
                page.str("document_title").length +
                page.str("kind").length
        if (size > 65_536 || text.isBlank()) return
        val copy =
            obj(
                "id" to page.id,
                "document_id" to page.str("document_id"),
                "number" to page.int("number"),
                "document_title" to page.str("document_title"),
                "kind" to page.str("kind"),
                "text" to text,
                "warnings" to JSONArray(warnings),
            )
        recent[page.id] = Citation(copy, epoch, refusal)
        if (recent.size > 12) recent.remove(recent.keys.first())
    }

    suspend fun page(id: String, service: Workspace): Record {
        val disk = store ?: throw CancellationException()
        if (service.manuals !== this || closed) throw CancellationException()
        val invalid = ServiceError(0, "Check the source page and try again.")
        if (!validEditID(id)) throw invalid
        load()
        val epoch = service.epoch
        val refusal = service.pageRefusal(id)
        recent.values.removeAll { it.epoch != epoch || it.page.id == id && it.refusal != refusal }
        val read = PageRead()
        reading[id] = read
        fun current() =
            !closed &&
                reading[id] === read &&
                service.epoch == epoch &&
                service.signedIn &&
                !service.updateRequired &&
                service.pageRefusal(id) == refusal
        try {
            val page = service.get("/library/pages/$id", save = false)
            currentCoroutineContext().ensureActive()
            if (!current()) throw CancellationException()
            val saved = state.index.byID[id]
            val old = saved ?: recent.remove(id)?.page
            if (scanLink?.id == id) scanLink = null
            val document = page.str("document_id")
            if (
                page.id != id ||
                    !validEditID(document) ||
                    page.str("document_title").isBlank() ||
                    page.int("number") <= 0 ||
                    page.opt("text") !is String ||
                    page.optJSONArray("warnings")?.length() != page.strings("warnings").size ||
                    old != null &&
                        (old.str("document_id") != document ||
                            old.int("number") != page.int("number"))
            )
                throw invalid
            if (document in read.refreshed)
                return saved?.adding(obj("saved" to true)) ?: throw invalid
            val url = page.str("image_url")
            scanLink = if (url.isEmpty()) null else ScanLink(id, document, url, epoch, refusal)
            if (saved == null) remember(page, epoch, refusal)
            return page
        } catch (e: IOException) {
            val status = (e as? ServiceError)?.status ?: 0
            if (status == 403 || status == 404 || status == 410) {
                if (scanLink?.id == id) scanLink = null
                recent.remove(id)
                stale = stale + state.index.models.filter { id in it.strings("ids") }.map { it.id }
                update(withContext(Dispatchers.IO + NonCancellable) { disk.forget(id) })
            } else if (
                current() &&
                    currentCoroutineContext().isActive &&
                    (e !is ServiceError && service.offline || status >= 500 || status == 429)
            ) {
                state.index.byID[id]?.let {
                    return it.adding(obj("saved" to true))
                }
                recent[id]?.let {
                    return it.page.adding(obj("temporary" to true))
                }
            }
            throw e
        } finally {
            if (reading[id] === read) reading.remove(id)
        }
    }

    suspend fun image(id: String, address: String, service: Workspace): ByteArray =
        readScan(id, address, service, fromBundle = false)

    private suspend fun readScan(
        id: String,
        address: String,
        service: Workspace,
        fromBundle: Boolean,
    ): ByteArray {
        val disk = store ?: throw CancellationException()
        if (closed || service.manuals !== this || !validEditID(id)) throw CancellationException()
        val epoch = service.epoch
        val refusal = service.pageRefusal(id)
        val started = state.revision
        suspend fun validate() {
            currentCoroutineContext().ensureActive()
            if (
                closed ||
                    service.manuals !== this ||
                    epoch != service.epoch ||
                    !service.signedIn ||
                    service.updateRequired ||
                    refusal != service.pageRefusal(id)
            )
                throw CancellationException()
            if (address.isEmpty() || fromBundle && state.index.page(id).flag("scan")) return
            val link = scanLink
            if (
                link == null ||
                    link.id != id ||
                    link.address != address ||
                    link.epoch != epoch ||
                    link.refusal != refusal
            )
                throw ServiceError(0, "Reopen the manual page to check the scan.")
        }
        validate()
        val cached = withContext(Dispatchers.IO) { disk.read(id) }
        load()
        validate()
        if (cached != null && id in state.available) return cached
        if (address.isEmpty()) throw ServiceError(0, "This scan needs a connection.")
        val bytes = service.image(address)
        validate()
        val protect = protected
        update(withContext(Dispatchers.IO) { disk.install(id, bytes, protect, started) })
        validate()
        return bytes
    }
}
