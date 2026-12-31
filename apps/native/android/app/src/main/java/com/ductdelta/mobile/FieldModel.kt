package com.ductdelta.mobile

import android.app.Application
import android.os.SystemClock
import androidx.compose.runtime.*
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import java.io.IOException
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.*
import org.json.JSONArray

// The enum names are persisted in draft keys. Use Page.title for display.
enum class Page {
    DAY,
    LIBRARY,
    PROFILE,
    NEW,
    FIND,
    HISTORY,
    JOB,
    UNIT,
    IDENTIFY,
    START,
    VISIT,
    REPAIR,
    PLAN,
    REPORT,
    DOCUMENT,
    SYNC,
    DEVICES,
    DRAFTS,
    HELP,
    INBOX,
    REPLY,
    EVIDENCE,
    LOG,
    CORRECT,
    ACCOUNT,
    SIGNOUT,
    READING,
    EDIT,
}

data class Route(
    val page: Page,
    val id: String = "",
    val context: String = "",
    val version: Int = 0,
) {
    val path
        get() =
            when (page) {
                Page.DAY -> dayPath
                Page.JOB,
                Page.START,
                Page.REPAIR,
                Page.IDENTIFY -> "/jobs/$id"
                Page.UNIT -> "/assets/$id"
                Page.VISIT,
                Page.READING,
                Page.EVIDENCE,
                Page.LOG -> "/sessions/$id"
                Page.PLAN -> "/jobs/$id/follow-up"
                Page.REPORT,
                Page.EDIT -> "/fix-records/$id"
                Page.DOCUMENT -> "/library/pages/$id"
                Page.HELP -> "/sessions/$id/help"
                Page.INBOX -> "/help"
                Page.REPLY -> "/help/$id"
                Page.DEVICES -> "/auth/sessions"
                else -> ""
            }

    val draft
        get() =
            if (
                page in
                    setOf(
                        Page.NEW,
                        Page.START,
                        Page.REPAIR,
                        Page.EDIT,
                        Page.HELP,
                        Page.REPLY,
                        Page.PLAN,
                        Page.IDENTIFY,
                        Page.READING,
                        Page.VISIT,
                    )
            )
                listOf(page.name, id, context, version).joinToString("|")
            else ""

    companion object {
        fun fromDraft(key: String): Route? =
            runCatching {
                    val parts = key.split("|")
                    Route(Page.valueOf(parts[0]), parts[1], parts[2], parts[3].toInt())
                }
                .getOrNull()
    }
}

internal suspend fun Workspace.loadVisit(
    route: Route,
    shown: () -> Record,
    publish: (Record, Record) -> Unit,
): Record {
    // Keep the recorder mounted while the same assignment is being checked.
    val job =
        try {
            val order = get("/jobs/" + route.context)
            if (order.id.isEmpty() || order.id != route.context)
                throw ServiceError(0, JobStrings.returnToJob)
            order
        } catch (error: Exception) {
            publish(obj(), obj())
            throw error
        }
    // Lock a superseded check even if the subsequent visit read fails.
    publish(job, keepingSteps(shown(), job.obj("session")))
    return get(route.path)
}

fun Route.searchInput(name: String): Boolean =
    (page == Page.LIBRARY && name in listOf("q", "modelQuery")) ||
        (page == Page.FIND && name == "q") ||
        (page == Page.IDENTIFY && name == "unit") ||
        (page == Page.NEW && name == "siteQuery")

fun Route.resetSearch(name: String): Boolean =
    (searchInput(name) && name != "modelQuery") ||
        (page == Page.IDENTIFY && name in listOf("site", "manufacturer", "model", "mode")) ||
        (page == Page.LIBRARY && name in listOf("filter", "kind", "document"))

// Ignore a late IME edit from before a clear, form change or sign-out.
// Keep the same handler valid for every keystroke within an edit.
internal class InputEdits {
    private var generation by mutableIntStateOf(0)

    fun reset() {
        generation++
    }

    fun onChange(apply: (String) -> Unit): (String) -> Unit {
        val opened = generation
        return { text -> if (opened == generation) apply(text) }
    }

    fun onSubmit(apply: () -> Unit): () -> Unit {
        val opened = generation
        return { if (opened == generation) apply() }
    }
}

class FieldModel(app: Application) : AndroidViewModel(app) {
    internal val inputEdits = InputEdits()
    val origin =
        canonicalOrigin(
                BuildConfig.ORIGIN.ifEmpty {
                    if (BuildConfig.DEBUG) "http://127.0.0.1:8787" else ""
                },
                BuildConfig.DEBUG,
            )
            .orEmpty()
    val workspace =
        Workspace(
            origin,
            API(origin, BuildConfig.DEBUG),
            PrivateStorage(app),
            EarlierDatabase(app.filesDir),
        )
    val specs =
        json(app.assets.open("units.json").bufferedReader().use { it.readText() }).let { data ->
            data.keys().asSequence().associateWith { UnitSpec(data.obj(it)) }
        }

    private var stack = listOf(Route(Page.DAY))
    var route by mutableStateOf(stack.last())
        private set

    var record by mutableStateOf(obj())
    var currentWork by mutableStateOf(obj())
        private set

    var results by mutableStateOf(obj())
    var transferProgress by mutableStateOf("")
    private var operation: Job? = null
    var devices by mutableStateOf(DevicePrompt())
        private set

    private var actionRetryUntil = 0L
    var actionWait by mutableIntStateOf(0)
        private set

    var showLeaveIssue by mutableStateOf(false)
    var focusIssue by mutableStateOf(false)

    fun stopTransfer() {
        if (transferProgress.isNotEmpty()) operation?.cancel()
    }

    var busy by mutableStateOf(false)
    var reportDelivered by mutableStateOf(false)
        private set
    var notice by mutableStateOf("")
    var error by mutableStateOf("")
    var signedIn by mutableStateOf(false)
    var locked by mutableStateOf(false)
    internal val signInInput = SignInInput(inputEdits)
    val codeSent
        get() = signInInput.codeSent
    private var loginLimits = LoginLimits()
    private var loginTime by mutableLongStateOf(Instant.now().epochSecond)
    var retrySeconds by mutableIntStateOf(0)
        private set

    val resendSeconds
        get() = loginLimits.remaining(signInInput.address, false, loginTime)

