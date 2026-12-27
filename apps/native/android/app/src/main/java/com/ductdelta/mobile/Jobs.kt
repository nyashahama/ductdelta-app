package com.ductdelta.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import java.time.Instant

fun Record.title() =
    str("site_name").ifBlank { str("manufacturer_text").ifBlank { "Unit to identify" } }

fun String.words() = replace("_", " ").replaceFirstChar { it.uppercase() }

fun FieldModel.required(key: String, label: String) =
    field(key).ifEmpty { throw ServiceError(0, "Enter $label.") }

@Composable
private fun FieldModel.DayHeader(
    jobs: List<Record>,
    labels: Map<String, WorkLabel>,
    hasMore: Boolean,
) {
    val count =
        if (hasMore) "All jobs" else if (jobs.size == 1) "1 job" else jobs.size.toString() + " jobs"
    var expanded by remember { mutableStateOf(false) }
    val short =
        LocalWindowInfo.current.containerSize.height <
            with(LocalDensity.current) { 400.dp.roundToPx() }
    val datePattern = if (short) "EEE, d MMM" else "EEEE, d MMMM"
    val buttonPadding =
        if (short) PaddingValues(horizontal = 8.dp, vertical = 4.dp)
        else ButtonDefaults.TextButtonContentPadding
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) {
                Kicker(
                    if (dayCheck != null) "Checking saved jobs"
                    else format(Instant.now().toString(), datePattern)
                )
            }
            TextButton(
                { go(Page.HISTORY, context = field("assigned")) },
                Modifier.heightIn(min = 48.dp),
                contentPadding = buttonPadding,
            ) {
                Copy("History", Blue, 16, true)
            }
        }
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(Modifier.weight(1f)) { Heading("Your day", 30) }
            if (jobs.isNotEmpty())
                Box {
                    TextButton(
                        { expanded = true },
                        Modifier.heightIn(min = 48.dp).semantics {
                            contentDescription = "Choose job"
                        },
                        contentPadding = buttonPadding,
                        colors = ButtonDefaults.textButtonColors(containerColor = Sky),
                    ) {
                        Copy(count, OnSecondary, 15, true)
                        Icon(Icons.Default.ArrowDropDown, null, tint = OnSecondary)
                    }
                    DropdownMenu(expanded, { expanded = false }, containerColor = White) {
                        for (job in jobs) DropdownMenuItem(
                            text = {
                                val title =
                                    labels[job.id]?.picker.orEmpty().ifBlank {
                                        job.str("reported_fault")
                                    }
                                Copy(title.ifBlank { "Work order" }, Ink)
                            },
                            onClick = {
                                expanded = false
                                go(Page.JOB, job.id)
                            },
                        )
                        if (hasMore)
                            DropdownMenuItem(
                                text = { Copy("Show more", Blue, 16, true) },
                                onClick = {
                                    expanded = false
                                    more()
                                },
                            )
                    }
                }
            IconButton(
                { go(Page.PROFILE) },
                Modifier.size(48.dp).semantics { contentDescription = "Open profile" },
            ) {
                TechnicianBadge()
            }
        }
    }
}

