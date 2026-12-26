package com.ductdelta.mobile

import java.time.Instant
import java.util.concurrent.CancellationException
import org.json.JSONArray

data class ManualState(
    val index: ManualIndex = ManualIndex(),
    val available: Set<String> = emptySet(),
    val revision: Int = 0,
    val changed: Set<String> = emptySet(),
) {
    fun complete(model: String): Boolean {
        val entry = index.model(model)
        val ids = entry.strings("ids")
        // Removing a refused page clears checked even when other pages remain.
        if (entry.optLong("checked", 0) <= 0 || ids.isEmpty()) return false
        return ids.all { id ->
            val page = index.byID[id] ?: return@all false
            val scan = page.opt("scan") as? Boolean ?: return@all false
            if (scan) id in available else page.str("text").isNotBlank()
        }
    }

    fun recent(model: String): Boolean {
        val now = Instant.now().epochSecond
        val checked = index.model(model).optLong("checked", 0)
        return checked > now - 300 && checked <= now && complete(model)
    }
}

/**
 * Accessed from IO workers. Closing the store prevents a late download from recreating a cache
 * after sign-out. AtomicFile protects the index, manifest and individual scans. Cross-file
 * interruption is repaired on first open.
 */
class ManualStore(
    private val storage: Storage,
    folder: String,
    private val limit: Int = 250_000_000,
) {
    private val scans = mutableMapOf<String, Scan>()
    private val refusedAt = mutableMapOf<String, Int>()
    private val pending = mutableSetOf<String>()
    private var state = ManualState()
    private var closed = false
    private val directory = "$folder\nscans"
    private val manifest = "$folder\nmanifest"
    private val library = "$folder\nindex"
    private val links = "$folder\nunitChecks"
    private var linksDirty = false
    private val marker = "$folder\ncleanup"

    @Synchronized
    fun close() {
        closed = true
    }

    @Synchronized
    fun load(): ManualState {
        open()
        finishRemovals()
        if (linksDirty) saveLinks(state.changed)
        return state
    }

    private fun open() {
        if (closed) throw CancellationException()
        if (state.revision == 0) {
            pending.addAll(storage.record(marker).strings("pages"))
            val index = ManualIndex(storage.record(library))
            val records = storage.record(manifest).rows("scans")
            for (row in records) if (index.page(row.id).flag("scan") && row.int("bytes") > 0) {
                scans[row.id] = Scan(row.id, row.int("bytes"), row.optLong("used"))
            }
            val found = storage.reconcileFiles(directory, scans.mapValues { it.value.bytes })
            scans.keys.retainAll(found)
            state = ManualState(index, found, 1, storage.record(links).strings("ids").toSet())
        }
    }

    // A different machine may still need the same model. Block only the
    // changed unit, and release it only after a verified download commits.
    private fun saveLinks(changed: Set<String>) {
        storage.save(links, obj("ids" to JSONArray(changed.toList())))
        linksDirty = false
    }

    @Synchronized
    fun checkUnit(id: String, changed: Boolean): ManualState {
        open()
        if (changed) {
            if (id !in state.changed)
                state = state.copy(changed = state.changed + id, revision = state.revision + 1)
            linksDirty = true
            runCatching { saveLinks(state.changed) }
        } else if (id in state.changed) {
            val verified = state.changed - id
            saveLinks(verified)
            state = state.copy(changed = verified, revision = state.revision + 1)
        }
        return state
    }

    private fun saveScans() {
        state = state.copy(available = scans.keys.toSet(), revision = state.revision + 1)
        storage.save(manifest, obj("scans" to JSONArray(scans.values.map { it.saved })))
    }

    private fun remove(ids: List<String>) {
        if (ids.isEmpty()) return
        for (id in ids) {
            storage.write("$directory\n$id", null)
            scans.remove(id)
        }
        saveScans()
    }

    private fun commit(index: ManualIndex): ManualState {
        storage.save(library, index.snapshot)
        state = state.copy(index = index, revision = state.revision + 1)
        remove(scans.keys.filter { !index.page(it).flag("scan") })
        return state
    }

    @Synchronized
    fun replace(
        bundle: Record,
        model: String,
        title: String,
        started: Int = Int.MAX_VALUE,
    ): ManualState {
        val current = load().index
        var next = current.accept(bundle, model, title)
        val denied = next.model(model).strings("ids").filter { (refusedAt[it] ?: 0) > started }
        if (denied.isNotEmpty()) {
            // Filter the late model only. A newer download for another model
            // may already have restored a shared page with fresh access.
            for (id in denied) next = next.removing(id)
            val models = listOf(next.model(model)) + current.models.filter { it.id != model }
            val pages = next.byID.toMutableMap()
            for (id in denied) current.byID[id]?.let { pages[id] = it }
            next = ManualIndex(obj("models" to JSONArray(models), "pages" to Record(pages)))
        }
        return commit(next)
    }

    @Synchronized
    fun forget(page: String): ManualState {
        open()
        state = state.copy(revision = state.revision + 1)
        refusedAt[page] = state.revision
        if (page in state.index.byID) pending.add(page)
        // Publish the filtered shelf even if disk cleanup fails. The next
        // load, read or download must finish every outstanding removal.
        runCatching { finishRemovals() }
        return state
    }

    private fun finishRemovals() {
        if (pending.isEmpty()) return
        // Journal overlapping refusals together. If the marker fails, still
        // try the index and keep the IDs in memory until cleanup succeeds.
        runCatching { storage.save(marker, obj("pages" to JSONArray(pending))) }
        var index = state.index
        for (page in pending) if (page in index.byID) index = index.removing(page)
        state = state.copy(index = index, available = state.available - pending)
        storage.save(library, index.snapshot)
        remove(pending.toList())
        storage.write(marker, null)
        pending.clear()
    }

    @Synchronized
    fun install(
        id: String,
        png: ByteArray,
        protected: Set<String>,
        started: Int = Int.MAX_VALUE,
    ): ManualState {
        val index = load().index
        if (
            (refusedAt[id] ?: 0) > started ||
                scans.containsKey(id) ||
                !index.page(id).flag("scan") ||
                png.size < 45 ||
                !png.copyOfRange(0, 8)
                    .contentEquals(byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10)) ||
                !png.copyOfRange(png.size - 8, png.size)
                    .contentEquals(byteArrayOf(73, 69, 78, 68, -82, 66, 96, -126))
        )
            return state
        val keep = protected.flatMap { index.model(it).strings("ids") }.toSet()
        val evict = scanEvictions(scans.values, png.size, keep, limit) ?: return state
        remove(evict)
        val file = "$directory\n$id"
        storage.write(file, png)
        scans[id] = Scan(id, png.size, Instant.now().epochSecond)
        try {
            saveScans()
        } catch (e: Exception) {
            scans.remove(id)
            state = state.copy(available = scans.keys.toSet())
            runCatching { storage.write(file, null) }
            throw e
        }
        return state
    }

    @Synchronized
    fun read(id: String): ByteArray? {
        load()
        val scan = scans[id] ?: return null
        val data = storage.read("$directory\n$id")
        if (data == null || data.size != scan.bytes) {
            remove(listOf(id))
            return null
        }
        scans[id] = scan.copy(used = Instant.now().epochSecond)
        saveScans()
        return data
    }
}