    val verifySeconds
        get() = loginLimits.remaining(signInInput.address, true, loginTime)

    var photo by mutableStateOf(PhotoReview())
    var editingResult by mutableStateOf<VisitCorrection?>(null)
    var reportLinks by mutableStateOf<ReportOptions?>(null)
    var reportEquipment by mutableStateOf(obj())
    var dayOrder by mutableStateOf(obj())
    var dayReceipt by mutableStateOf<DayReport?>(null)
    var dayVisit by mutableStateOf(obj())
    var preferredDayJob = ""
    var dayStage by mutableStateOf("")
    var dayFailed by mutableStateOf(false)
    var dayGeneration by mutableIntStateOf(0)
    var dayCheck by mutableStateOf<Int?>(null)
        private set

    var originalEdit by mutableStateOf<Map<String, String>>(emptyMap())
    var competingEdit by mutableStateOf(obj())
    var editFailure by mutableStateOf("")
    var editDeadline: Instant? = null
    val reportDestination
        get() =
            stack.dropLast(1).lastOrNull()?.takeIf { it.page == Page.REPORT && it.id == route.id }
                ?: Route(Page.REPORT, route.id)

    var showDiscard by mutableStateOf(false)
    var reviewDraft by mutableStateOf(false)
    var repairReady by mutableStateOf(false)
    var editingPlan by mutableStateOf(false)
    var checkingPlan by mutableStateOf(false)
    var copyResult by mutableStateOf<CopyFeedback?>(null)
    var activity = 0
        private set

    private var resuming = false
    private var restored by mutableStateOf(false)

    // A recovered session can wait on the profile check, replay and Day
    // before perform publishes signedIn. Never flash the login form then.
    val opening: Boolean
        get() = if (locked) busy else !restored || (!signedIn && workspace.signedIn)

    private data class Incoming(val address: String, val scheme: String, val epoch: Long?)

    private var pendingLink: Incoming? = null

    fun receiveLink(address: String, scheme: String) {
        if (address.length > 100) return
        pendingLink = Incoming(address, scheme, workspace.epoch.takeIf { workspace.signedIn })
        followLink()
    }

    private fun followLink() {
        val link = pendingLink ?: return
        if (!restored || !foreground || busy) return
        pendingLink = null
        if (!workspace.signedIn || workspace.updateRequired) {
            if (!workspace.signedIn) notice = AccountStrings.linkSignIn
            return
        }
        if (link.epoch != null && link.epoch != workspace.epoch) return
        if (
            photo.pending ||
                editChanged ||
                showDiscard ||
                showLeaveIssue ||
                draftExit != null ||
                route.page == Page.START && issueChanged
        ) {
            notice = AccountStrings.finishReview
            return
        }
        val epoch = workspace.epoch
        perform {
            if (epoch != workspace.epoch || !flush()) return@perform
            val next = workspace.resolveLink(link.address, link.scheme)
            if (next == null) notice = AccountStrings.linkUnavailable
            else if (epoch == workspace.epoch) openLink(next)
        }
    }

    var refreshNumber by mutableIntStateOf(0)
    var revision by mutableIntStateOf(0)
    var fields by mutableStateOf<Map<String, String>>(emptyMap())
    var correction by mutableStateOf<CheckCorrection?>(null)
        private set

    private var correctionEpoch = 0L
    var repairSections by mutableStateOf(RepairSections())
    var reportWarnings by mutableStateOf<List<ReportWarning>>(emptyList())
    var focusRequest by mutableStateOf("")
    private var searchPath = ""
    private var lookupAttempt by mutableIntStateOf(0)
    var checkingJobs by mutableStateOf(false)
        private set

    var lookupFailure by mutableStateOf("")
        private set

    val lookup
        get() =
            workspace.jobLookup(
                field("q"),
                field("assigned"),
                lookupAttempt,
                history = route.page == Page.HISTORY,
            )

    val lookupMatches
        get() =
            if (
                route.page in listOf(Page.FIND, Page.HISTORY) &&
                    searchPath == lookup.path &&
                    searchPath !in deniedSearch &&
                    lookupFailure.isEmpty()
            )
                workspace.lookupRows(lookup, results)
            else emptyList()

    private val browsing = mutableMapOf<Route, Triple<Map<String, String>, Record, String>>()
    private var preparing: Job? = null
    private var foreground = true
    private var checkingReply = false
    var modelOptions by mutableStateOf(emptyList<Record>())
    val deniedSearch = mutableStateListOf<String>()
    var companyManuals by mutableStateOf(ManualPresence.UNKNOWN)
    val unitLibrary: Route?
        get() {
            val source = if (route.page == Page.DOCUMENT) stack.dropLast(1).lastOrNull() else route
            return source?.takeIf { it.page == Page.LIBRARY && it.id.isNotEmpty() }
        }

    val manualAccess: Boolean
        get() {
            val source = unitLibrary ?: return true
            val shelf = workspace.manuals.state
            return shelf.revision > 0 &&
                source.id !in shelf.changed &&
                source.context == route.context &&
                workspace.linkedManual(source) != null
        }

    val libraryModel
        get() = route.context.ifEmpty { field("filter") }

    val libraryRequest
        get() =
            query(
                "/library/search",
                "q" to field("q"),
                "equipment_model_id" to libraryModel,
                "kind" to field("kind"),
            )

    private val saveWindow = DraftSaveWindow()
    private var pendingSave: Job? = null
    private var dirty by mutableStateOf(false)
    val repairPrompt
        get() =
            RepairPrompt(
                record,
                offline = workspace.offline,
                saved = workspace.drafts.has(route.draft),
                saving = dirty,
                failed = draftWriteFailed,
                drafts = workspace.drafts,
            )

    var draftWriteFailed by mutableStateOf(false)
        private set

    var draftExit by mutableStateOf<DraftExit?>(null)
    private val draftFailureMessage = DraftStrings.noSpace
    val user
        get() = workspace.profile.obj("user")

    val company
        get() = workspace.profile.obj("tenant")

    val lead
        get() = user.str("role") in listOf("lead", "admin")

    val zone
        get() = runCatching { ZoneId.of(company.str("time_zone")) }.getOrDefault(ZoneId.of("UTC"))

