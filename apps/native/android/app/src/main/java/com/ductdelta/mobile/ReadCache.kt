package com.ductdelta.mobile

import java.time.Instant
import java.util.concurrent.CancellationException
import org.json.JSONArray

/**
 * The current assignment, equipment and list memberships commit atomically. Logs and reports live
 * in separate files with links to their owner job.
 */
class ReadCache(private val storage: Storage, private val root: String, private val user: String) {
    private var directory = FieldDirectory()
    private var opened = false
    private var closed = false
    private var clock = 0L
    private var barrier = 0L

    private data class Write(val committed: Long, val authorized: Long)

    private val writes = mutableMapOf<String, Write>()
    private val refusedPages = mutableMapOf<String, Long>()
    private val refusedTerms = mutableMapOf<String, MutableSet<String>>()
    private var pending: String? = null
    private val catalog = "$root\ndirectory"
    private val marker = "$root\ncleanup"

    @Synchronized
    fun close() {
        closed = true
    }

    @Synchronized fun begin() = ++clock

    @Synchronized fun pageRefusal(id: String): Long = refusedPages[id] ?: 0L

    private fun checkTicket(ticket: Long) {
        if (ticket < barrier)
            throw ServiceError(409, "Access changed while loading. Refresh to check again.")
    }

    // Uncached replies must still respect invalidation through the journal write.
    @Synchronized
    fun withCurrentAccess(ticket: Long, action: () -> Unit) {
        if (closed) throw CancellationException()
        checkTicket(ticket)
        action()
    }

    // Commit order protects same-version data. Access follows request starts
    // or a direct local receipt. Rewriting a saved list grants no new access.
    private fun written(path: String, start: Long?) {
        val authorized = maxOf(writes[path]?.authorized ?: 0L, start ?: 0L)
        writes[path] = Write(begin(), authorized)
    }

    private fun canConfirm(row: Record) =
        !row.flag("refused") && !row.flag("saved") && !row.flag("pending")

    // An overlapping read can confirm access to the retained revision. Keep
    // its commit time so the next read can still update same-version details.
    private fun confirm(path: String, row: Record, old: Record?, ticket: Long?) {
        val prior = writes[path] ?: return
        if (
            ticket == null ||
                old == null ||
                prior.authorized >= ticket ||
                ticket >= prior.committed ||
                row.id != old.id ||
                row.int("version") <= 0 ||
                row.int("version") != old.int("version") ||
                !canConfirm(row) ||
                !canConfirm(old)
        )
            return
        val fields =
            if (path.startsWith("/jobs/")) listOf("tenant_id", "asset_id", "assigned_to", "status")
            else listOf("tenant_id", "asset_id", "job_id", "session_id")
        if (fields.all { row.str(it) == old.str(it) })
            writes[path] = prior.copy(authorized = ticket)
    }

    private fun file(path: String) =
        if (helpVisit(path) == null) "$root\nrecords\n$path" else "$root\nreplies\n$path"

    private fun check() {
        if (closed) throw CancellationException()
        if (!opened) {
            // Retire previews saved by earlier development builds only.
            storage.clear("$root\nphotos")
            storage.clear("$root\nimages")
            directory = FieldDirectory(storage.record(catalog))
            pending = storage.record(marker).str("path").ifEmpty { null }
            opened = true
        }
        pending?.let(::purge)
    }

    private fun commit(next: FieldDirectory) {
        storage.save(catalog, next.snapshot)
        directory = next
    }

    // Failed cleanup is retried before reading again, even after process death.
    @Synchronized
    fun invalidate(request: String, ticket: Long) {
        check()
        val filter = ReadFilter(request)
        val path = filter.key
        if (path.startsWith("/library/pages/")) {
            refusedPages[path.removePrefix("/library/pages/")] = begin()
            return
        }
        if (filter.path == "/jobs" && filter.term.isNotEmpty()) {
            // A job query is scoped to its words. Refusing site or unit
            // directory access covers every term in that picker.
            barrier = begin()
            refusedTerms.getOrPut(path) { mutableSetOf() }.add(filter.term.lowercase())
            return
        }
        if ((writes[path]?.authorized ?: 0L) > ticket) return
        if (path.startsWith("/help")) {
            storage.clear("$root\nreplies")
            return
        }
        if (!filter.directory && helpVisit(path) == null && !isRecord(path)) return
        barrier = begin()
        pending = path
        purge(path)
    }