@Composable
fun FieldModel.Jobs() {
    val scope = field("assigned").ifBlank { "me" }
    val jobs = listJobs(record.rows("items"), workspace.queue, Page.DAY, "", false)
    val labels = workLabels(jobs.map { workspace.withJobSite(it) }, zone)
    DayHeader(jobs, labels, record.str("next_cursor").isNotBlank())
    if (!workspace.earlierClear)
        Link("Review earlier work", Icons.Default.Refresh, "Earlier version of DuctDelta") {
            go(Page.SYNC)
        }
    if (lead) {
        Link("Lead inbox", Icons.Default.Email) { go(Page.INBOX) }
        Options(listOf("me" to "My work", "anyone" to "All jobs"), scope) {
            search(if (it == "anyone") teamDayPath else dayPath)
        }
    }
    if (dayCheck == null && record.flag("saved") && jobs.isNotEmpty())
        Copy("Showing saved jobs.", Blue, 15, true)
    if (jobs.isEmpty() && !busy) {
        Heading(
            if (workspace.offline || record.flag("saved")) "No saved jobs here"
            else "No visits scheduled"
        )
        Copy("Refresh to check for assignments or start a new job.")
        Action("New job", icon = Icons.Default.Add) { go(Page.NEW) }
        if (!workspace.offline) Action("Refresh schedule", false) { resume() }
    }
    if (dayOrder.id.isNotEmpty()) ActiveDay(dayOrder)
    val active = jobs.filter { it.str("status") == "in_progress" && it.id != dayOrder.id }
    val waiting = jobs.filter { it.str("status") !in listOf("closed", "cancelled", "in_progress") }
    val recent = jobs.filter { it.str("status") in listOf("closed", "cancelled") }
    if (active.isNotEmpty()) Kicker("In progress   /   " + active.size, Muted)
    active.forEach { JobTile(it, labels[it.id]?.detail.orEmpty()) }
    if (waiting.isNotEmpty()) Kicker("Open jobs   /   " + waiting.size, Muted)
    waiting.forEach { JobTile(it, labels[it.id]?.detail.orEmpty()) }
    if (recent.isNotEmpty()) Kicker("Recently finished", Muted)
    recent.forEach { JobTile(it, labels[it.id]?.detail.orEmpty()) }
    if (record.str("next_cursor").isNotBlank()) Action("Show more", false) { more() }
}

@Composable
fun FieldModel.JobTile(job: Record, distinct: String) {
    val asset = workspace.withJobSite(job).obj("asset")
    Panel(Mist, { go(Page.JOB, job.id) }) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) {
                Kicker(joined(job.str("external_ref"), jobStatus(job, workspace.offline)), Blue)
            }
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = Ink)
        }
        Heading(asset.title(), 21, Ink)
        Copy(asset.str("site_address"), Muted, 15)
        Copy(job.str("reported_fault").take(140), Ink, 17)
        Copy(asset.equipment, Muted, 15)
        val time =
            distinct.ifBlank { format(job.str("closed_at").ifBlank { job.str("opened_at") }) }
        Copy(joined(assignedToLabel(job, user.id), time), Muted, 14)
        val item = workspace.corrections(job.id).firstOrNull()
        if (item != null) Action("Open unsent report") { go(Page.CORRECT, item.id, item.job) }
    }
}

@Composable
fun FieldModel.EarlierSafety() {
    val log = safetyLog(record)
    if (log != null || record.flag("_safety_reported"))
        Alert(
            "A safety concern was reported during an earlier diagnosis. Check the original equipment and consult your lead.",
            true,
        )
    if (log != null)
        Link("Review safety concern", Icons.Default.Warning, format(log.str("ended_at"))) {
            go(Page.LOG, log.id, record.id)
        }
}

@Composable
private fun FieldModel.UnitManualLink(id: String, unit: Record) {
    val target = unitManualRoute(id, unit)
    if (target != null)
        Link(
            "Unit manuals",
            Icons.AutoMirrored.Filled.List,
            workspace.manuals.state.summary(unit).orEmpty(),
        ) {
            go(Page.LIBRARY, target.id, target.context)
        }
    else {
        Copy("No matching manuals for this unit.", Muted, 15)
        ManualHelp()
    }
}