    init {
        workspace.beforeExpiry = { flush() }
        if (origin.isNotBlank()) start()
    }

    fun format(date: String, pattern: String = "d MMM yyyy · HH:mm"): String =
        runCatching {
                DateTimeFormatter.ofPattern(pattern, Locale.ENGLISH)
                    .withZone(zone)
                    .format(Instant.parse(date))
            }
            .getOrDefault(date)

    fun start() = perform {
        locked = true
        workspace.restore()
        restored = true
        locked = false
        if (workspace.signedIn) refresh(restoring = true)
    }

    fun perform(block: suspend FieldModel.() -> Unit) {
        if (busy) return
        dayCheck = null
        busy = true
        error = ""
        notice = ""
        reportDelivered = false
        operation =
            viewModelScope.launch {
                try {
                    block()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: ServiceError) {
                    if (
                        e.retryAfter > 0 &&
                            route.page in listOf(Page.START, Page.EDIT, Page.IDENTIFY)
                    ) {
                        actionWait = e.retryAfter
                        actionRetryUntil = Instant.now().epochSecond + actionWait
                    }
                    error = e.message.orEmpty()
                } catch (_: IOException) {
                    error =
                        if (workspace.offline) CommonStrings.connection
                        else CommonStrings.openFailed
                } catch (_: Exception) {
                    error = CommonStrings.actionFailed
                } finally {
                    transferProgress = ""
                    if (signedIn && !workspace.signedIn) reset()
                    signedIn = workspace.signedIn
                    if (workspace.cleanupRequired) locked = true
                    if (workspace.updateRequired || !workspace.signedIn) photo = PhotoReview()
                    retrySeconds = workspace.retryIn()
                    revision++
                    busy = false
                    if (resuming) {
                        resuming = false
                        resume()
                    } else followLink()
                }
            }
    }

    private fun reset() {
        reportDelivered = false
        dayCheck = null
        photo = PhotoReview()
        preferredDayJob = ""
        selectDay(obj())
        reportLinks = null
        reportEquipment = obj()
        correction = null
        editingResult = null
        pendingLink = null
        showLeaveIssue = false
        focusIssue = false
        showDiscard = false
        originalEdit = emptyMap()
        competingEdit = obj()
        editFailure = ""
        editDeadline = null
        actionWait = 0
        actionRetryUntil = 0
        devices = DevicePrompt()
        stopTransfer()
        preparing?.cancel()
        browsing.clear()
        deniedSearch.clear()
        modelOptions = emptyList()
        stack = listOf(Route(Page.DAY))
        signInInput.clear()
        route = stack.last()
        pendingSave?.cancel()
        dirty = false
        draftWriteFailed = false
        draftExit = null
        record = obj()
        currentWork = obj()
        results = obj()
        fields = emptyMap()
        repairSections = RepairSections()
        reportWarnings = emptyList()
        focusRequest = ""
        searchPath = ""
    }

    fun field(key: String) = fields[key].orEmpty().trim()

    fun clearSearchInput(name: String) {
        if (!route.searchInput(name)) return
        inputEdits.reset()
        set(name, "")
        focusRequest = name
    }

    fun set(name: String, value: String) {
        if (!signedIn && name == "code" && fields[name].orEmpty() != value) error = ""
        if (route.page == Page.REPAIR) {
            if (fields["_evidence"] == null) fields = fields + ("_evidence" to evidenceKey)
            if (fields["_fixCount"] == null)
                fields = fields + ("_fixCount" to (repairCount(record)?.toString() ?: "unknown"))
        }
        if (route.resetSearch(name)) {
            results = obj()
            searchPath = ""
            fields = fields - "pageCount"
            if (route.page == Page.LIBRARY) fields = fields - "manualResult"
        }
        if (name == "modelQuery") modelOptions = emptyList()
        if (name == "after") fields = changedReading(fields, value)
        fields = fields + (name to value)
        if (route.page in listOf(Page.FIND, Page.HISTORY) && (name == "q" || name == "assigned")) {
            results = obj()
            searchPath = ""
            retryLookup()
        }
        if (reportWarnings.isNotEmpty())
            reportWarnings =
                RepairValidation(
                        fields,
                        record,
                        if (stopped) null else evidence,
                        route.page == Page.EDIT,
                    )
                    .updating(reportWarnings)
        if (name.startsWith("remove")) focusRequest = ""
        if (signedIn && route.draft.isNotEmpty()) {
            dirty = true
            // Only an outstanding timer can extend an existing burst of edits.
            if (pendingSave?.isActive != true) saveWindow.reset()
            val now = SystemClock.uptimeMillis()
            val due = saveWindow.edit(now) ?: return
            pendingSave?.cancel()
            pendingSave =
                viewModelScope.launch {
                    delay(due - now)
                    pendingSave = null
                    val start = SystemClock.elapsedRealtimeNanos()
                    val ok = flush()
                    val elapsed = (SystemClock.elapsedRealtimeNanos() - start) / 1_000
                    if (BuildConfig.DEBUG) android.util.Log.i("DraftTiming", "write us=$elapsed saved=$ok")
                }
        }
    }

    fun flush(): Boolean {
        pendingSave?.cancel()
        if (!dirty || route.draft.isEmpty() || !workspace.signedIn) return true
        return try {
            val clear =
                if (route.page == Page.EDIT) originalEdit.isNotEmpty() && !editChanged
                else if (route.page == Page.REPAIR) emptyRepair(fields)
                else fields.values.all { it.isBlank() }
            workspace.saveDraft(route.draft, if (clear) null else Record(fields))
            dirty = false
            draftWriteFailed = false
            draftExit = null
            if (error == draftFailureMessage) error = ""
            true
        } catch (_: Exception) {
            draftWriteFailed = true
            error = draftFailureMessage
            false
        }
    }

    fun clearForm() {
        inputEdits.reset()
        reviewDraft = false
        pendingSave?.cancel()
        dirty = false
        draftWriteFailed = false
        draftExit = null
        fields = emptyMap()
        repairSections = RepairSections()
        reportWarnings = emptyList()
        focusRequest = ""
    }