    private fun purge(path: String) {
        storage.save(marker, obj("path" to path))
        val next = FieldDirectory(directory.snapshot)
        val keys = mutableSetOf(path)
        if (path.startsWith("/jobs/") && isRecord(path)) {
            val job = path.removePrefix("/jobs/")
            keys.addAll(next.parents.filterValues { it == job }.keys)
            for ((key, list) in next.lists) if (job in list.strings("ids")) {
                next.lists[key] = list.adding(obj("ids" to JSONArray(list.strings("ids") - job)))
            }
            for ((key, asset) in next.items) if (
                key.startsWith("/assets/") && asset.has("history")
            ) {
                next.items[key] =
                    asset.adding(
                        obj(
                            "history" to
                                JSONArray(asset.rows("history").filter { it.str("job_id") != job })
                        )
                    )
            }
        }
        for (key in keys) {
            next.blocked.add(key)
            next.items.remove(key)
            next.parents.remove(key)
            next.lists.keys.removeAll { it.startsWith("$key|") }
            storage.write(file(key), null)
            if (key.startsWith("/sessions/") && isRecord(key)) {
                storage.clear("$root\nphotos\n" + key.removePrefix("/sessions/"))
                storage.write(file("$key/help"), null)
            }
            if (key.startsWith("/assets/") && isRecord(key)) {
                storage.write("$root\nimages\nplate-" + key.removePrefix("/assets/"), null)
            }
        }
        // Older reply-only entries have no parent job link.
        if (path.startsWith("/jobs/") || path.startsWith("/sessions/"))
            storage.clear("$root\nreplies")
        commit(next)
        storage.write(marker, null)
        pending = null
    }

    private fun isRecord(path: String): Boolean {
        val parts = path.split('/')
        return parts.size == 3 &&
            parts[1] in listOf("jobs", "assets", "sites", "sessions", "fix-records")
    }

    @Synchronized
    fun checkPreview(image: EvidenceImage, ticket: Long) {
        check()
        if (ticket < barrier || image.parent in directory.blocked)
            throw ServiceError(403, refusal(403, obj()))
    }

    private fun refused(filter: ReadFilter) =
        filter.key in directory.blocked ||
            refusedTerms[filter.key]?.contains(filter.term.lowercase()) == true

    // Back keeps the visible IDs in page order, with current contents and access.
    @Synchronized
    fun restored(request: String, previous: Record, ticket: Long? = null): Record {
        check()
        val filter = ReadFilter(request)
        if (filter.path == "/library/search") {
            // Only a search started after a refusal can supply a fresh match.
            if (ticket == null && previous.length() == 0) return obj()
            val start = ticket ?: previous.optLong("_search_ticket")
            val result = previous.adding(obj("_search_ticket" to start))
            for (key in listOf("hits", "parts", "fault_codes")) if (previous.has(key)) {
                result.put(
                    key,
                    JSONArray(
                        previous.rows(key).filter { item ->
                            val page = item.str("page_id").ifEmpty { item.id }
                            (refusedPages[page] ?: 0L) <= start
                        }
                    ),
                )
            }
            return result
        }
        if (filter.path == "/equipment-models") return previous
        if (!filter.directory || !previous.has("items")) return obj()
        if (refused(filter)) return obj("items" to JSONArray())
        val seen = mutableSetOf<String>()
        val rows =
            previous.rows("items").mapNotNull { item ->
                if (item.id.isEmpty() || !seen.add(item.id)) return@mapNotNull null
                val row = directory.current(filter.path + "/" + item.id)
                row.takeIf {
                    it.id == item.id &&
                        (filter.path != "/jobs" || filter.allows(it, user)) &&
                        matchesFieldRecord(it, filter.term)
                }
            }
        return previous.adding(obj("items" to JSONArray(rows))).also { it.remove("ids") }
    }

    @Synchronized
    fun queueAssignments(ids: Set<String>, profile: Record): Map<String, String> {
        check()
        return directory.queueAssignments(ids, profile)
    }

    @Synchronized
    fun reportContext(jobID: String): Pair<Record, Set<String>>? {
        check()
        val job = directory.items["/jobs/" + jobID] ?: obj()
        return job to directory.blocked.toSet()
    }

    @Synchronized
    fun read(request: String): Record {
        check()
        val filter = ReadFilter(request)
        val path = filter.path
        if (refused(filter)) return obj()
        if (filter.directory) return directory.results(filter, user)
        if (directory.items.containsKey(path)) return directory.current(path)
        if (helpVisit(path) != null || isRecord(path)) {
            val row = storage.record(file(path))
            if (path.startsWith("/sessions/") && isRecord(path))
                return keepingSteps(
                    row,
                    directory.current("/jobs/" + row.str("job_id")).obj("session"),
                )
            return row
        }
        return obj()
    }