@Composable
fun FieldModel.WorkOrder() {
    val job = record
    val id = route.id
    val asset = workspace.withJobSite(job).obj("asset")
    val session = job.obj("session")
    val version = job.int("version")
    val active = session.str("status") in listOf("active", "concluded")
    when (route.page) {
        Page.NEW -> NewJobForm()
        Page.JOB -> {
            val mine = assignedWork(job, user.id)
            val menu = workspace.jobActions(job)
            Kicker(joined(job.str("external_ref"), menu.status))
            Heading(asset.title(), 29)
            SiteAddressRow(asset.str("site_address"))
            Panel {
                Kicker("Reported issue")
                Copy(job.str("reported_fault").ifBlank { "No issue recorded" }, Ink, 19, true)
                Copy(joined(assignedToLabel(job, user.id), format(job.str("opened_at"))), size = 15)
                if (asset.id.isNotBlank() && job.flag("pending"))
                    Copy(asset.equipment, Ink, 16, true)
                else if (asset.id.isNotBlank())
                    Link(asset.equipment, Icons.Default.Build, "Unit details and history") {
                        go(Page.UNIT, asset.id)
                    }
            }
            if (menu.refusalID.isNotEmpty())
                Link(menu.reviewLabel, Icons.Default.Warning) { go(Page.SYNC, menu.refusalID) }
            workspace.queue
                .firstOrNull {
                    it.str("resource_id") == id && workspace.repairComparison(it) != null
                }
                ?.let { row ->
                    Link("Review unsent report", Icons.Default.Warning) { go(Page.SYNC, row.id) }
                }
            val item = workspace.corrections(id).firstOrNull()
            if (item != null) {
                Action("Open unsent report") { go(Page.CORRECT, item.id, item.job) }
                if (item.session.isNotEmpty())
                    Link("Visit log") { go(Page.LOG, item.session, item.job) }
            } else if (job.flag("pending")) {
                val target = workspace.firstUnitRepairRoute(job)
                val matchingUnit = workspace.unitReplacement(id)
                if (job.flag("can_identify")) {
                    Copy("Saved on this phone. Identify the equipment now or after sync.")
                    Action("Identify unit") { go(Page.IDENTIFY, id, version = version) }
                } else if (target != null) {
                    Copy("Saved on this phone. The repair will sync after the job and unit.")
                    Action(
                        if (workspace.drafts.has(target.draft)) "Resume repair draft"
                        else "Record repair"
                    ) {
                        go(Page.REPAIR, target.id, target.context, target.version)
                    }
                    Action("Check sync", false) { go(Page.SYNC) }
                } else if (matchingUnit != null) {
                    Copy(
                        "This serial number is already on file. Compare the sites before linking the unit."
                    )
                    Action("Review matching unit") { go(Page.SYNC, matchingUnit.creation.id) }
                } else {
                    Alert(
                        if (job.flag("refused")) "Review changes that couldn’t sync."
                        else "Saved on this phone. Sync before continuing."
                    )
                    Action("Check sync", false) { go(Page.SYNC) }
                }
            }
            EarlierSafety()
            if (!results.flag("blocked") && results.obj("pending").has("result"))
                PlanSummary(results)
            if (mine && !job.flag("pending")) {
                val repairs = workspace.repairLinks(job)
                if (job.str("asset_id").isNotEmpty() && asset.id.isEmpty())
                    Alert("Unit details unavailable. Refresh before continuing.")
                else if (asset.id.isNotEmpty()) {
                    if (active)
                        Action(
                            if (session.str("status") == "concluded") "Review diagnosis"
                            else "Continue diagnosis"
                        ) {
                            go(Page.VISIT, session.id, id)
                        }
                    else Action("Start diagnosis") { go(Page.START, id, asset.id, version) }
                    Action(repairs.title, false) { go(Page.REPAIR, id, asset.id, version) }
                    UnitManualLink(job.str("asset_id"), asset)
                    if (
                        !active &&
                            job.strings("fix_record_ids").isEmpty() &&
                            job.str("fix_record_id").isEmpty()
                    )
                        Link("Change unit", Icons.Default.Edit) {
                            go(Page.IDENTIFY, id, version = version)
                        }
                }
                for (source in repairs.earlier) {
                    Link(
                        if (asset.id.isEmpty()) "View repair draft" else "Earlier repair draft",
                        Icons.Default.Build,
                        if (source.context == asset.id) "Review saved work" else "Check unit",
                    ) {
                        go(Page.REPAIR, source.id, source.context, source.version)
                    }
                }
                if (asset.id.isEmpty() && job.str("asset_id").isEmpty())
                    Action("Identify unit") { go(Page.IDENTIFY, id, version = version) }
            }
            workspace.planRoute(job, id)?.let { target ->
                val title =
                    if (workspace.drafts.has(target.draft)) "Continue follow-up draft"
                    else if (results.obj("pending").has("result")) "Review follow-up"
                    else "Leave a follow-up"
                Link(title, Icons.Default.DateRange) {
                    go(Page.PLAN, id, target.context, target.version)
                }
            }
            HistoryLinks()
            if (
                (!active || !mine) &&
                    session.str("status") != "abandoned" &&
                    session.str("job_id") == id &&
                    validEditID(session.id)
            )
                Link("Diagnosis log", Icons.AutoMirrored.Filled.List) {
                    go(Page.LOG, session.id, id)
                }
            if (!mine && asset.id.isNotEmpty()) UnitManualLink(job.str("asset_id"), asset)
            VisitLinks(visitIndex(id, job.rows("ended_diagnoses"), session, zone))
        }
        Page.UNIT -> {
            Kicker(job.title())
            Heading(job.equipment, 27)
            if (route.context != "history") {
                SiteAddressRow(job.str("site_address"))
                Copy(joined(job.str("refrigerant"), job.str("voltage"), job.str("installed_on")))
                if (job.str("nameplate_photo_key").isNotEmpty()) {
                    var gallery by remember(id) { mutableStateOf<PhotoGallery?>(null) }
                    Link("View nameplate", Icons.Default.Search) {
                        gallery = PhotoGallery.nameplate(id)
                    }
                    gallery?.let { EvidenceViewer(it) { gallery = null } }
                }
                UnitManualLink(id, job)
            }
            Heading("Service history")
            if (job.rows("history").isEmpty()) Copy("No previous visits.")
            job.rows("history").forEach { item ->
                Panel {
                    Kicker(joined(format(item.str("opened_at")), item.str("status").words()))
                    Copy(item.str("reported_fault"), Ink, 17, true)
                    Copy(item.str("root_cause"))
                    if (item.flag("can_open_job"))
                        Link("View job") { go(Page.JOB, item.str("job_id")) }
                    if (item.str("fix_record_id").isNotEmpty())
                        Link("View report") { go(Page.REPORT, item.str("fix_record_id")) }
                }
            }
        }
        Page.START -> StartVisit()
        Page.IDENTIFY -> Identify()
        else -> Unit
    }
}