    fun login(resend: Boolean = false) = perform {
        val email = signInInput.address.lowercase()
        val code = if (codeSent && !resend) field("code") else ""
        if (!android.util.Patterns.EMAIL_ADDRESS.matcher(email).matches())
            throw ServiceError(0, SignInStrings.invalidEmail)
        if (codeSent && !resend && !code.matches(Regex("[0-9]{6}")))
            throw ServiceError(0, SignInStrings.invalidCode)
        loginTime = Instant.now().epochSecond
        if ((if (code.isEmpty()) resendSeconds else verifySeconds) > 0) return@perform
        try {
            workspace.authenticate(email, code)
        } catch (e: ServiceError) {
            val failure = LoginFailure(e, code.isNotEmpty())
            if (failure.seconds > 0) cooldown(email, failure.seconds, code.isNotEmpty())
            if (failure.rejected) {
                inputEdits.reset()
                fields = fields - "code"
                focusRequest = "code"
            }
            error = failure.message
            return@perform
        }
        if (code.isEmpty()) {
            signInInput.sent(email)
            cooldown(email, 30)
            fields = emptyMap()
        } else {
            loginLimits = LoginLimits()
            reset()
            refresh()
        }
    }

    fun logout() = perform {
        signedIn = false
        reset()
        if (!workspace.signOut()) notice = SignInStrings.signedOut
    }

    suspend fun refresh(restoring: Boolean = false) {
        if (route.page == Page.REPAIR) repairReady = false
        refreshNumber++
        try {
            workspace.refreshAccount()
            workspace.sync()
        } catch (e: IOException) {
            if (!workspace.offline) throw e
        }
        val saved =
            if (restoring && route == Route(Page.DAY)) {
                try {
                    workspace.savedPersonalDay()
                } catch (_: IOException) {
                    null
                }
            } else null
        if (saved == null) {
            load()
        } else {
            set("assigned", "me")
            record = saved
            selectDay(saved)
            if (workspace.offline) prepare(saved) else dayCheck = refreshNumber
        }
        dayGeneration++
    }

    // An interaction supersedes this read even if the technician returns
    // to Day before the old response arrives.
    suspend fun checkSavedDay(key: Int) {
        val context = currentCoroutineContext()
        fun showing() =
            context.isActive &&
                dayCheck == key &&
                signedIn &&
                !busy &&
                route == Route(Page.DAY) &&
                field("assigned") == "me" &&
                !workspace.updateRequired
        if (!showing()) return
        try {
            workspace.recheckPersonalDay(record, ::showing) { list ->
                record = list
                selectDay(list)
            }
            if (showing()) prepare(record)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (!workspace.signedIn) streamFailed(e)
            else if (showing()) error = (e as? ServiceError)?.message ?: DayStrings.unavailable
        } finally {
            if (context.isActive && dayCheck == key) dayCheck = null
        }
    }

    fun pause() {
        foreground = false
        resuming = false
        preparing?.cancel()
        workspace.manuals.stop()
        flush()
        activity++
        copyResult = null
        if (route.page == Page.JOB) results = obj()
        if (route.page in listOf(Page.PLAN, Page.REPLY, Page.INBOX, Page.EVIDENCE)) record = obj()
    }

    fun resume() {
        foreground = true
        if (!signedIn) refreshLoginTime()
        if (signedIn) {
            refreshDeadlines()
            if (busy) resuming = true else perform { refresh() }
        }
        followLink()
    }

    private fun cooldown(email: String, seconds: Int, verifying: Boolean = false) {
        loginTime = Instant.now().epochSecond
        loginLimits.pause(email, verifying, seconds, loginTime)
    }

    private fun refreshLoginTime() {
        loginTime = Instant.now().epochSecond
        if (LoginFailure.expired(error, resendSeconds, verifySeconds)) error = ""
    }

    fun enterCode(text: String) {
        if (busy || !codeSent) return
        val code = loginCode(text)
        val changed = code != field("code")
        set("code", code)
        refreshLoginTime()
        if (changed && code.length == 6 && verifySeconds == 0) login()
    }

    private fun refreshDeadlines() {
        editDeadline?.let {
            if (it <= Instant.now()) {
                editDeadline = null
                revision++
            }
        }
        if (devices.wait > 0) devices.tick()
        if (actionWait > 0)
            actionWait =
                (actionRetryUntil - Instant.now().epochSecond)
                    .coerceIn(0L, Int.MAX_VALUE.toLong())
                    .toInt()
        retrySeconds = workspace.retryIn()
    }

    fun tick(seconds: Int) {
        if (workspace.cleanupRequired) locked = true
        if (!workspace.signedIn) {
            refreshLoginTime()
            return
        }
        refreshDeadlines()
        if (!validSession(origin, workspace.profile)) {
            runCatching { workspace.expireIfNeeded() }
            signedIn = false
            reset()
            error = refusal(401, obj())
        } else if (foreground && !busy && signedIn) {
            when {
                workspace.replayDue -> replayWaitingWork()
                seconds % 20 == 0 && waitingForReply -> pollReply()
                seconds % 45 == 0 -> pollAccount()
            }
        }
    }

    // A newer tap or foreground session owns its own screen. Neither
    // scheduled check should lock the app while waiting for the network.
    private fun pollContext(): () -> Boolean {
        val login = workspace.epoch
        val start = revision
        val foregroundSession = activity
        val screen = route
        return {
            foreground &&
                !busy &&
                activity == foregroundSession &&
                workspace.epoch == login &&
                revision == start &&
                route == screen
        }
    }

    private fun pollReply() {
        if (checkingReply) return
        checkingReply = true
        val current = pollContext()
        val visit = route.id
        viewModelScope.launch {
            try {
                val history = workspace.loadHelp(visit, current)
                if (!current()) return@launch
                record = history
                reconcileMessages(history)
            } catch (issue: Exception) {
                if (!workspace.signedIn && signedIn) streamFailed(issue)
                if (workspace.updateRequired) photo = PhotoReview()
                if (issue is CancellationException) throw issue
                if (!current() || !workspace.signedIn || workspace.updateRequired) return@launch
                record = obj()
                error = (issue as? ServiceError)?.message ?: LeadStrings.checkVisit
            } finally {
                checkingReply = false
            }
        }
    }

