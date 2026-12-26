package com.ductdelta.mobile

import org.json.JSONArray
import java.time.Instant
import java.util.concurrent.CancellationException

data class ManualState(
    val index:ManualIndex = ManualIndex(),
    val available:Set<String> = emptySet(),
    val revision:Int = 0
) {
    fun complete(model:String):Boolean {
        val ids = index.model(model).strings("ids")
        return ids.isNotEmpty() && ids.all { it in available }
    }
    fun recent(model:String) = Instant.now().epochSecond - index.model(model).optLong("checked",0) in 0..299 && complete(model)
}

/** Accessed from IO workers. Closing the store prevents a late download from
 * recreating a cache after sign-out. AtomicFile protects the index, manifest
 * and individual scans. Cross-file interruption is repaired on first open. */
class ManualStore(private val storage:Storage,folder:String,private val limit:Int = 250_000_000) {
    private val scans = mutableMapOf<String,Scan>()
    private var state = ManualState()
    private var closed = false
    private val directory = "$folder\nscans"
    private val manifest = "$folder\nmanifest"
    private val library = "$folder\nindex"

    @Synchronized fun close() { closed = true }

    @Synchronized fun load():ManualState {
        if (closed) throw CancellationException()
        if (state.revision == 0) {
            val index = ManualIndex(storage.record(library))
            val records = storage.record(manifest).rows("scans")
            for (row in records) if (index.byID.containsKey(row.id) && row.int("bytes") > 0) {
                scans[row.id] = Scan(row.id,row.int("bytes"),row.optLong("used"))
            }
            val found = storage.reconcileFiles(directory,scans.mapValues { it.value.bytes })
            scans.keys.retainAll(found)
            state = ManualState(index,found,1)
        }
        return state
    }

    private fun saveScans() {
        state = state.copy(available = scans.keys.toSet(),revision = state.revision + 1)
        storage.save(manifest,obj("scans" to JSONArray(scans.values.map { it.saved })))
    }
    private fun remove(ids:List<String>) {
        if (ids.isEmpty()) return
        for (id in ids) {
            storage.write("$directory\n$id",null)
            scans.remove(id)
        }
        saveScans()
    }
    private fun commit(index:ManualIndex):ManualState {
        storage.save(library,index.snapshot)
        state = state.copy(index = index,revision = state.revision + 1)
        remove(scans.keys.filter { !index.page(it).flag("scan") })
        return state
    }

    @Synchronized fun replace(bundle:Record,model:String,title:String):ManualState =
        commit(load().index.accept(bundle,model,title))

    @Synchronized fun forget(page:String):ManualState {
        val current = load()
        if (!current.index.byID.containsKey(page)) return current
        return commit(current.index.removing(page))
    }

    @Synchronized fun install(id:String,png:ByteArray,protected:Set<String>):ManualState {
        val index = load().index
        if (scans.containsKey(id) || !index.page(id).flag("scan") || png.size < 45 ||
            !png.copyOfRange(0,8).contentEquals(byteArrayOf(-119,80,78,71,13,10,26,10)) ||
            !png.copyOfRange(png.size-8,png.size).contentEquals(byteArrayOf(73,69,78,68,-82,66,96,-126))) return state
        val keep = protected.flatMap { index.model(it).strings("ids") }.toSet()
        val evict = scanEvictions(scans.values,png.size,keep,limit) ?: return state
        remove(evict)
        val file = "$directory\n$id"
        storage.write(file,png)
        scans[id] = Scan(id,png.size,Instant.now().epochSecond)
        try { saveScans() }
        catch (e:Exception) {
            scans.remove(id)
            state = state.copy(available = scans.keys.toSet())
            runCatching { storage.write(file,null) }
            throw e
        }
        return state
    }
    @Synchronized fun read(id:String):ByteArray? {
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