@Composable
private fun FieldModel.RequestAction(
    title: String,
    primary: Boolean = true,
    icon: ImageVector? = null,
    enabled: Boolean = true,
    shortLabel: String? = null,
    onClick: () -> Unit,
) {
    val control = RetryAction(title, actionWait, enabled && !busy)
    Action(
        control.label,
        primary,
        icon,
        enabled = control.enabled,
        shortLabel =
            shortLabel?.let {
                if (actionWait > 0) RetryAction(it.substringBefore(' '), actionWait).label else it
            },
    ) {
        if (actionWait == 0 && !busy) onClick()
    }
}

@Composable
fun FieldModel.StartFooter(brief: Boolean, tight: Boolean) {
    fun choice() = startAction(route, record, results, user.id, workspace.queue, fields)
    val action = choice()
    if (action == StartAction.HIDDEN) return
    androidx.compose.material3.HorizontalDivider(color = Border)
    Box(Modifier.widthIn(max = 680.dp).fillMaxWidth().padding(12.dp, if (tight) 2.dp else 6.dp)) {
        when (action) {
            StartAction.BEGIN ->
                RequestAction(
                    "Start diagnosis",
                    enabled = issueText.isNotBlank(),
                    shortLabel = if (brief) "Start diagnosis" else null,
                ) {
                    if (choice() == StartAction.BEGIN) startDiagnosis()
                }
            StartAction.ADD ->
                RequestAction(
                    "Add new observations to visit",
                    shortLabel = if (brief) "Add to visit" else null,
                ) {
                    if (choice() == StartAction.ADD) addToCurrent()
                }
            StartAction.HIDDEN -> Unit
        }
    }
}