    private fun pollAccount() {
        val current = pollContext()
        val edits = fields
        viewModelScope.launch {
            try {
                val connected = workspace.pollAccount(current)
                if (!connected || fields != edits) return@launch
                perform {
                    refreshNumber++
                    load()
                    dayGeneration++
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (issue: Exception) {
                if (!workspace.signedIn && signedIn) streamFailed(issue)
                if (workspace.updateRequired) photo = PhotoReview()
            }
        }
    }

    // Keep controls available during a scheduled network retry.
    private fun replayWaitingWork() {
        val epoch = workspace.epoch
        val start = route
        val before = workspace.queue
        viewModelScope.launch {
            if (!foreground || busy || epoch != workspace.epoch) return@launch
            try {
                workspace.sync(interrupt = false)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                if (!workspace.signedIn && signedIn) streamFailed(error)
            }
            if (epoch != workspace.epoch) return@launch
            retrySeconds = workspace.retryIn()
            revision++
            if (
                !foreground ||
                    busy ||
                    workspace.updateRequired ||
                    before.map { it.id to it.str("error") } ==
                        workspace.queue.map { it.id to it.str("error") }
            )
                return@launch
            // A confirmed end carries the log. A second, possibly unavailable
            // job read must not block viewing it or starting the next visit.
            if (
                route.page == Page.JOB &&
                    record.id == route.id &&
                    before.any {
                        it.str("end_job") == route.id && it.str("path").endsWith("/abandon")
                    }
            ) {
                val saved = runCatching { workspace.cached(route.path) }.getOrNull()
                if (saved?.id == route.id && saved.obj("session").str("status") == "abandoned") {
                    record = jobView(saved, workspace.queue)
                    reportLinks = workspace.reportOptions(route.id, offline = workspace.offline)
                    return@launch
                }
            }
            if (
                route.page in listOf(Page.DAY, Page.SYNC) ||
                    (route == start && route.page in listOf(Page.JOB, Page.VISIT))
            )
                perform { load() }
        }
    }

    fun streamFailed(issue: Exception) {
        if (!workspace.signedIn) {
            signedIn = false
            reset()
            error = refusal(401, obj())
        } else if (
            route.page == Page.VISIT &&
                issue is ServiceError &&
                issue.status in listOf(403, 404, 410)
        ) {
            record = obj()
            currentWork = obj()
            photo = PhotoReview()
            error = issue.message.orEmpty()
        }
    }

    fun go(page: Page, id: String = "", context: String = "", version: Int = 0) = perform {
        open(Route(page, id, context, version))
    }

    suspend fun open(
        next: Route,
        replace: Boolean = false,
        review: RepairStart? = null,
        keepParent: Boolean = false,
        cachedDay: Boolean = false,
        savedJob: Record? = null,
    ) {
        if (photo.pending) throw ServiceError(0, MediaStrings.reviewPhoto)
        if (next.page == Page.REPAIR) {
            val item = workspace.corrections(next.id).firstOrNull()
            if (item != null) {
                val job = workspace.cached("/jobs/" + next.id)
                if (job.str("asset_id") == next.context && job.int("version") == next.version) {
                    open(Route(Page.CORRECT, item.id, item.job), replace)
                    return
                }
            }
        }
        if (
            review != null &&
                (next != review.target ||
                    next.version <= 0 ||
                    review.job.obj("asset").id != next.context ||
                    !visitWritable(review.job, review.visit, user.id, workspace.queue) ||
                    acceptedProposal(review.visit) == null)
        )
            throw ServiceError(0, ReportStrings.reviewDiagnosis)
        if (!flush()) return
        if (route.page in listOf(Page.LIBRARY, Page.FIND, Page.HISTORY))
            browsing[route] = Triple(fields, results, searchPath)
        stack =
            when {
                next.page in listOf(Page.DAY, Page.PROFILE, Page.LIBRARY) && next.id.isEmpty() ->
                    listOf(next)
                !keepParent && next in stack -> stack.take(stack.indexOf(next) + 1)
                replace -> stack.dropLast(1) + next
                else -> stack + next
            }
        if (next != route) editingResult = null
        if (next.id.isNotEmpty() || next.page !in listOf(Page.DAY, Page.LIBRARY, Page.PROFILE))
            selectDay(obj())
        repairReady = false
        inputEdits.reset()
        route = next
        devices.review = null
        correction =
            if (next.page == Page.CORRECT) workspace.correction(next.id, next.context) else null
        correctionEpoch = workspace.epoch
        reportLinks = null
        reportEquipment = obj()
        originalEdit = emptyMap()
        competingEdit = obj()
        editFailure = ""
        editDeadline = null
        editingPlan = false
        copyResult = null
        record = obj()
        currentWork = obj()
        results = obj()
        searchPath = ""
        if (review != null) workspace.resumePlanRepair(next, review.job)
        val draft = workspace.drafts.obj(next.draft)
        repairSections = RepairSections()
        reportWarnings = emptyList()
        focusRequest = ""
        fields = draft.keys().asSequence().associateWith { draft.str(it) }
        if (next.page == Page.IDENTIFY || next.page == Page.NEW)
            fields = workspace.refreshSiteChoice(fields)
        browsing.keys.retainAll(stack.toSet())
        modelOptions = emptyList()
        browsing[next]?.let { (edits, items, path) ->
            fields = edits
            searchPath = path
            results = if (path in deniedSearch) deniedResults else workspace.restored(path, items)
        }
        if (review != null) {
            record = review.job
            prepareReport(acceptedVisit = review.visit)
        } else if (savedJob != null && next == Route(Page.JOB, savedJob.id)) {
            record = jobView(savedJob, workspace.queue)
        } else if (cachedDay && next == Route(Page.DAY)) {
            // A queued action has already committed. Show the journal and
            // saved directory immediately, even on a slow connection.
            record = workspace.cached(dayPath).adding(obj("saved" to true))
            selectDay(record)
        } else load()
    }

    val canBack
        get() = stack.size > 1

    suspend fun saveCorrection() {
        val item = correction
        if (item == null || route != Route(Page.CORRECT, item.id, item.job))
            throw ServiceError(0, ReportStrings.reviewUnsent)
        val result = field("result")
        val row = workspace.correct(item, correctionEpoch, result, field(result))
        correction = null
        editingResult = null
        clearForm()
        if (workspace.offline) {
            notice = SyncStrings.saved
            open(Route(Page.SYNC, row.id), replace = true)
        } else {
            finishSave(listOf(row), Route(Page.REPORT, row.obj("body").obj("fix_record").id))
        }
    }

    fun leaveIssue(discard: Boolean) {
        showLeaveIssue = false
        perform {
            if (discard) {
                workspace.saveDraft(route.draft, null)
                clearForm()
            }
            open(stack.dropLast(1).lastOrNull() ?: Route(Page.DAY))
        }
    }

    fun reviewDraftExit() {
        if (
            !route.canReviewFailedDraft ||
                !draftWriteFailed ||
                !signedIn ||
                !workspace.signedIn ||
                busy ||
                locked ||
                workspace.updateRequired
        )
            return
        pendingSave?.cancel()
        draftExit = DraftExit(route, fields.toMap(), workspace.epoch)
    }

    // Drop the in-memory edit only, never the last durable draft.
    fun leaveFailedDraft(review: DraftExit): Boolean {
        if (
            !draftWriteFailed ||
                busy ||
                !signedIn ||
                !workspace.signedIn ||
                locked ||
                workspace.updateRequired ||
                !review.matches(route, fields, workspace.epoch)
        )
            return false
        val parent = stack.dropLast(1).lastOrNull() ?: Route(Page.DAY)
        clearForm()
        perform { open(parent) }
        return true
    }

    fun back() {
        if (photo.pending) return
        if (busy) {
            stopTransfer()
            return
        }
        if (devices.review != null) {
            devices.review = null
            error = ""
            notice = ""
            return
        }
        if (closeCorrection()) return
        if (route.page == Page.NEW && field("siteMode") == "find") {
            cancelJobSiteSearch()
            return
        }
        if (route.page == Page.IDENTIFY && results.flag("unit_match")) {
            results = obj()
            return
        }
        if (route.canReviewFailedDraft && (draftWriteFailed || !flush())) {
            reviewDraftExit()
            return
        }
        if (route.page == Page.START && issueChanged) {
            showLeaveIssue = true
            return
        }
        if (editChanged && editProblem.isEmpty()) {
            showDiscard = true
            return
        }
        if (!signedIn && codeSent) {
            signInInput.changeEmail()
            fields = emptyMap()
            focusRequest = ""
            error = ""
        } else if (signedIn) perform { open(stack.dropLast(1).lastOrNull() ?: Route(Page.DAY)) }
    }

    suspend fun load() {
        if (route.page == Page.REPAIR) repairReady = false
        if (route.page == Page.DAY) {
            searchPath = ""
            loadDay(false, ::prepare)
            return
        }
        val path = route.path
        if (path.isEmpty()) {
            if (route.id.isEmpty() && route.page in listOf(Page.LIBRARY, Page.PROFILE)) {
                selectDay(runCatching { workspace.cached(dayPath) }.getOrDefault(obj()))
            }
            record =
                when (route.page) {
                    Page.LIBRARY -> {
                        val shelf = workspace.manuals
                        companyManuals = ManualPresence.UNKNOWN
                        shelf.load()
                        if (route.id.isEmpty() && shelf.state.index.byID.isEmpty())
                            companyManuals = workspace.checkManualPresence()
                        if (shelf.assigned.isEmpty()) prepare(workspace.cached(dayPath))
                        if (!workspace.offline)
                            workspace.linkedManual(route)?.let { saveManuals(it) }
                        obj()
                    }
                    Page.HISTORY,
                    Page.FIND -> {
                        if (!fields.containsKey("assigned")) {
                            fields =
                                fields +
                                    ("assigned" to
                                        if (lead && route.context == "anyone") "anyone" else "me")
                            if (route.page == Page.FIND) focusRequest = "q"
                        }
                        retryLookup()
                        obj()
                    }
                    else -> obj()
                }
            return
        }
        if (route.page == Page.DOCUMENT) {
            if (!manualAccess) {
                record = obj()
                return
            }
            try {
                val page = workspace.manuals.page(route.id, workspace)
                record = if (manualAccess) page else obj()
            } catch (e: Exception) {
                record = obj()
                throw e
            }
            return
        }
        if (route.page == Page.JOB || route.page == Page.PLAN) {
            results = obj()
            copyResult = null
            if (route.page == Page.PLAN) {
                checkingPlan = true
                editingPlan = false
                record = obj()
                try {
                    record = loadPlan(route.id, workspace.cached("/jobs/" + route.id))
                    reviewDraft = planFields.any { field(it).isNotEmpty() }
                } finally {
                    checkingPlan = false
                }
                return
            }
        }
        if (route.page in listOf(Page.REPLY, Page.INBOX, Page.EVIDENCE) && !lead)
            throw ServiceError(403, refusal(403, obj()))
        val cacheable = route.page !in listOf(Page.DEVICES, Page.REPLY, Page.INBOX, Page.EVIDENCE)
        if (!cacheable && devices.review == null || route.page == Page.HELP) record = obj()
        val isJob = route.page in listOf(Page.JOB, Page.START, Page.REPAIR, Page.IDENTIFY)
        val pendingJob =
            isJob &&
                workspace.queue.any {
                    it.str("path") == "/v1/jobs" && it.obj("body").id == route.id
                }
        val fromServer =
            try {
                if (route.page in listOf(Page.VISIT, Page.READING)) {
                    workspace.loadVisit(route, { record }) { job, shown ->
                        currentWork = job
                        record = shown
                    }
                } else if (pendingJob) obj("id" to route.id)
                else if (route.page == Page.HELP) workspace.loadHelp(route.id)
                else if (route.page == Page.EDIT || route.page == Page.REPORT) {
                    val id = route.id
                    val response =
                        workspace.get(path, save = cacheable) { workspace.readableReport(it, id) }
                    if (!workspace.readableReport(response, id))
                        throw ServiceError(403, ReportStrings.unavailable)
                    response
                } else workspace.get(path, save = cacheable)
            } catch (e: IOException) {
                if (e is ServiceError && e.status in listOf(403, 404, 410)) {
                    devices.review = null
                    currentWork = obj()
                    record = obj()
                    results = obj()
                    reportLinks = null
                    reportEquipment = obj()
                    competingEdit = obj()
                    photo = PhotoReview()
                }
                throw e
            }
        val selected = devices.review
        if (
            selected != null && workspace.deviceReview(fromServer, selected.target.id) != selected
        ) {
            devices.review = null
            notice = DevicesStrings.listChanged
        }
        val detail =
            route.page in
                listOf(
                    Page.REPORT,
                    Page.EDIT,
                    Page.LOG,
                    Page.UNIT,
                    Page.JOB,
                    Page.VISIT,
                    Page.READING,
                    Page.EVIDENCE,
                )
        if (
            detail && (route.id.isEmpty() || fromServer.id != route.id) ||
                fromServer.id.isNotBlank() && route.id.isNotBlank() && fromServer.id != route.id ||
                route.page == Page.LOG &&
                    (route.context.isEmpty() || fromServer.str("job_id") != route.context)
        ) {
            record = obj()
            results = obj()
            throw ServiceError(0, JobStrings.wrongVisit)
        }
        if (route.page == Page.LOG)
            currentWork =
                runCatching { workspace.cached("/jobs/" + route.context) }.getOrDefault(obj())
        var data = if (isJob) jobView(fromServer, workspace.queue) else fromServer
        if (route.page == Page.JOB)
            reportLinks =
                workspace.reportOptions(route.id, offline = workspace.offline || data.flag("saved"))
        if (route.page == Page.REPORT) {
            val parent = data.str("job_id")
            reportLinks =
                workspace.reportOptions(parent, data, workspace.offline || data.flag("saved"))
            if (
                route.context.isNotEmpty() &&
                    (route.context != parent || reportLinks?.source == null)
            ) {
                record = obj()
                results = obj()
                reportLinks = null
                throw ServiceError(0, JobStrings.originalUnitChanged)
            }
            reportLinks?.source?.verified(data, workspace.profile)?.let { data = it }
        }
        if (route.page == Page.REPAIR && flush()) {
            val resumed = workspace.resumePlanRepair(route, data)
            if (resumed != null) {
                open(resumed, replace = true)
                return
            }
        }
        // Project only the manual repair form. Sync still uses the real job version.
        val initialRepair =
            route.page == Page.REPAIR &&
                data.flag("pending") &&
                workspace.firstUnitRepairRoute(data) == route
        if (initialRepair)
            data = data.adding(obj("version" to route.version, "assigned_to" to user.id))
        if (route.page == Page.REPAIR && !initialRepair) {
            val review = workspace.earlierRepair(route)
            if (review != null) {
                if (!flush()) return
                val selected = route
                fields = emptyMap()
                results = obj()
                record = obj()
                val visit = data.obj("session")
                if (
                    review.sameUnit &&
                        validReportSession(visit.id) &&
                        visit.str("status") in listOf("active", "concluded")
                )
                    workspace.get("/sessions/" + visit.id)
                if (selected != route || workspace.earlierRepair(selected) == null)
                    throw ServiceError(0, JobStrings.visitChanged)
                record = data
                return
            }
        }
        val comparing =
            route.page == Page.START &&
                data.obj("session").str("status") in listOf("active", "concluded")
        if (
            route.page in listOf(Page.START, Page.IDENTIFY, Page.REPAIR) &&
                !(pendingJob && route.page == Page.IDENTIFY && data.flag("can_identify")) &&
                ((!initialRepair && !assignedWork(data, user.id)) ||
                    (!comparing && data.int("version") != route.version) ||
                    route.page != Page.IDENTIFY &&
                        (data.str("asset_id") != route.context ||
                            data.obj("asset").id != route.context))
        ) {
            record = obj()
            results = obj()
            throw ServiceError(0, JobStrings.assignmentChanged)
        }
        if (route.page == Page.EDIT && workspace.newerReport(data, record)) competingEdit = data
        record = data
        if (
            route.page == Page.VISIT && visitWritable(currentWork, data, user.id, workspace.queue)
        ) {
            preferredDayJob = route.context
        }
        if (route.page == Page.HELP || route.page == Page.REPLY) reconcileMessages(data)
        if (
            route.page == Page.VISIT &&
                visitWritable(currentWork, data, user.id, workspace.queue) &&
                !workspace.offline
        ) {
            try {
                workspace.get("$path/help")
            } catch (e: IOException) {
                if (!workspace.signedIn || workspace.updateRequired) throw e
            }
        }
        if (
            data.flag("pending") && !initialRepair && route.page !in listOf(Page.JOB, Page.IDENTIFY)
        ) {
            record = obj()
            throw ServiceError(0, JobStrings.syncRequired)
        }
        if (route.page in listOf(Page.EDIT, Page.REPORT, Page.REPAIR)) {
            copyResult = null
            prepareReport()
        }
        if (route.page == Page.START) {
            results = obj()
            val session = data.obj("session")
            if (session.str("status") in listOf("active", "concluded")) loadComparison(session.id)
        }
        if (route.page == Page.JOB && workspace.planRoute(data, route.id) != null) {
            checkingPlan = true
            try {
                results = loadPlan(route.id, data)
            } catch (e: IOException) {
                if (!workspace.signedIn || workspace.updateRequired) throw e
            } finally {
                checkingPlan = false
            }
        }
    }

    private val deniedResults
        get() = if (route.page == Page.LIBRARY) obj() else obj("items" to JSONArray())

    fun retryLookup() {
        lookupAttempt++
        lookupFailure = ""
        checkingJobs = lookup.valid
    }

    suspend fun findJobs(key: JobLookup) {
        val task = currentCoroutineContext()
        fun showing() =
            task.isActive &&
                signedIn &&
                route.page in listOf(Page.FIND, Page.HISTORY) &&
                key == lookup
        if (!showing() || !key.valid) return
        checkingJobs = true
        try {
            val page =
                workspace.lookupJobs(key) { saved ->
                    if (showing() && key.path !in deniedSearch && !results.has("items")) {
                        searchPath = key.path
                        results = saved
                    }
                }
            if (!showing()) return
            searchPath = key.path
            deniedSearch.remove(key.path)
            results = page
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (!workspace.signedIn) {
                streamFailed(error)
                return
            }
            if (!showing()) return
            if (
                error is ServiceError &&
                    error.status in listOf(403, 404, 410) &&
                    key.path !in deniedSearch
            )
                deniedSearch.add(key.path)
            results = obj()
            searchPath = key.path
            lookupFailure = (error as? ServiceError)?.message ?: JobStrings.searchFailed
        } finally {
            if (showing()) checkingJobs = false
        }
    }

    fun moreJobs() {
        val key = lookup
        if (checkingJobs || !key.valid || searchPath != key.path || key.path in deniedSearch) return
        perform {
            try {
                val page = workspace.appendJobs(key, results)
                if (key == lookup && key.path == searchPath) results = page
            } catch (error: ServiceError) {
                if (error.status !in listOf(403, 404, 410)) throw error
                if (key.path !in deniedSearch) deniedSearch.add(key.path)
                if (key == lookup) {
                    results = obj()
                    lookupFailure = error.message ?: refusal(error.status, obj())
                }
            }
        }
    }

    fun search(path: String, append: Boolean = false) = perform {
        if (route.page == Page.DAY) {
            searchPath = ""
            loadDay(append, ::prepare, path)
            return@perform
        }
        if (
            route.page == Page.LIBRARY &&
                (!manualAccess || field("document").isNotEmpty() || !validManualQuery(field("q")))
        ) {
            results = obj()
            return@perform
        }
        val base = if (append) searchPath else path
        if (route.page == Page.IDENTIFY && ReadFilter(base).path in listOf("/sites", "/assets")) {
            searchPath = base
            if (!append) results = obj()
            try {
                results = workspace.directoryPage(base, results)
            } catch (failure: ServiceError) {
                if (failure.status in listOf(403, 404, 410)) results = obj()
                throw failure
            }
            return@perform
        }
        val request =
            if (append)
                searchPath +
                    "&cursor=" +
                    java.net.URLEncoder.encode(results.str("next_cursor"), "UTF-8")
            else path
        val data =
            try {
                val answer = workspace.get(request)
                if (route.page == Page.LIBRARY && answer.str("equipment_model_id") != libraryModel)
                    throw ServiceError(0, JobStrings.wrongModel)
                deniedSearch.remove(base)
                answer
            } catch (e: IOException) {
                if (e is ServiceError && e.status in listOf(403, 404, 410) && base !in deniedSearch)
                    deniedSearch.add(base)
                searchPath = base
                results = if (base in deniedSearch) deniedResults else obj()
                throw e
            }
        if (append) {
            val previous = workspace.restored(base, results)
            results = data.put("items", JSONArray(previous.rows("items") + data.rows("items")))
        } else {
            results = data
            searchPath = path
        }
    }

    fun more() = perform {
        if (route.page == Page.DAY) {
            searchPath = ""
            loadDay(true, ::prepare)
            return@perform
        }
        val cursor = record.str("next_cursor")
        val data =
            workspace.get(route.path + "&cursor=" + java.net.URLEncoder.encode(cursor, "UTF-8"))
        record = data.put("items", JSONArray(record.rows("items") + data.rows("items")))
    }

    suspend fun save(rows: List<Record>, destination: Route) {
        val keep =
            when {
                route.page == Page.READING -> fields
                route.page == Page.VISIT && rows.size == 1 ->
                    remainingVisitFields(fields, rows.first())
                else -> emptyMap()
            }
        workspace.enqueue(rows, route.draft, if (keep.isEmpty()) null else Record(keep))
        clearForm()
        finishSave(rows, destination)
    }

    suspend fun finishSave(rows: List<Record>, destination: Route) {
        try {
            workspace.sync(interrupt = false)
        } catch (e: IOException) {
            if (!workspace.signedIn || workspace.updateRequired) throw e
        }
        val waiting = workspace.queue.filter { item -> rows.any { it.id == item.id } }
        waiting
            .firstOrNull { it.has("error") }
            ?.let { refused ->
                open(Route(Page.SYNC, refused.id), replace = destination.page == Page.REPORT)
                return
            }
        notice =
            if (waiting.isEmpty()) CommonStrings.saved
            else if (waiting.all { it.has("speech_after") }) MediaStrings.waiting
            else SyncStrings.saved
        open(
            if (waiting.isNotEmpty() && destination.page == Page.REPORT)
                Route(Page.SYNC, waiting.first().id)
            else destination,
            replace = true,
        )
        if (route == destination && deliveredReport(route, record, rows, waiting.isNotEmpty())) {
            notice = ""
            reportDelivered = true
        }
    }

    fun submit(row: Record, destination: Route = route) = perform { save(listOf(row), destination) }

    private fun prepare(list: Record) {
        val shelf = workspace.manuals
        val units = manualAssignments(list.rows("items"), user.id)
        if (shelf.assigned == units && preparing?.isActive == true) return
        preparing?.cancel()
        shelf.assigned = units
        if (!foreground || units.isEmpty()) return
        preparing =
            viewModelScope.launch {
                try {
                    shelf.load()
                } catch (_: Exception) {
                    return@launch
                }
                var started = false
                for (unit in units) {
                    if (shelf.state.recent(unit.model)) continue
                    if (started) delay(1000)
                    if (
                        !isActive ||
                            !foreground ||
                            workspace.offline ||
                            !workspace.signedIn ||
                            workspace.updateRequired ||
                            shelf !== workspace.manuals ||
                            units != shelf.assigned
                    )
                        return@launch
                    started = true
                    try {
                        shelf.fetch(unit, workspace)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        if (!workspace.signedIn) {
                            streamFailed(e)
                            return@launch
                        }
                    }
                }
            }
    }

    fun saveManuals(unit: ManualUnit) {
        if (!foreground) return
        val shelf = workspace.manuals
        viewModelScope.launch {
            if (!foreground || shelf !== workspace.manuals) return@launch
            try {
                shelf.fetch(unit, workspace)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!workspace.signedIn) streamFailed(e)
            }
        }
    }

    fun otherModels() = perform {
        val data =
            workspace.get(query("/equipment-models", "q" to field("modelQuery")), save = false)
        modelOptions = data.rows("items")
        if (modelOptions.isEmpty()) notice = JobStrings.noModels
    }

    fun clearManualSearch() {
        if (route.page != Page.LIBRARY) return
        clearSearchInput("q")
        listOf("kind", "document", "jump").forEach { set(it, "") }
    }

    fun turnPage(id: String) = perform {
        open(Route(Page.DOCUMENT, id, route.context), replace = true)
    }
}