    @Synchronized
    fun write(request: String, response: Record, ticket: Long? = null): Record {
        check()
        val filter = ReadFilter(request)
        val path = filter.path
        val start = ticket ?: begin()
        checkTicket(start)
        val now = Instant.now().toString()
        val next = FieldDirectory(directory.snapshot)
        val touched = mutableListOf<String>()
        if (ticket != null) next.blocked.remove(filter.key) else if (refused(filter)) return obj()
        if (filter.directory) {
            val rows = response.rows("items")
            if (response.optJSONArray("items")?.length() != rows.size)
                throw ServiceError(0, "The list could not be read.")
            val locations = PageLocations()
            val ids = mutableListOf<String>()
            val seen = mutableSetOf<String>()
            val retained = mutableListOf<Pair<String, Record>>()
            val confirmJobs = ticket != null && path == "/jobs" && canConfirm(response)
            for (raw in rows) {
                if (raw.id.isEmpty() || !seen.add(raw.id))
                    throw ServiceError(0, "Check this list and try again.")
                val key = path + "/" + raw.id
                if (key in next.blocked) continue
                val item = if (path == "/jobs") checkedJob(raw) else raw
                locations.check(if (path == "/assets") item else item.obj("asset"))
                if (upsert(next, key, item, start, now)) touched.add(key)
                else if (confirmJobs && filter.allows(item, user)) retained.add(key to item)
                if (path != "/jobs" || filter.allows(next.current(key), user)) ids.add(raw.id)
            }
            if (path == "/jobs" && filter.term.isEmpty() && filter.view.isNotEmpty()) {
                next.lists[filter.pageKey] =
                    obj(
                        "ids" to JSONArray(ids),
                        "next_cursor" to response.str("next_cursor"),
                        "_saved_at" to
                            if (ticket == null) response.str("_saved_at").ifEmpty { now } else now,
                    )
            }
            // A detail read or a sibling on this page can supersede a matching
            // site or job. Check the final visible fields, retaining the cursor.
            val normalized =
                ids.map { next.current("$path/$it") }
                    .filter { it.length() > 0 && matchesFieldRecord(it, filter.term) }
            next.trimDirectory()
            commit(next)
            if (ticket != null) {
                refusedTerms[filter.key]?.remove(filter.term.lowercase())
                if (filter.term.isEmpty() || path != "/jobs") written(filter.key, ticket)
                for ((key, item) in retained) confirm(key, item, next.items[key], ticket)
            }
            for (key in touched) written(key, ticket)
            return response.adding(obj("items" to JSONArray(normalized), "_saved_at" to now))
        }
        helpVisit(path)?.let { visit ->
            if ("/sessions/$visit" in next.blocked) return obj()
            storage.save(file(path), response)
            if (path in directory.blocked) commit(next)
            written(path, start)
            return response
        }
        if (!isRecord(path)) return response
        if (response.id != path.substringAfterLast('/'))
            throw ServiceError(0, "This record does not match the requested visit.")
        if (
            path.startsWith("/jobs/") || path.startsWith("/assets/") || path.startsWith("/sites/")
        ) {
            val item = if (path.startsWith("/jobs/")) checkedJob(response) else response
            val used = upsert(next, path, item, start, now)
            next.trimDirectory()
            commit(next)
            if (used) written(path, start)
            else if (path.startsWith("/jobs/")) confirm(path, item, next.items[path], ticket)
            return next.current(path)
        }
        val job = response.str("job_id")
        if (
            job.isEmpty() ||
                "/jobs/$job" in next.blocked ||
                next.parents.getOrDefault(path, job) != job
        )
            throw ServiceError(403, "Check access to this work order.")
        val old = storage.record(file(path))
        val resolved =
            if (path.startsWith("/sessions/"))
                keepingSteps(mergeVisit(old, response), next.current("/jobs/$job").obj("session"))
            else if (
                old.int("version") > response.int("version") ||
                    (writes[path]?.committed ?: 0L) > start &&
                        old.int("version") == response.int("version")
            ) {
                confirm(path, response, old, ticket)
                return old
            } else response
        val saved = resolved.adding(obj("_saved_at" to now))
        if (next.parents[path] == null || path in directory.blocked) {
            next.parents[path] = job
            commit(next)
        }
        storage.save(file(path), saved)
        written(path, start)
        return saved
    }

    private fun upsert(
        next: FieldDirectory,
        key: String,
        row: Record,
        started: Long,
        now: String,
    ): Boolean {
        val old = next.items[key] ?: obj()
        val same = old.int("version") == row.int("version")
        if (
            old.int("version") > row.int("version") ||
                same && (writes[key]?.committed ?: 0L) > started
        )
            return false
        val item = row.adding(obj("_saved_at" to now))
        if (key.startsWith("/jobs/")) {
            if (
                same &&
                    old.str("status") in listOf("closed", "cancelled") &&
                    old.str("status") != row.str("status")
            )
                return false
            if (same && !row.has("asset") && old.str("asset_id") == row.str("asset_id")) {
                for (name in listOf("asset", "fix_record_ids", "fix_record_id", "assignee")) if (
                    !row.has(name)
                )
                    item.put(name, old.opt(name))
            }
            preserveDiagnosisHistory(item, old)
            next.rememberUnit(item.obj("asset"))
            next.remember(key, item)
        } else if (key.startsWith("/assets/")) next.rememberUnit(item) else next.remember(key, item)
        return true
    }
}