@Composable
private fun FieldModel.StartVisit() {
    val asset = record.obj("asset")
    if (route.context != asset.id || record.str("status") !in listOf("open", "in_progress")) {
        Alert("The unit or job changed. Review the work order.")
        return
    }
    EarlierSafety()
    Heading(asset.title())
    Copy(asset.equipment)
    if (!asset.flag("has_manuals"))
        Alert(
            "There’s no matching manual. Suggested checks are unverified. Check the model and use verified references only."
        )
    val existing = record.obj("session")
    val comparing = existing.str("status") in listOf("active", "concluded")
    if (comparing) {
        if (results.id != existing.id) {
            Alert("Review the current visit before continuing.")
            RequestAction("Reload visit") { perform { load() } }
            return
        }
        Panel(Sky) {
            Kicker("Diagnosis already started")
            Copy(
                results
                    .rows("events")
                    .firstOrNull { it.str("kind") == "symptom" }
                    ?.obj("payload")
                    ?.str("text")
                    .orEmpty(),
                Ink,
                17,
                true,
            )
            Copy("Compare the original issue with your unsent observations below.")
        }
    }
    val entry = issueEntry
    Input(
        "symptom",
        if (comparing) "Your observation" else "Confirm the symptom",
        "Describe what you noticed",
        3,
        initialValue = entry.reported,
    )
    if (entry.needsConfirmation)
        Confirm("Use reported issue", entry.prompt, primary = false) {
            set("symptom", entry.reported)
        }
    else if (entry.canRestore)
        Action("Use reported issue", false) { set("symptom", entry.reported) }
    if (!comparing && !reviewingAudio(fields) && field("issueAudio").isEmpty())
        Voice(VoicePurpose.SYMPTOM) { bytes, _ -> transcribe(bytes) }
    if (reviewingAudio(fields)) {
        if (fields["transcript"] != null && field("pendingAudio").isNotBlank()) {
            val review = transcriptReview
            Input("transcript", "Review transcription", lines = 3, inlineWarning = review.warning)
            Copy(
                if (comparing) "Only approved words can be added to this visit."
                else
                    "Review the words before you attach the recording. You can keep the text and remove the audio."
            )
            if (review.offersAppend) {
                Action("Append to symptom", false, enabled = review.canAppend) {
                    approveVoice(true)
                }
            }
            val prompt = review.replacePrompt
            if (prompt != null) {
                Confirm("Replace symptom", prompt, primary = false) {
                    approveVoice(false, confirmed = true)
                }
            } else {
                Action(
                    if (review.offersAppend) "Replace symptom" else "Use transcription",
                    false,
                    enabled = review.canUse,
                ) {
                    approveVoice(false)
                }
            }
        } else if (!comparing) {
            Copy(
                "Recording saved on this phone. Retry to get a transcript, or discard it and type the issue."
            )
            RequestAction("Retry transcription") { transcribe() }
        }
        Link("Discard recording and type", danger = true) {
            removeIssueAudio()
            focusIssue = !reviewingAudio(fields)
        }
        return
    }
    if (field("issueAudio").isNotEmpty()) {
        Copy(
            if (comparing) "Only the reviewed text can be added to an existing visit."
            else "Reviewed audio will be attached to the symptom.",
            Ink,
        )
        Link("Remove audio and keep text") { removeIssueAudio() }
    }
    val photos = issuePhotos(fields)
    var current by remember(route) { mutableIntStateOf(0) }
    var previousCount by remember(route) { mutableIntStateOf(photos.size) }
    val newPhoto = remember(route) { BringIntoViewRequester() }
    LaunchedEffect(photos.size) {
        val added = photos.size > previousCount
        previousCount = photos.size
        if (added) {
            current = photos.lastIndex
            withFrameNanos {}
            newPhoto.bringIntoView()
        }
    }
    if (photos.isNotEmpty()) {
        val index = minOf(current, photos.lastIndex)
        val slot = photos[index]
        val file = field("_" + slot)
        val compact =
            LocalWindowInfo.current.containerSize.height <
                with(LocalDensity.current) { 650.dp.roundToPx() }
        val preview = workspace.draftGallery(route, file)
        Box(Modifier.fillMaxWidth().bringIntoViewRequester(newPhoto)) {
            Panel {
                Kicker("Photo " + (index + 1) + " of " + photos.size)
                if (preview != null) {
                    Box(
                        Modifier.fillMaxWidth().height(if (compact) 148.dp else 218.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        MediaImage(file, "", draft = preview)
                    }
                } else Copy("This draft photo is unavailable. Remove it and choose another.")
                if (photos.size > 1)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(Modifier.weight(1f)) {
                            Action("Previous", false, enabled = index > 0) { current = index - 1 }
                        }
                        Box(Modifier.weight(1f)) {
                            Action("Next", false, enabled = index < photos.lastIndex) {
                                current = index + 1
                            }
                        }
                    }
                Link("Remove photo " + (index + 1), danger = true) {
                    saveIssueFields(removingPhoto(fields, slot))
                    current = maxOf(0, index - 1)
                }
            }
        }
    }
    if (photos.size < 10 && (!comparing || results.str("status") == "active")) {
        Photo(PhotoPurpose.Issue)
    }
    if (comparing) {
        Confirm("Continue without adding", "Discard this unsent issue and its photos?", true) {
            perform { finishStart(existing.id) }
        }
    } else {
        val report = workspace.drafts.obj(manualRepair.draft).str("symptom")
        if (photos.isNotEmpty() || field("issueAudio").isNotBlank())
            Copy(
                "A repair without diagnosis uses the text only. Your photos and recording stay in this draft."
            )
        if (report.isNotBlank() && field("symptom").isNotBlank() && report != field("symptom"))
            Confirm(
                "Close without diagnosis",
                "Replace the symptom in the saved repair draft? Other report fields will stay as entered.",
                primary = false,
            ) {
                closeWithoutDiagnosis()
            }
        else Action("Close without diagnosis", false) { closeWithoutDiagnosis() }
    }
}

