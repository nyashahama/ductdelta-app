package com.ductdelta.mobile

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray

/**
 * Only the foreground controller mutates the workspace. A response must still belong to the current
 * login before it can affect the UI or durable state.
 */
class Workspace(
    val origin: String,
    private val api: Transport,
    private val storage: Storage,
    private val earlier: EarlierSource? = null,
) {
    private var retiring = obj()
    private var checkedEarlier by mutableStateOf(false)
    var unscopedEarlier by mutableStateOf(false)
        private set

    val earlierClear
        get() =
            earlier == null ||
                checkedEarlier && previous == null && moveProblem.isEmpty() && !unscopedEarlier

    var previous by mutableStateOf<EarlierWork?>(null)
        private set

    var moveProblem by mutableStateOf("")
        private set

    var profile by mutableStateOf(obj())
        private set

    private var holds by mutableStateOf(emptySet<String>())
    var queue by mutableStateOf(emptyList<Record>())
        private set

    var drafts by mutableStateOf(obj())
        private set

    var offline by mutableStateOf(false)
        private set

    var updateWork by mutableStateOf<UpdateWork?>(null)
        private set

    var updateRequired by mutableStateOf(false)
        private set

    private var replay = ReplaySchedule()
    private var checkingConnection = false
    private var accountRead = 0L
    var lastSync by mutableStateOf("")
        private set

    fun retryIn(): Int = replay.retryIn(System.currentTimeMillis())

    val replayDue: Boolean
        get() {
            val now = System.currentTimeMillis()
            if (
                syncLock.isLocked ||
                    !signedIn ||
                    updateRequired ||
                    !replay.mayStart(now) ||
                    queue.isEmpty()
            )
                return false
            val waiting = sendable(queue)
            return waiting.isNotEmpty() &&
                (replay.isDue(now) || waiting.any { it.str("path").endsWith("/abandon") })
        }

    val canPoll
        get() = !syncLock.isLocked && !updateRequired && replay.mayStart(System.currentTimeMillis())

    private var reads: ReadCache? = null
    var manuals by mutableStateOf(ManualShelf())
        private set

    var epoch = 0L
        private set

    private val syncLock = Mutex()
    private val scope
        get() = profileScope(origin, profile)

    private val work
        get() = "$scope\nwork"

    private val cache
        get() = "$scope\ncache"

    private val token
        get() = profile.str("token")

    val signedIn
        get() = token.isNotEmpty()

    var beforeExpiry: (() -> Unit)? = null
    private var pendingCleanup = ""
    val cleanupRequired
        get() = pendingCleanup.isNotEmpty()

    var serverChanged by mutableStateOf(false)
        private set

    // Storage hashes path components. Keep only random installation-local
    // labels in the index so a signed-out launch never needs to open a journal
    // or retrieve an earlier account or server address.
    private fun recoveryLabel(key: String): String {
        val saved = storage.record(key).id
        if (saved.isNotEmpty()) return saved
        val label = java.util.UUID.randomUUID().toString()
        storage.save(key, obj("id" to label))
        return label
    }

    private fun otherServerWork(): Boolean {
        val index = storage.record("pendingServers")
        if (index.length() > 0) {
            val here = storage.record("serverLabel\n$origin").id
            if (index.keys().asSequence().any { index.str(it) != here }) return true
        }
        return runCatching { earlier?.hasOtherServerWork(origin) }.getOrNull() == true
    }

    // The cleanup marker already names the original scope. Rebuild its
    // entry before clearing anything, including when retrying after a crash.
    private fun updateRecovery(directory: String): Boolean {
        val owner = directory.substringBefore('\n')
        val issuer = owner.substringBefore('|')
        val retaining = directory == "$owner\ncache"
        val state = if (retaining) storage.record("$owner\nwork") else obj()
        val key = "$owner\nrecoveryLabel"
        val index = storage.record("pendingServers")
        if (state.rows("queue").isNotEmpty() || state.obj("drafts").length() != 0) {
            index.put(recoveryLabel(key), recoveryLabel("serverLabel\n$issuer"))
            storage.save("pendingServers", index)
        } else if (index.length() != 0) {
            val label = storage.record(key).id
            if (index.remove(label) != null) storage.save("pendingServers", index)
        }
        if (issuer != origin) storage.write("proof", null)
        return retaining && issuer.isNotEmpty() && issuer != origin
    }

    private fun clearAccount(directory: String) {
        if (directory.isEmpty()) return
        pendingCleanup = directory
        val marker = obj("cleanup" to directory)
        try {
            storage.save("credentials", marker)
        } catch (_: Exception) {
            try {
                storage.save("credentials", marker)
            } catch (_: Exception) {
                try {
                    storage.save("removal", marker)
                } catch (failure: Exception) {
                    runCatching { storage.write("credentials", null) }
                    throw failure
                }
            }
        }
        val changed = updateRecovery(directory)
        storage.clear(directory)
        storage.write("credentials", null)
        storage.write("removal", null)
        pendingCleanup = ""
        serverChanged =
            changed || runCatching { earlier?.hasOtherServerWork(origin) }.getOrNull() == true
    }

    fun restore() {
        val backup = storage.record("removal").str("cleanup")
        if (cleanupRequired || backup.isNotEmpty()) {
            clearAccount(pendingCleanup.ifEmpty { backup })
            return
        }
        val saved = storage.record("credentials")
        if (saved.has("cleanup")) {
            clearAccount(saved.str("cleanup"))
            return
        }
        if (saved.length() == 0) {
            serverChanged = otherServerWork()
            return
        }
        if (!validSession(origin, saved)) {
            val issuer = saved.str("origin").ifEmpty { origin }
            val old = runCatching { profileScope(issuer, saved) }.getOrNull()
            if (old != null) {
                clearAccount("$old\ncache")
            } else {
                if (issuer != origin) storage.write("proof", null)
                storage.write("credentials", null)
                serverChanged = issuer != origin
            }
            return
        }
        activate(saved)
    }

    private fun activate(account: Record) {
        val state = storage.record(profileScope(origin, account) + "\nwork")
        storage.save("credentials", account)
        serverChanged = false
        epoch++
        replay = ReplaySchedule(state.optLong("retry_at_ms", 0), state.optLong("retry_at", 0))
        lastSync = state.str("last_sync")
        queue = state.rows("queue")
        holds = state.strings("safety_holds").toSet()
        drafts = state.obj("drafts")
        retiring = state.obj("retiring")
        previous = null
        moveProblem = ""
        checkedEarlier = retiring.length() == 0 && earlier?.confirmedAbsent == true
        unscopedEarlier = false
        manuals.close()
        profile = account
        reads?.close()
        reads = ReadCache(storage, cache, account.obj("user").id)
        manuals = ManualShelf(ManualStore(storage, "$cache\nlibrary"))
        updateRequired = account.str("retired_version") == BuildConfig.VERSION_NAME
        updateWork = if (updateRequired) verifiedUpdateWork(state, queue, drafts) else null
        offline = false
    }

    private fun end(discard: Boolean) {
        if (!signedIn) return
        if (!discard) beforeExpiry?.invoke()
        val directory = if (discard) scope else cache
        epoch++
        manuals.close()
        reads?.close()
        reads = null
        manuals = ManualShelf()
        profile = obj()
        updateRequired = false
        updateWork = null
        replay.reset()
        lastSync = ""
        queue = emptyList()
        holds = emptySet()
        drafts = obj()
        previous = null
        retiring = obj()
        moveProblem = ""
        checkedEarlier = false
        unscopedEarlier = false
        offline = false
        clearAccount(directory)
    }

    fun expireIfNeeded() {
        if (signedIn && !validSession(origin, profile)) end(false)
    }

    suspend fun signOut(): Boolean {
        val previous = token
        try {
            end(true)
        } catch (failure: Exception) {
            runCatching { sendWithRetry(epoch, "/auth/sign-out", "POST", previous, null, "", 0) }
            throw failure
        }
        return try {
            sendWithRetry(epoch, "/auth/sign-out", "POST", previous, null, "", 0)
            true
        } catch (issue: ServiceError) {
            issue.status == 401
        } catch (_: IOException) {
            false
        }
    }

    suspend fun authenticate(email: String, code: String = "") {
        if (cleanupRequired) throw ServiceError(0, AccountStrings.previous)
        val proof = storage.record("proof")
        val body = obj("email" to email)
        if (
            proof.str("origin") == origin &&
                proof.str("email") == email &&
                proof.str("device_proof").isNotBlank()
        )
            body.put("device_proof", proof.str("device_proof"))
        if (code.isEmpty()) {
            request("/auth/email/start", "POST", body, anonymous = true)
            return
        }
        body.put("client", "mobile").put("code", code)
        val account =
            request("/auth/email/verify", "POST", body, anonymous = true).put("origin", origin)
        if (!validSession(origin, account) || !account.obj("user").str("email").equals(email, true))
            throw ServiceError(401, AccountStrings.unconfirmed)
        storage.save(
            "proof",
            obj("origin" to origin, "email" to email, "device_proof" to account.str("device_proof")),
        )
        account.remove("device_proof")
        activate(account)
    }

    suspend fun request(
        path: String,
        method: String = "GET",
        body: Record? = null,
        key: String = "",
        version: Int = 0,
        anonymous: Boolean = false,
        readCurrent: (() -> Boolean)? = null,
    ): Record {
        if (updateRequired && path != "/me") throw ServiceError(426, refusal(426, obj()))
        if (!anonymous) {
            expireIfNeeded()
            if (!signedIn) throw ServiceError(401, refusal(401, obj()))
        }
        val session = epoch
        val started = reads?.begin() ?: 0L
        try {
            val data =
                sendWithRetry(
                    session,
                    path,
                    method,
                    if (anonymous) "" else token,
                    body,
                    key,
                    version,
                )
            if (epoch != session) throw CancellationException()
            if (readCurrent?.invoke() != false) offline = false
            return data
        } catch (error: ServiceError) {
            if (epoch != session) throw CancellationException()
            if (readCurrent?.invoke() != false) offline = false
            if (error.status == 401 && !anonymous) end(false)
            if (error.status == 426) requireUpdate()
            if (error.status in listOf(403, 404, 410) && signedIn && method == "GET") {
                val access = reads
                withContext(Dispatchers.IO + kotlinx.coroutines.NonCancellable) {
                    access?.invalidate(path, started)
                }
            }
            throw error
        } catch (error: IOException) {
            if (epoch != session) throw CancellationException()
            if (readCurrent?.invoke() != false) offline = true
            throw error
        }
    }

    private fun requireUpdate() {
        epoch++
        updateRequired = true
        updateWork = null
        if (signedIn) {
            updateWork =
                runCatching { verifiedUpdateWork(storage.record(work), queue, drafts) }.getOrNull()
            profile = profile.adding(obj("retired_version" to BuildConfig.VERSION_NAME))
            storage.save("credentials", profile)
        }
    }

    private suspend fun sendWithRetry(
        session: Long,
        path: String,
        method: String,
        bearer: String,
        body: Record?,
        key: String,
        version: Int,
    ): Record {
        val replayable =
            method == "GET" ||
                path == "/auth/sign-out" ||
                path == "/sessions" ||
                (path == "/uploads" && !syncLock.isLocked) ||
                (method == "PATCH" && key.isNotEmpty())
        var attempt = 0
        while (true) {
            currentCoroutineContext().ensureActive()
            if (session != epoch) throw CancellationException()
            try {
                return api.send(path, method, bearer, body, key, version)
            } catch (error: ServiceError) {
                if (!replayable || attempt >= 2 || error.status != 429 || error.retryAfter != 1)
                    throw error
                delay(1000L * ++attempt)
                expireIfNeeded()
            }
        }
    }

    // A visible screen owns the subscription. A stream message never supplies a
    // check directly. Auth, ordering and safety are re-evaluated on every GET.
    suspend fun observeVisit(
        id: String,
        job: String,
        initial: Record?,
        progress: (String) -> Unit,
        update: (Record) -> Unit,
    ) {
        val session = epoch
        var delayMs = 1000L
        var snapshot = initial
        while (signedIn && !updateRequired && session == epoch) {
            currentCoroutineContext().ensureActive()
            if (snapshot != null) {
                val view = displayVisit(snapshot)
                if (view.id != id || view.str("job_id") != job) return
                update(snapshot)
                if (!awaitingCheck(view) || offline) return
                val cursor = snapshot.rows("events").maxOfOrNull { it.int("seq") } ?: return
                val ticket = reads?.begin() ?: 0L
                try {
                    api.follow(id, cursor, token) { stage -> if (session == epoch) progress(stage) }
                } catch (e: ServiceError) {
                    if (session != epoch) throw CancellationException()
                    when (e.status) {
                        401 -> {
                            end(false)
                            throw e
                        }
                        426 -> {
                            requireUpdate()
                            throw e
                        }
                        403,
                        404,
                        410 -> {
                            val access = reads
                            withContext(Dispatchers.IO + kotlinx.coroutines.NonCancellable) {
                                access?.invalidate("/sessions/$id", ticket)
                            }
                            throw e
                        }
                        else -> delay(delayMs)
                    }
                } catch (_: IOException) {
                    delay(delayMs)
                }
                currentCoroutineContext().ensureActive()
                if (session != epoch || !signedIn || updateRequired) return
            }
            val previous = snapshot
            snapshot = get("/sessions/$id")
            currentCoroutineContext().ensureActive()
            if (
                previous != null &&
                    snapshot.rows("events").lastOrNull()?.int("seq") ==
                        previous.rows("events").lastOrNull()?.int("seq")
            ) {
                delay(delayMs)
                delayMs = minOf(15000L, delayMs * 2)
            } else delayMs = 1000L
        }
    }

    // A tap or a newer account check can supersede a scheduled read.
    // Never ignore a revocation for the same login.
    suspend fun refreshAccount(current: () -> Boolean = { true }) {
        val ticket = ++accountRead
        val accept = { accountRead == ticket && current() }
        val latest = request("/me", readCurrent = accept)
        if (
            runCatching { profileScope(origin, latest) }.getOrNull() != scope ||
                latest.obj("user").str("role") != profile.obj("user").str("role")
        ) {
            end(false)
            throw ServiceError(401, refusal(401, obj()))
        }
        val updated = profile.adding(latest)
        if (!validSession(origin, updated)) {
            end(false)
            throw ServiceError(401, refusal(401, obj()))
        }
        if (!accept()) throw CancellationException()
        updated.remove("retired_version")
        storage.save("credentials", updated)
        profile = updated
        updateRequired = false
        updateWork = null
        checkEarlier()
    }

    suspend fun pollAccount(current: () -> Boolean): Boolean {
        if (!signedIn || !canPoll || checkingConnection || !current()) return false
        if (!offline && sendable(queue).isEmpty()) return false
        checkingConnection = true
        val login = epoch
        try {
            refreshAccount(current)
            if (login != epoch || !canPoll || !current()) return false
            sync(interrupt = false)
            return login == epoch && !updateRequired && current()
        } finally {
            checkingConnection = false
        }
    }

    private val owner
        get() = earlierOwner(origin, profile.obj("user").id)

    // A retry checks the old database without sending native changes.
    suspend fun retryEarlier() {
        if (!signedIn || updateRequired) throw ServiceError(0, earlierFailure)
        checkedEarlier = false
        refreshAccount()
    }

    // The work file is the journal. A crash after commit resumes cleanup only.
    private suspend fun checkEarlier() {
        if (earlier == null || checkedEarlier) return
        val session = epoch
        val account = owner
        try {
            if (retiring.length() != 0) {
                check(retiring.str("owner") == account)
                val work = EarlierWork(retiring.rows("rows"), retiring.rows("notes"), account)
                withContext(Dispatchers.IO) { earlier.finish(account, work) }
                if (session != epoch) throw CancellationException()
                val receipt = retiring
                retiring = obj()
                try {
                    persist(queue, drafts)
                } catch (e: Exception) {
                    retiring = receipt
                    throw e
                }
            }
            val userID = profile.obj("user").id
            val work = withContext(Dispatchers.IO) { earlier.read(account) }
            if (session != epoch) throw CancellationException()
            check(work.owner == account)
            // Keep the stop active during review, without moving or sending any mutation.
            val stopped =
                work.changes.mapNotNull { row ->
                    val visit = row.str("resource_id")
                    val body = row.obj("body")
                    visit.takeIf {
                        row.str("path") == "/v1/sessions/$visit/events" &&
                            body.str("kind") in listOf("skip", "feedback") &&
                            safetyStop(body)
                    }
                }
            if (stopped.isNotEmpty()) {
                holds = holds + stopped
                persist(queue, drafts)
            }
            val older = withContext(Dispatchers.IO) { earlier.hasUnscopedWork(userID) }
            if (session != epoch) throw CancellationException()
            unscopedEarlier = older
            previous = work.takeUnless { it.isEmpty }
            checkedEarlier = true
            moveProblem = ""
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            if (session != epoch) throw CancellationException()
            previous = null
            moveProblem = if (retiring.length() == 0) earlierFailure else SyncStrings.moved
        }
    }

    suspend fun moveEarlier() {
        expireIfNeeded()
        val old = previous ?: throw ServiceError(0, earlierFailure)
        check(
            earlier != null &&
                signedIn &&
                !updateRequired &&
                old.owner == owner &&
                !syncLock.isLocked
        )
        val session = epoch
        val directory = scope
        val saved = mutableListOf<String>()
        val changes = old.changes.toMutableList()
        check(changes.none { row -> queue.any { it.id == row.id } })
        try {
            for ((index, row) in changes.withIndex()) {
                val file = old.files[row.id] ?: continue
                val data = withContext(Dispatchers.IO) { earlier.bytes(file) }
                if (session != epoch) throw CancellationException()
                if (data != null) {
                    val path = "$directory\nfiles\n" + row.id
                    storage.write(path, data)
                    saved.add(path)
                } else if (captureKey(row).isEmpty()) {
                    changes[index] = row.adding(obj("error" to SyncStrings.earlierMissing))
                }
            }
            expireIfNeeded()
            check(
                session == epoch &&
                    !syncLock.isLocked &&
                    changes.none { row -> queue.any { it.id == row.id } }
            )
            retiring =
                obj(
                    "owner" to old.owner,
                    "rows" to JSONArray(old.rows),
                    "notes" to JSONArray(old.notes),
                )
            persist(changes + queue, old.mergeDrafts(drafts))
        } catch (e: Exception) {
            if (session == epoch) retiring = obj()
            for (path in saved) runCatching { storage.write(path, null) }
            throw e
        }
        previous = null
        checkedEarlier = false
        unscopedEarlier = false
        checkEarlier()
    }

    private fun persist(changes: List<Record>, proposed: Record) {
        val edits = newWorkDrafts(queue, changes, proposed)
        check(signedIn)
        val next =
            holds + changes.filter { safetyStop(it.obj("body")) }.map { it.str("resource_id") }
        storage.save(
            work,
            obj(
                "queue" to JSONArray(changes),
                "drafts" to edits,
                "retry_at_ms" to replay.serverUntilMs,
                "last_sync" to lastSync,
                "safety_holds" to JSONArray(next),
                "retiring" to retiring,
            ),
        )
        val removed = draftFiles(drafts) - draftFiles(edits)
        holds = next
        drafts = edits
        for (file in removed) runCatching { storage.write("$scope\nstaged\n$file", null) }
        queue = changes
    }

    // A verified receipt can report another phone's stop without its event.
    // Keep the hold in memory even if the journal fails, and retry the write
    // before publishing the receipt or removing the original mutation.
    internal fun rememberSafetyHold(session: String, card: Record) {
        if (session.isEmpty() || !card.flag("technician_stopped")) return
        holds = holds + session
        persist(queue, drafts)
    }

    // Removing an unsent mutation cannot make the disputed instruction safe again.
    fun displayVisit(record: Record, readOnly: Boolean = false): Record {
        val view = if (readOnly) record else sessionView(record, queue)
        if (record.id !in holds) return view
        val events = view.rows("events")
        if (events.none(::safetyStop)) {
            val hold =
                obj(
                    "kind" to "local_safety_stop",
                    "seq" to localSequence(events.lastOrNull()?.int("seq") ?: 0),
                    "payload" to obj("validation" to obj("technician_stopped" to true)),
                )
            return view.withVisitEvents(events + hold)
        }
        return view
    }

    internal fun movePlanRepair(source: String, target: String, fields: Record) {
        check(drafts.has(source) && !drafts.has(target))
        val edits = json(drafts.toString())
        edits.remove(source)
        edits.put(target, fields)
        persist(queue, edits)
    }

    fun saveDraft(name: String, fields: Record?) {
        val edits = json(drafts.toString())
        val saved = draftForSave(name, fields, drafts)
        if (saved == null) edits.remove(name) else edits.put(name, saved)
        persist(latestReadingDrafts(queue, editing = name), edits)
    }

    fun enqueue(changes: List<Record>, draft: String = "", retaining: Record? = null) {
        require(
            signedIn && (queue + changes).map { it.id }.toSet().size == queue.size + changes.size
        )
        val file = drafts.obj(draft).str("_plate")
        val asset = changes.firstOrNull { it.str("path") == "/v1/assets" && !it.has("blob") }
        if (file.isNotEmpty() && asset != null) {
            val bytes = stagedMedia(file) ?: throw ServiceError(0, SyncStrings.nameplateMissing)
            return enqueueWithCapture(changes, asset.id, bytes, "photo", draft, retaining)
        }
        val edits = json(drafts.toString())
        val source = Route.fromDraft(draft)
        if (source?.page != Page.READING) edits.put(draft, retaining)
        val pending =
            changes
                .map { queueReadingDraft(it, source, retaining, edits) }
                .map { bindEnding(it, source, edits) }
        persist(latestReadingDrafts(queue + pending), edits)
    }

    // Move only a reviewed refusal into a draft, in a single journal write.
    fun correction(id: String, expected: String = ""): CheckCorrection? {
        if (!signedIn || updateRequired || !validSession(origin, profile)) return null
        val row = queue.firstOrNull { it.id == id && refusedCheck(it) } ?: return null
        val target = conflictReview(row) ?: return null
        return runCatching {
                val visit =
                    if (target.session.isEmpty()) obj() else cached("/sessions/" + target.session)
                val job = target.job.ifEmpty { visit.str("job_id") }.ifEmpty { expected }
                if (job.isEmpty() || expected.isNotEmpty() && job != expected) return null
                checkCorrection(row, queue, profile.obj("user").id, cached("/jobs/" + job), visit)
            }
            .getOrNull()
    }

    fun corrections(job: String = "") =
        queue.mapNotNull { if (it.int("status") == 422) correction(it.id, job) else null }

    fun correct(review: CheckCorrection, generation: Long, result: String, check: String): Record {
        fun changed(): Nothing = throw ServiceError(0, SyncStrings.unsentChanged)
        if (!syncLock.tryLock()) changed()
        try {
            if (generation != epoch || correction(review.id, review.job) != review) changed()
            val job = cached("/jobs/" + review.job)
            val visit =
                if (review.session.isEmpty()) obj() else cached("/sessions/" + review.session)
            val row =
                correctedCheck(review, queue, profile.obj("user").id, job, visit, result, check)
                    ?: throw ServiceError(0, SyncStrings.chooseResult)
            persist(queue.map { if (it.id == review.id) row else it }, drafts)
            return row
        } finally {
            syncLock.unlock()
        }
    }

    fun reviewPlate(confirmation: UnitApproval): ByteArray? {
        val match = unitReplacement(confirmation.queue.resource) ?: return null
        if (!match.hasPhoto || match.approval != confirmation) return null
        return storage.read("$scope\nfiles\n" + match.creation.id)
    }

    // Save the new link and any draft together only after a live recheck.
    suspend fun replaceUnit(confirmation: UnitApproval): Record {
        fun changed(): Nothing = throw ServiceError(0, SyncStrings.jobChanged)
        val id = confirmation.queue.resource
        val context = currentCoroutineContext()
        fun reviewed(): UnitReplacement {
            expireIfNeeded()
            context.ensureActive()
            if (syncLock.isLocked || offline) changed()
            return unitReplacement(id)?.takeIf { it.approval == confirmation } ?: changed()
        }
        val shown = reviewed()
        val cache = reads ?: changed()
        val ticket = cache.begin()
        val path = "/assets/" + shown.existing.id
        val fresh = get(path, false)
        val verified = unitConflict(shown.creation, fresh) ?: changed()
        if (fresh.flag("saved") || !samePreview(shown.existing, verified)) changed()
        reviewed()
        val job = get("/jobs/$id", validating = { it.id == id })
        if (
            job.flag("saved") ||
                job.id != id ||
                job.int("version") != shown.target.version - 1 ||
                !assignedWork(job, profile.obj("user").id) ||
                !firstRepairHistory(job) ||
                job.str("asset_id").isNotEmpty() ||
                job.obj("asset").length() != 0
        )
            changed()
        val patch =
            change(id, "/jobs/$id", obj("asset_id" to verified.id), "PATCH", job.int("version"))
                .put("unit_preview", verified)
        cache.withCurrentAccess(ticket) {
            val review = reviewed()
            val cached = cache.read(path)
            if (
                cached.int("version") > verified.int("version") ||
                    cached.int("site_version") > verified.int("site_version") ||
                    !samePreview(review.existing, verified)
            )
                changed()
            val edits = json(drafts.toString())
            if (!review.earlierCopy) confirmation.draft?.let { edits.remove(it.key) }
            review.fields?.let { edits.put(review.target.draft, Record(it)) }
            val other = queue.filterNot { it.str("resource_id") == id }
            persist(other + patch, edits)
            if (review.hasPhoto)
                runCatching { storage.write("$scope\nfiles\n" + review.creation.id, null) }
        }
        return patch
    }

    suspend fun recoverChange(row: Record, generation: Long): Route {
        fun changed(): Nothing = throw ServiceError(0, SyncStrings.workChanged)
        fun checkCurrent() {
            expireIfNeeded()
            if (!signedIn || updateRequired || syncLock.isLocked || epoch != generation) changed()
        }
        checkCurrent()
        val review = conflictReview(row) ?: changed()
        if (!review.canRecover || queue.none { it.id == row.id }) changed()
        // A session read must remain valid while its job is loading.
        val access = reads ?: changed()
        val ticket = access.begin()
        suspend fun current(base: String, id: String): Record {
            if (id.isEmpty()) return obj()
            checkCurrent()
            if (!id.matches(Regex("[A-Za-z0-9_-]{1,100}"))) changed()
            val record = get(base + id, false)
            access.withCurrentAccess(ticket) {
                if (
                    record.id != id ||
                        record.flag("saved") ||
                        access.read(base + id).int("version") > record.int("version")
                )
                    changed()
            }
            return record
        }
        val visit = current("/sessions/", review.session)
        val report = current("/fix-records/", review.report)
        val jobID = review.job.ifEmpty { visit.str("job_id") }
        val job = current("/jobs/", jobID)
        checkCurrent()
        val plan =
            conflictDraft(row, queue, drafts, profile.obj("user").id, job, visit, report) {
                item,
                target ->
                editAccess(item, target)
            } ?: changed()
        val edits = json(drafts.toString())
        if (plan.removeDraft.isNotEmpty()) edits.remove(plan.removeDraft)
        edits.put(plan.route.draft, Record(plan.fields))
        access.withCurrentAccess(ticket) {
            persist(queue.filterNot { it.id in plan.removeIDs }, edits)
        }
        return plan.route
    }

    fun discardReport(id: String, generation: Long) {
        expireIfNeeded()
        if (
            generation != epoch ||
                !signedIn ||
                updateRequired ||
                syncLock.isLocked ||
                queue.none { it.id == id && repairConflict(it) != null }
        )
            throw ServiceError(0, SyncStrings.changed)
        persist(queue.filterNot { it.id == id }, drafts)
    }

    fun dismissCancellation(id: String, jobID: String) {
        expireIfNeeded()
        if (
            syncLock.isLocked ||
                !signedIn ||
                updateRequired ||
                queue.none { it.id == id && refusedCancellation(it, jobID) }
        )
            throw ServiceError(0, SyncStrings.changed)
        persist(queue.filterNot { it.id == id }, drafts)
    }

    fun discardRefusedEvent(review: RefusedEvent) {
        expireIfNeeded()
        val row = queue.singleOrNull { it.id == review.id }
        if (syncLock.isLocked || row == null || refusedEvent(row) != review)
            throw ServiceError(0, SyncStrings.changed)
        persist(review.remaining(queue), restoringReadings(listOf(row), json(drafts.toString())))
        if (row.has("blob")) storage.write("$scope\nfiles\n${row.id}", null)
    }

    fun discardHeldReport(review: QueueReview) {
        expireIfNeeded()
        if (
            syncLock.isLocked ||
                review.heldReport.isEmpty() ||
                queueReview(review.resource) != review ||
                queue.count { it.id == review.heldReport } != 1
        )
            throw ServiceError(0, SyncStrings.changed)
        persist(queue.filterNot { it.id == review.heldReport }, drafts)
    }

    fun discard(resource: String) {
        check(!syncLock.isLocked)
        val removed = queue.filter { it.str("resource_id") == resource }
        if (heldUnitReport(removed).isNotEmpty()) throw ServiceError(0, SyncStrings.checkRepair)
        val edits = restoringReadings(removed, discardingJobSite(removed, drafts))
        persist(queue - removed.toSet(), edits)
        removed.filter { it.has("blob") }.forEach { storage.write("$scope\nfiles\n${it.id}", null) }
    }

    fun retry(id: String, expected: QueueReview? = null, withoutPhoto: Boolean = false) {
        expireIfNeeded()
        val review = queue.firstOrNull { it.id == id }?.let { queueReview(it.str("resource_id")) }
        if (
            syncLock.isLocked ||
                id.isEmpty() ||
                review == null ||
                (expected != null && expected != review) ||
                review.retryID != id
        ) {
            if (expected == null && !withoutPhoto) return
            throw ServiceError(0, SyncStrings.changed)
        }
        val current = queue.first { it.id == id }
        var link = ""
        if (withoutPhoto) {
            val recovery = captureRecovery(current)
            if (
                expected == null ||
                    offline ||
                    recovery?.target != CaptureTarget.PLATE ||
                    recovery.link.isEmpty() ||
                    recovery.report != review.heldReport ||
                    capture(current) != null
            )
                throw ServiceError(0, SyncStrings.unitChanged)
            link = recovery.link
        } else if (current.has("capture_issue")) {
            if (offline) throw ServiceError(0, SyncStrings.reconnectUpload)
            if (capture(current)?.isNotEmpty() != true)
                throw ServiceError(0, SyncStrings.missingFile)
        }
        persist(
            queue.map {
                if (it.id !in review.releases && (!withoutPhoto || it.id != link)) return@map it
                val row = json(it.toString())
                if (withoutPhoto && it.id == id) {
                    row.obj("body").remove("nameplate_photo_key")
                    row.remove("blob")
                }
                if (withoutPhoto && it.id == link)
                    row.obj("unit_preview").remove("nameplate_photo_key")
                if (it.id in review.releases) {
                    row.remove("capture_issue")
                    row.remove("error")
                    row.remove("status")
                    row.remove("speech_after")
                }
                row
            },
            drafts,
        )
    }

    suspend fun savedDirectoryPage(path: String): Record {
        if (!ReadFilter(path).directory) throw CancellationException()
        return savedRead(path)
    }

    suspend fun detailPreview(route: Route): DetailPreview? {
        if (
            !signedIn ||
                updateRequired ||
                !validEditID(route.id) ||
                route.page !in listOf(Page.JOB, Page.REPORT, Page.VISIT, Page.LOG)
        )
            return null
        val row = savedRead(route.path)
        return previewFacts(route, row)
    }

    private suspend fun savedRead(path: String): Record {
        val generation = epoch
        val cache = reads ?: throw CancellationException()
        if (!signedIn || updateRequired) throw CancellationException()
        val ticket = cache.begin()
        val page = withContext(Dispatchers.IO) { cache.read(path) }
        expireIfNeeded()
        if (generation != epoch || !signedIn || updateRequired) throw CancellationException()
        cache.withCurrentAccess(ticket) {}
        return page
    }

    fun cached(path: String): Record = reads?.read(path) ?: obj()

    fun pageRefusal(id: String): Long = reads?.pageRefusal(id) ?: 0L

    fun queuedAssignments(): Map<String, String> {
        if (!signedIn || updateRequired || queue.isEmpty() || !validSession(origin, profile))
            return emptyMap()
        return runCatching {
                reads?.queueAssignments(queue.map { it.str("resource_id") }.toSet(), profile)
            }
            .getOrNull()
            .orEmpty()
    }

    fun reportContext(jobID: String) = runCatching { reads?.reportContext(jobID) }.getOrNull()

    fun restored(path: String, previous: Record): Record = reads?.restored(path, previous) ?: obj()

    fun store(path: String, data: Record) {
        val cache = reads ?: throw CancellationException()
        cache.write(path, data)
    }

    suspend fun get(
        path: String,
        save: Boolean = true,
        validating: ((Record) -> Boolean)? = null,
    ): Record = loadRecord(path, save, true, validating)

    suspend fun get(path: String, current: () -> Boolean, validating: (Record) -> Boolean): Record =
        loadRecord(path, true, true, validating, current)

    private suspend fun loadRecord(
        path: String,
        save: Boolean,
        recheck: Boolean,
        validating: ((Record) -> Boolean)?,
        current: (() -> Boolean)? = null,
    ): Record {
        if (current?.invoke() == false) throw CancellationException()
        val keep = save && cacheAllowed(path)
        val cache = reads ?: throw ServiceError(401, refusal(401, obj()))
        val generation = epoch
        val start = cache.begin()
        val filter = ReadFilter(path)
        val result =
            try {
                if (keep && filter.savedCursor) {
                    val copy = withContext(Dispatchers.IO) { cache.read(path) }
                    if (generation != epoch) throw CancellationException()
                    return copy
                }
                request(path, readCurrent = current)
            } catch (error: IOException) {
                if (current?.invoke() == false) throw CancellationException()
                val status = (error as? ServiceError)?.status ?: 0
                if (
                    keep &&
                        signedIn &&
                        !updateRequired &&
                        (offline || status >= 500 || status == 429)
                ) {
                    val copy = withContext(Dispatchers.IO) { cache.read(path) }
                    if (generation != epoch) throw CancellationException()
                    if (copy.length() > 0) return copy.adding(obj("saved" to true))
                }
                throw error
            }
        if (current?.invoke() == false) throw CancellationException()
        // Never install a mismatched response in the shared offline directory.
        if (validating?.invoke(result) == false) throw ServiceError(0, SyncStrings.mismatchedRecord)
        if (filter.path == "/library/search") return cache.restored(path, result, start)
        if (!keep) return result
        val visit = helpVisit(path)
        val copy = if (visit == null) result else helpCopy(result, visit, profile.obj("user").id)
        val saved = withContext(Dispatchers.IO) { cache.write(path, copy, start) }
        if (generation != epoch) throw CancellationException()
        if (recheck && visit == null && path.startsWith("/sessions/") && missingStep(saved))
            return loadRecord(path, save, false, validating, current)
        return if (visit == null) saved else result
    }

    // Private previews are memory-only. ManualShelf controls saved scans.
    suspend fun image(address: String): ByteArray {
        expireIfNeeded()
        val cache = reads ?: throw CancellationException()
        if (!signedIn || updateRequired) throw CancellationException()
        val session = epoch
        val start = cache.begin()
        val authorized = address.startsWith("/v1/")
        val image = EvidenceImage.parse(address)
        if (authorized && image == null && !address.startsWith("/v1/library/pages/"))
            throw ServiceError(0, CommonStrings.mediaAddress)
        var attempt = 0
        while (true) {
            currentCoroutineContext().ensureActive()
            expireIfNeeded()
            if (epoch != session || updateRequired) throw CancellationException()
            if (image != null) cache.checkPreview(image, start)
            try {
                val data = api.download(address, if (authorized) token else "")
                currentCoroutineContext().ensureActive()
                if (epoch != session || updateRequired) throw CancellationException()
                if (image != null) cache.checkPreview(image, start)
                return data
            } catch (issue: ServiceError) {
                if (epoch != session) throw CancellationException()
                if (authorized) {
                    if (issue.status == 401) end(false)
                    if (issue.status == 426) requireUpdate()
                    if (image != null && issue.status in listOf(403, 410))
                        withContext(Dispatchers.IO + kotlinx.coroutines.NonCancellable) {
                            cache.invalidate(image.parent, start)
                        }
                }
                if (issue.status != 429 || issue.retryAfter != 1 || attempt >= 2) throw issue
                delay(++attempt * 1000L)
            }
        }
    }

    suspend fun upload(bytes: ByteArray, kind: String): String {
        val mime = if (kind == "audio") "audio/mp4" else "image/jpeg"
        val start = epoch
        val slot =
            request(
                "/uploads",
                "POST",
                obj("kind" to kind, "content_type" to mime, "bytes" to bytes.size),
            )
        kotlinx.coroutines.currentCoroutineContext().ensureActive()
        api.upload(bytes, slot)
        kotlinx.coroutines.currentCoroutineContext().ensureActive()
        if (epoch != start) throw CancellationException()
        return slot.getString("key")
    }

    fun attach(
        session: String,
        bytes: ByteArray,
        kind: String,
        details: Record,
        draft: String = "",
        fields: Map<String, String> = emptyMap(),
    ): Record {
        val row = event(session, kind, details)
        val remaining = remainingVisitFields(fields, row)
        enqueueWithCapture(
            listOf(row),
            row.id,
            bytes,
            kind,
            draft,
            if (remaining.isEmpty()) null else Record(remaining),
        )
        return row
    }

    fun stageNameplate(
        draft: String,
        fields: Map<String, String>,
        bytes: ByteArray,
    ): Map<String, String> = stageMedia(draft, fields, bytes, "plate")

    fun stageMedia(
        draft: String,
        fields: Map<String, String>,
        bytes: ByteArray,
        key: String,
    ): Map<String, String> {
        require(
            signedIn &&
                !updateRequired &&
                draft.isNotEmpty() &&
                bytes.isNotEmpty() &&
                key in mediaFields
        )
        val id = uuid7()
        val reset = if (key == "issueAudio") listOf("pendingAudio", "transcript") else emptyList()
        val updated = fields - key - "_time$key" - reset.toSet() + ("_$key" to id)
        val file = "$scope\nstaged\n$id"
        storage.write(file, bytes)
        try {
            saveDraft(draft, Record(updated))
        } catch (e: Exception) {
            runCatching { storage.write(file, null) }
            throw e
        }
        return updated
    }

    fun stagedMedia(id: String): ByteArray? {
        if (
            !signedIn ||
                updateRequired ||
                runCatching { java.util.UUID.fromString(id) }.isFailure ||
                id !in draftFiles(drafts)
        )
            return null
        return storage.read("$scope\nstaged\n$id")
    }

    fun capture(row: Record): ByteArray? {
        if (!signedIn || updateRequired || !validSession(origin, profile)) return null
        val saved = queue.singleOrNull { it.id == row.id && it.has("blob") } ?: return null
        if (
            saved.has("existing_unit") ||
                (saved.has("capture_issue") || row.has("capture_issue")) &&
                    captureRecovery(row) == null
        )
            return null
        return storage.read("$scope\nfiles\n" + row.id)
    }

    // Looking at a local file never needs the network. Sending it again
    // requires a current assignment, including any intervening visit change.
    suspend fun retryCapture(review: QueueReview, withoutPhoto: Boolean = false) {
        val changed = ServiceError(0, SyncStrings.assignmentChanged)
        val cache = reads ?: throw changed
        val row = queue.singleOrNull { it.id == review.retryID } ?: throw changed
        val recovery = captureRecovery(row) ?: throw changed
        if (offline || queueReview(review.resource) != review || !recovery.canRetry) throw changed
        val start = cache.begin()
        val visit = "/sessions/" + review.resource
        val job =
            if (recovery.target == CaptureTarget.PLATE) review.resource
            else cached(visit).str("job_id")
        if (!validEditID(job)) throw changed
        val latest = get("/jobs/$job") { it.id == job }
        if (latest.flag("saved") || queueReview(review.resource) != review) throw changed
        if (recovery.target != CaptureTarget.PLATE) {
            val live = get(visit) { it.id == review.resource && it.str("job_id") == job }
            if (live.flag("saved")) throw changed
        }
        cache.withCurrentAccess(start) { retry(row.id, review, withoutPhoto) }
    }

    fun enqueueWithCapture(
        changes: List<Record>,
        row: String,
        bytes: ByteArray,
        kind: String,
        draft: String = "",
        retaining: Record? = null,
    ) {
        require(
            signedIn &&
                bytes.isNotEmpty() &&
                kind in listOf("photo", "audio") &&
                changes.any { it.id == row } &&
                queue.none { it.id == row }
        )
        val file = "$scope\nfiles\n$row"
        storage.write(file, bytes)
        try {
            enqueue(
                changes.map { if (it.id == row) it.adding(obj("blob" to kind)) else it },
                draft,
                retaining,
            )
        } catch (e: Exception) {
            runCatching { storage.write(file, null) }
            throw e
        }
    }

    // Keep originals in their draft until the group and all copies are durable.
    fun enqueuePhotos(rows: List<Record>, files: Map<String, String>, draft: String) {
        check(signedIn && !updateRequired && draft.isNotEmpty())
        val current = draftFiles(obj(draft to drafts.obj(draft)))
        val written = mutableListOf<String>()
        try {
            for (row in rows) {
                val id = files[row.id] ?: continue
                val data = stagedMedia(id)
                if (
                    id !in current ||
                        queue.any { it.id == row.id } ||
                        data == null ||
                        data.isEmpty()
                )
                    throw ServiceError(0, SyncStrings.photoUnavailable)
                val file = "$scope\nfiles\n" + row.id
                storage.write(file, data)
                written.add(file)
            }
            enqueue(rows, draft)
        } catch (e: Exception) {
            for (file in written) runCatching { storage.write(file, null) }
            throw e
        }
    }

    val waitingOnSpeech
        get() = queue.isNotEmpty() && queue.all { it.has("speech_after") && !it.has("error") }

    fun retrySpeech() {
        if (queue.none { it.has("speech_after") }) return
        persist(queue.map { json(it.toString()).apply { remove("speech_after") } }, drafts)
    }

    suspend fun sync(interrupt: Boolean = true) =
        syncLock.withLock {
            if (
                !signedIn ||
                    updateRequired ||
                    !replay.mayStart(System.currentTimeMillis(), interrupt)
            )
                return@withLock
            val session = epoch
            try {
                while (signedIn && session == epoch && !updateRequired) {
                    val batch = sendable(queue)
                    if (batch.isEmpty()) {
                        replay.reset()
                        break
                    }
                    syncBatch(batch)
                    if (epoch != session) return@withLock
                    val ids = batch.map { it.id }.toSet()
                    // Only unconfirmed, eligible rows count as a transient failure.
                    if (sendable(queue).any { it.id in ids }) {
                        replay.recordFailure(System.currentTimeMillis())
                        break
                    }
                    replay.reset()
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (issue: Exception) {
                if (session == epoch && signedIn && !updateRequired) {
                    val wait = (issue as? ServiceError)?.retryAfter ?: 0
                    replay.recordFailure(System.currentTimeMillis(), wait)
                    if (wait > 0) persist(queue, drafts)
                }
                throw issue
            }
        }

    private suspend fun syncBatch(batch: List<Record>) {
        val sending = mutableListOf<Record>()
        val blocked = mutableSetOf<String>()
        for (row in batch) {
            if (row.str("resource_id") in blocked) continue
            var next = row
            if (row.str("method") == "PATCH" && row.str("path").startsWith("/v1/fix-records/")) {
                val edit = preparedEdit(row)
                if (edit == null) {
                    blocked.add(row.str("resource_id"))
                    val failed = row.adding(obj("error" to ReportStrings.originalUnavailable))
                    persist(queue.map { if (it.id == row.id) failed else it }, drafts)
                    continue
                }
                if (!row.has("edit_source"))
                    persist(queue.map { if (it.id == row.id) edit else it }, drafts)
                next = edit
            }
            if (row.has("blob") && captureKey(row).isEmpty()) {
                val bytes = capture(row)
                if (bytes == null || bytes.isEmpty()) {
                    blocked.add(row.str("resource_id"))
                    val failed = row.adding(obj("error" to SyncStrings.attachmentUnavailable))
                    persist(queue.map { if (it.id == row.id) failed else it }, drafts)
                    continue
                }
                val key = upload(bytes, row.str("blob"))
                next = replacingCaptureKey(row, key)
                persist(queue.map { if (it.id == row.id) next else it }, drafts)
            }
            sending.add(next)
        }
        val wire = sending.map(::wireMutation)
        if (wire.isEmpty()) return
        // Record the attempt before the network handoff so that killing
        // the app mid-request leaves the same receipt state after launch.
        if (sending.any { !it.flag("awaiting_confirmation") }) {
            val ids = wire.map { it.id }.toSet()
            persist(
                queue.map {
                    if (it.id in ids) it.adding(obj("awaiting_confirmation" to true)) else it
                },
                drafts,
            )
        }
        val incoming =
            request("/sync", "POST", obj("mutations" to JSONArray(wire))).rows("results").filter {
                receipt ->
                wire.any { it.id == receipt.id }
            }
        val counts = incoming.groupingBy { it.id }.eachCount()
        val results = incoming.filter { counts[it.id] == 1 }
        val confirmed =
            results.filter { receipt ->
                if (receipt.int("status") !in 200..299) return@filter true
                val row = sending.single { it.id == receipt.id }
                validReceipt(
                    row,
                    receipt.obj("body"),
                    profile.obj("user").id,
                    receipt.int("status"),
                ) &&
                    confirmsReadingDraft(row, receipt.obj("body")) &&
                    rememberReceipt(row, receipt.obj("body"))
            }
        val remaining = reconcile(queue, confirmed)
        if (remaining.size < queue.size) lastSync = java.time.Instant.now().toString()
        persist(remaining, confirmedDrafts(drafts, sending, confirmed))
        for (row in batch) {
            if (remaining.any { it.id == row.id }) continue
            if (row.has("blob")) storage.write("$scope\nfiles\n${row.id}", null)
        }
    }
}