@Composable
private fun FieldModel.MatchReview(unit: Record) {
    Heading("This serial is already on file")
    Copy("Compare the site and equipment before linking this job to the existing unit.")
    if (results.flag("saved")) Copy("Showing a match saved on this phone.", Blue, 15, true)
    if (
        field("site").isNotBlank() &&
            (field("site") != field("selectedSite") || field("siteId") != unit.str("site_id"))
    ) {
        Alert(
            "You entered " +
                joined(field("site"), field("address")) +
                ". Linking uses the site on file."
        )
    }
    if (results.flag("model_changed"))
        Alert("The model on file differs from " + field("model") + ". Check the nameplate.")
    if (
        plateFlag("manufacturer") != null ||
            plateFlag("serial") != null ||
            plateFlag("model") != null
    )
        Alert("Check the manufacturer, model and serial against the original photo.")
    Panel {
        Kicker("Unit on file")
        Heading(unit.title(), 21)
        Copy(unit.str("site_address"))
        androidx.compose.foundation.text.selection.SelectionContainer {
            Copy(unit.equipment, Ink, 18, true)
        }
        Copy(joined(unit.str("refrigerant"), unit.str("voltage")))
    }
    if (field("_plate").isNotEmpty()) {
        Kicker("Your nameplate photo")
        MediaImage(field("_plate"), "", local = true)
    }
    Action("Link this unit") { confirmUnitMatch(unit) }
    Action("Check my entries", false) { results = obj() }
}

@Composable
private fun FieldModel.Identify() {
    val id = route.id
    if (
        record.int("version") != route.version ||
            (record.flag("pending") && !record.flag("can_identify"))
    ) {
        Alert("This job changed. Review it before selecting equipment.")
        return
    }
    if (results.flag("unit_match")) {
        results.rows("items").firstOrNull()?.let { MatchReview(it) }
        return
    }
    val mode =
        field("mode").ifEmpty {
            if (workspace.offline || field("_plate").isNotEmpty()) "new" else "existing"
        }
    Options(listOf("existing" to "Find unit", "new" to "Add unit"), mode) {
        set("mode", it)
        results = obj()
    }
    fun identifySearch(path: String) {
        if (actionWait > 0 || busy) return
        // Falling back to saved matches can change connectivity mid-search.
        fields = fields + ("mode" to mode)
        search(path)
    }
    if (mode == "existing") {
        val find = { identifySearch(query("/assets", "q" to field("unit"), "limit" to "50")) }
        Input("unit", "Site, model or serial", onSearch = find)
        if (results.flag("saved")) Copy("Showing only units saved on this phone.", Blue, 15, true)
        RequestAction(
            if (results.flag("saved")) "Retry full list" else "Find units",
            icon = Icons.Default.Search,
            onClick = find,
        )
        results.rows("items").forEach { asset ->
            Panel {
                Heading(asset.title(), 20)
                Copy(asset.equipment)
                Copy(asset.str("site_address"))
                Action("Use this unit", false) {
                    submit(
                        change(id, "/jobs/$id", obj("asset_id" to asset.id), "PATCH", route.version)
                            .put("unit_preview", asset),
                        Route(Page.JOB, id),
                    )
                }
            }
        }
    } else {
        if (field("_plate").isNotEmpty()) {
            MediaImage(field("_plate"), "", local = true)
            Copy("Photo saved with this unit. Check the label and correct any details.")
            RequestAction("Read nameplate", false) { perform { readPlate() } }
            Confirm(
                "Remove photo",
                "Remove this label and its equipment details? The selected site stays.",
                true,
            ) {
                removePlate()
            }
            Copy("Taking or choosing another photo replaces these equipment details after review.")
        }
        Photo(PhotoPurpose.Nameplate)
        Input("site", "Site name")
        if (results.flag("saved")) Copy("Showing only sites saved on this phone.", Blue, 15, true)
        RequestAction(
            if (results.flag("saved")) "Retry full list" else "Find existing sites",
            false,
        ) {
            identifySearch(query("/sites", "q" to field("site"), "limit" to "50"))
        }
        results
            .rows("items")
            .filter { it.has("name") }
            .forEach { site ->
                Link(site.str("name"), Icons.Default.Place, site.str("address")) {
                    newSiteFields(site).forEach { (key, value) -> set(key, value) }
                    results = obj()
                }
            }
        val existing = field("siteId").isNotBlank() && field("selectedSite") == field("site")
        if (existing) Copy("Existing site selected", Blue) else Input("address", "New site address")
        Input("manufacturer", "Manufacturer")
        plateFlag("manufacturer")?.let { Alert(it) }
        Input("model", "Model")
        plateFlag("model")?.let { Alert(it) }
        RequestAction("Match model to manuals", false) {
            identifySearch(
                query(
                    "/equipment-models",
                    "q" to "${field("manufacturer")} ${field("model")}".trim(),
                )
            )
        }
        results
            .rows("items")
            .filter { it.has("family") }
            .forEach { model ->
                Link(joined(model.str("manufacturer"), model.str("family"))) {
                    set("modelId", model.id)
                    set("matched", field("manufacturer") + "|" + field("model"))
                    results = obj()
                }
            }
        val matched =
            field("matched") == field("manufacturer") + "|" + field("model") &&
                field("modelId").isNotBlank()
        if (matched) Copy("Model matched", Blue)
        Input("serial", "Serial number")
        plateFlag("serial")?.let { Alert(it) }
        Input("refrigerant", "Refrigerant")
        plateFlag("refrigerant")?.let { Alert(it) }
        Input("voltage", "Voltage")
        plateFlag("voltage")?.let { Alert(it) }
        Confirm(
            "Confirm equipment",
            "Check the site, model and serial on the unit before linking it.",
        ) {
            perform {
                if (reviewUnitMatch()) return@perform
                val site = if (existing) field("siteId") else uuid7()
                val asset = uuid7()
                val rows = mutableListOf<Record>()
                if (!existing)
                    rows.add(
                        change(
                            id,
                            "/sites",
                            obj(
                                "id" to site,
                                "name" to required("site", "the site"),
                                "address" to field("address"),
                            ),
                        )
                    )
                rows.add(
                    change(
                        id,
                        "/assets",
                        obj(
                            "id" to asset,
                            "site_id" to site,
                            "manufacturer_text" to required("manufacturer", "the manufacturer"),
                            "model_text" to required("model", "the model"),
                            "serial" to field("serial").ifBlank { null },
                            "voltage" to field("voltage").ifBlank { null },
                            "nameplate_photo_key" to field("plate").ifBlank { null },
                            "equipment_model_id" to if (matched) field("modelId") else null,
                            "refrigerant" to field("refrigerant").ifBlank { null },
                        ),
                    )
                )
                rows.add(
                    change(id, "/jobs/$id", obj("asset_id" to asset), "PATCH", route.version)
                        .put(
                            "unit_preview",
                            rows
                                .last()
                                .obj("body")
                                .adding(
                                    obj(
                                        "site_name" to field("site"),
                                        "site_address" to field("address"),
                                    )
                                ),
                        )
                )
                save(rows, Route(Page.JOB, id))
            }
        }
    }
    if (results.has("items") && results.rows("items").isEmpty())
        Copy(
            if (results.flag("saved")) "No saved matches. Reconnect to search the full list."
            else "No matches found."
        )
    val cursor = results.str("next_cursor")
    if (results.flag("saved") && cursor.startsWith("saved-")) {
        Action("More saved results", false) { search("", true) }
    } else if (cursor.isNotEmpty()) {
        RequestAction("More results", false) { search("", true) }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FieldModel.SiteAddressRow(address: String) {
    val site = siteAddress(address) ?: return
    val context = LocalContext.current
    val opener = LocalUriHandler.current
    var feedback by remember(route, site) { mutableStateOf("") }
    Column(Modifier.fillMaxWidth()) {
        SelectionContainer { Copy(site.text) }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(
                onClick = {
                    feedback = ""
                    runCatching { opener.openUri(site.maps) }
                        .onFailure {
                            feedback =
                                "Couldn’t open Maps. Copy the address and paste it into your map app."
                        }
                },
                modifier = Modifier.heightIn(min = 48.dp),
                enabled = !busy,
            ) {
                Icon(Icons.Default.LocationOn, null, Modifier.size(18.dp), tint = OnSecondary)
                Spacer(Modifier.width(5.dp))
                Copy("Open in Maps", OnSecondary, 15, true)
            }
            TextButton(
                onClick = {
                    feedback =
                        if (copyLocally(context, site.text)) "Address copied"
                        else "Couldn’t copy. Hold the address to select it."
                },
                modifier = Modifier.heightIn(min = 48.dp),
                enabled = !busy,
            ) {
                Copy("Copy address", OnSecondary, 15, true)
            }
        }
        Copy(feedback, Ink, 15, true, Modifier.semantics { liveRegion = LiveRegionMode.Polite })
    }
}
