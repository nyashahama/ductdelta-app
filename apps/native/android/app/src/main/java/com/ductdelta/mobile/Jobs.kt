package com.ductdelta.mobile

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.sp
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
    str("site_name").ifBlank { str("manufacturer_text").ifBlank { JobStrings.needsUnit } }

fun String.words() = replace("_", " ").replaceFirstChar { it.uppercase() }

fun FieldModel.required(key: String, label: String) =
    field(key).ifEmpty { throw ServiceError(0, CommonStrings.enter(label)) }

@Composable
internal fun shortDayHeader() =
    LocalWindowInfo.current.containerSize.height < with(LocalDensity.current) { 400.dp.roundToPx() }

@Composable
internal fun FieldModel.compactDayTools(): Boolean {
    val window = LocalWindowInfo.current.containerSize
    return route.page == Page.DAY && !canBack && record.length() > 0 &&
        window.height > window.width && window.height < with(LocalDensity.current) { 700.dp.roundToPx() }
}

@Composable
internal fun FieldModel.DayTools(inToolbar: Boolean) {
    val short = inToolbar || shortDayHeader()
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        BoxWithConstraints(Modifier.weight(1f)) {
            if (dayCheck != null) Kicker(DayStrings.checkingSaved)
            else {
                val now = Instant.now().toString()
                val full = format(now, "EEEE, d MMMM")
                // The uppercase 12 sp monospaced date occupies just under 8 sp per character.
                val available = maxWidth / with(LocalDensity.current) { 8.sp.toDp() }
                val visible = when {
                    !short && available >= full.length -> full
                    available >= 11 -> format(now, "EEE, d MMM")
                    else -> format(now, "d MMM")
                }
                Box(Modifier.clearAndSetSemantics { contentDescription = full }) { Kicker(visible) }
            }
        }
        TextButton(
            { go(Page.HISTORY, context = field("assigned")) },
            Modifier.heightIn(min = 48.dp),
            contentPadding =
                if (short) PaddingValues(horizontal = 8.dp, vertical = 4.dp)
                else ButtonDefaults.TextButtonContentPadding,
        ) {
            Copy(Page.HISTORY.title, Blue, 16, true)
        }
    }
}

@Composable
private fun FieldModel.DayHeader(
    jobs: List<Record>,
    labels: Map<String, WorkLabel>,
    hasMore: Boolean,
) {
    val count = if (hasMore) SearchStrings.allJobs else DayStrings.jobs(jobs.size)
    var expanded by remember { mutableStateOf(false) }
    val compact = compactDayTools()
    val short = compact || shortDayHeader()
    val buttonPadding =
        if (short) PaddingValues(horizontal = 8.dp, vertical = 4.dp)
        else ButtonDefaults.TextButtonContentPadding
    Column(Modifier.fillMaxWidth()) {
        if (!compact) DayTools(inToolbar = false)
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(Modifier.weight(1f)) { Heading(DayStrings.title, 30) }
            if (jobs.isNotEmpty())
                Box {
                    TextButton(
                        { expanded = true },
                        Modifier.heightIn(min = 48.dp).semantics {
                            contentDescription = DayStrings.chooseJob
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
                                Copy(title.ifBlank { Page.JOB.title }, Ink)
                            },
                            onClick = {
                                expanded = false
                                go(Page.JOB, job.id)
                            },
                        )
                        if (hasMore)
                            DropdownMenuItem(
                                text = { Copy(CommonStrings.showMore, Blue, 16, true) },
                                onClick = {
                                    expanded = false
                                    more()
                                },
                            )
                    }
                }
            IconButton(
                { go(Page.PROFILE) },
                Modifier.size(48.dp).semantics { contentDescription = DayStrings.openProfile },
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
        Link(DayStrings.reviewEarlier, Icons.Default.Refresh, DayStrings.earlierVersion) {
            go(Page.SYNC)
        }
    if (lead) {
        Link(Page.INBOX.title, Icons.Default.Email) { go(Page.INBOX) }
        Options(listOf("me" to SearchStrings.mine, "anyone" to SearchStrings.allJobs), scope) {
            search(if (it == "anyone") teamDayPath else dayPath)
        }
    }
    if (dayCheck == null && record.flag("saved") && jobs.isNotEmpty())
        Copy(DayStrings.showingSaved, Blue, 15, true)
    if (jobs.isEmpty() && !busy) {
        Heading(
            if (workspace.offline || record.flag("saved")) DayStrings.noSaved else DayStrings.empty
        )
        Copy(if (workspace.offline) DayStrings.emptyOffline else DayStrings.tryAgain)
        Action(Page.NEW.title, icon = Icons.Default.Add) { go(Page.NEW) }
        if (!workspace.offline) Action(DayStrings.refresh, false) { resume() }
    }
    if (dayOrder.id.isNotEmpty()) ActiveDay(dayOrder, labels[dayOrder.id])
    val active = jobs.filter { it.str("status") == "in_progress" && it.id != dayOrder.id }
    val waiting = jobs.filter { it.str("status") !in listOf("closed", "cancelled", "in_progress") }
    val recent = jobs.filter { it.str("status") in listOf("closed", "cancelled") }
    JobGroup(DayStrings.inProgress, active, labels)
    JobGroup(DayStrings.openJobs, waiting, labels)
    JobGroup(DayStrings.recent, recent, labels)
    if (record.str("next_cursor").isNotBlank()) Action(CommonStrings.showMore, false) { more() }
}

@Composable
private fun FieldModel.JobGroup(title: String, jobs: List<Record>, labels: Map<String, WorkLabel>) {
    if (jobs.isEmpty()) return
    Kicker(DayStrings.group(title, jobs.size), Muted)
    Column {
        jobs.forEachIndexed { index, job ->
            if (index > 0) HorizontalDivider(color = Border)
            JobTile(job, labels[job.id])
        }
    }
}

@Composable
private fun FieldModel.JobTile(job: Record, label: WorkLabel?) {
    val row = workspace.withJobSite(job)
    val unit = visitUnit(row.obj("asset"))
    val context = dayContext(row, label)
    val mine = job.str("assigned_to") == user.id
    val assignment = if (mine && field("assigned") != "anyone") "" else assignedToLabel(job, user.id)
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button) { go(Page.JOB, job.id) }
            .padding(vertical = 14.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Kicker(joined(job.str("external_ref"), jobStatus(job, workspace.offline)))
            Heading(unit.title, 20)
            val issue = singleLine(job.str("reported_fault"))
            if (issue.isNotEmpty())
                Text(
                    issue, color = Ink, fontFamily = Face, fontSize = 16.sp, lineHeight = 22.sp,
                    maxLines = 2, overflow = TextOverflow.Ellipsis,
                )
            if (context.isNotEmpty()) {
                val spoken = dayContext(row, label, spoken = true)
                Copy(context, Muted, 15, modifier = Modifier.clearAndSetSemantics { contentDescription = spoken })
            }
            Copy(joined(assignment, format(job.str("closed_at"))), Muted, 15)
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = Muted)
    }
    workspace.corrections(job.id).firstOrNull()?.let { item ->
        Action(ReportStrings.openUnsent, false) { go(Page.CORRECT, item.id, item.job) }
        Spacer(Modifier.height(12.dp))
    }
}

@Composable
fun FieldModel.EarlierSafety() {
    val log = safetyLog(record)
    if (log != null || record.flag("_safety_reported")) Alert(JobStrings.safetyConcern, true)
    if (log != null)
        Link(JobStrings.reviewConcern, Icons.Default.Warning, format(log.str("ended_at"))) {
            go(Page.LOG, log.id, record.id)
        }
}

@Composable
private fun FieldModel.UnitManualLink(id: String, unit: Record) {
    val target = unitManualRoute(id, unit)
    if (target != null)
        Link(
            JobStrings.manuals,
            Icons.AutoMirrored.Filled.List,
            workspace.manuals.state.summary(unit).orEmpty(),
        ) {
            go(Page.LIBRARY, target.id, target.context)
        }
    else {
        Copy(JobStrings.noManual, Muted, 15)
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
                Kicker(JobStrings.issue)
                Copy(job.str("reported_fault").ifBlank { JobStrings.noIssue }, Ink, 19, true)
                Copy(joined(assignedToLabel(job, user.id), format(job.str("opened_at"))), size = 15)
                if (asset.id.isNotBlank() && job.flag("pending"))
                    Copy(asset.equipment, Ink, 16, true)
                else if (asset.id.isNotBlank())
                    Link(asset.equipment, Icons.Default.Build, JobStrings.history) {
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
                    Link(JobStrings.reviewUnsent, Icons.Default.Warning) { go(Page.SYNC, row.id) }
                }
            val item = workspace.corrections(id).firstOrNull()
            if (item != null) {
                Action(ReportStrings.openUnsent) { go(Page.CORRECT, item.id, item.job) }
                if (item.session.isNotEmpty())
                    Link(Page.LOG.title) { go(Page.LOG, item.session, item.job) }
            } else if (job.flag("pending")) {
                val target = workspace.firstUnitRepairRoute(job)
                val matchingUnit = workspace.unitReplacement(id)
                if (job.flag("can_identify")) {
                    Copy(JobStrings.identifyOffline)
                    Action(Page.IDENTIFY.title) { go(Page.IDENTIFY, id, version = version) }
                } else if (target != null) {
                    Copy(JobStrings.repairOffline)
                    Action(
                        if (workspace.drafts.has(target.draft)) JobStrings.resumeRepair
                        else JobStrings.recordRepair
                    ) {
                        go(Page.REPAIR, target.id, target.context, target.version)
                    }
                    Action(AccountStrings.checkSync, false) { go(Page.SYNC) }
                } else if (matchingUnit != null) {
                    Copy(JobStrings.duplicate)
                    Action(JobStrings.reviewMatch) { go(Page.SYNC, matchingUnit.creation.id) }
                } else {
                    Alert(if (job.flag("refused")) JobStrings.reviewSync else JobStrings.syncFirst)
                    Action(AccountStrings.checkSync, false) { go(Page.SYNC) }
                }
            }
            EarlierSafety()
            if (!results.flag("blocked") && results.obj("pending").has("result"))
                PlanSummary(results)
            if (mine && !job.flag("pending")) {
                val repairs = workspace.repairLinks(job)
                if (job.str("asset_id").isNotEmpty() && asset.id.isEmpty())
                    Alert(JobStrings.refreshUnit)
                else if (asset.id.isNotEmpty()) {
                    if (active)
                        Action(
                            if (session.str("status") == "concluded") JobStrings.reviewDiagnosis
                            else JobStrings.continueDiagnosis
                        ) {
                            go(Page.VISIT, session.id, id)
                        }
                    else Action(Page.START.title) { go(Page.START, id, asset.id, version) }
                    Action(repairs.title, false) { go(Page.REPAIR, id, asset.id, version) }
                    UnitManualLink(job.str("asset_id"), asset)
                    if (
                        !active &&
                            job.strings("fix_record_ids").isEmpty() &&
                            job.str("fix_record_id").isEmpty()
                    )
                        Link(ReadingStrings.changeUnit, Icons.Default.Edit) {
                            go(Page.IDENTIFY, id, version = version)
                        }
                }
                for (source in repairs.earlier) {
                    Link(
                        if (asset.id.isEmpty()) JobStrings.viewDraft else JobStrings.earlierRepair,
                        Icons.Default.Build,
                        if (source.context == asset.id) JobStrings.reviewSaved
                        else JobStrings.checkUnit,
                    ) {
                        go(Page.REPAIR, source.id, source.context, source.version)
                    }
                }
                if (asset.id.isEmpty() && job.str("asset_id").isEmpty())
                    Action(Page.IDENTIFY.title) { go(Page.IDENTIFY, id, version = version) }
            }
            workspace.planRoute(job, id)?.let { target ->
                val title =
                    if (workspace.drafts.has(target.draft)) JobStrings.followUpDraft
                    else if (results.obj("pending").has("result")) JobStrings.reviewFollowUp
                    else JobStrings.leaveFollowUp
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
                Link(JobStrings.log, Icons.AutoMirrored.Filled.List) {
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
                    var gallery by remember(id, workspace.epoch) { mutableStateOf<PhotoGallery?>(null) }
                    Link(JobStrings.nameplate, Icons.Default.Search) {
                        gallery = PhotoGallery.nameplate(id)
                    }
                    gallery?.let { EvidenceViewer(it) { gallery = null } }
                }
                UnitManualLink(id, job)
            }
            Heading(JobStrings.serviceHistory)
            if (job.rows("history").isEmpty()) Copy(JobStrings.noVisits)
            job.rows("history").forEach { item ->
                Panel {
                    Kicker(joined(format(item.str("opened_at")), item.str("status").words()))
                    Copy(item.str("reported_fault"), Ink, 17, true)
                    Copy(item.str("root_cause"))
                    if (item.flag("can_open_job"))
                        Link(ReportStrings.viewJob) { go(Page.JOB, item.str("job_id")) }
                    if (item.str("fix_record_id").isNotEmpty())
                        Link(JobStrings.viewReport) { go(Page.REPORT, item.str("fix_record_id")) }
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
                    Page.START.title,
                    enabled = issueText.isNotBlank(),
                    shortLabel = if (brief) Page.START.title else null,
                ) {
                    if (choice() == StartAction.BEGIN) startDiagnosis()
                }
            StartAction.ADD ->
                RequestAction(
                    IssueStrings.addObservations,
                    shortLabel = if (brief) IssueStrings.addToVisit else null,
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
        Alert(IssueStrings.changed)
        return
    }
    EarlierSafety()
    Heading(asset.title())
    Copy(asset.equipment)
    if (!asset.flag("has_manuals")) Alert(IssueStrings.unverified)
    val existing = record.obj("session")
    val comparing = existing.str("status") in listOf("active", "concluded")
    if (comparing) {
        if (results.id != existing.id) {
            Alert(IssueStrings.checkVisit)
            RequestAction(IssueStrings.reload) { perform { load() } }
            return
        }
        Panel(Sky) {
            Kicker(IssueStrings.started)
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
            Copy(IssueStrings.compare)
        }
    }
    val entry = issueEntry
    Input(
        "symptom",
        if (comparing) IssueStrings.observation else IssueStrings.confirm,
        IssueStrings.describe,
        3,
        initialValue = entry.reported,
    )
    if (entry.needsConfirmation)
        Confirm(IssueStrings.useReported, entry.prompt, primary = false) {
            set("symptom", entry.reported)
        }
    else if (entry.canRestore)
        Action(IssueStrings.useReported, false) { set("symptom", entry.reported) }
    if (!comparing && !reviewingAudio(fields) && field("issueAudio").isEmpty())
        Voice(VoicePurpose.SYMPTOM) { bytes, _ -> transcribe(bytes) }
    if (reviewingAudio(fields)) {
        if (fields["transcript"] != null && field("pendingAudio").isNotBlank()) {
            val review = transcriptReview
            Input(
                "transcript",
                IssueStrings.reviewTranscript,
                lines = 3,
                inlineWarning = review.warning,
            )
            Copy(if (comparing) IssueStrings.approvedOnly else IssueStrings.reviewAudio)
            if (review.offersAppend) {
                Action(IssueStrings.append, false, enabled = review.canAppend) {
                    approveVoice(true)
                }
            }
            val prompt = review.replacePrompt
            if (prompt != null) {
                Confirm(IssueStrings.replace, prompt, primary = false) {
                    approveVoice(false, confirmed = true)
                }
            } else {
                Action(
                    if (review.offersAppend) IssueStrings.replace else IssueStrings.useTranscript,
                    false,
                    enabled = review.canUse,
                ) {
                    approveVoice(false)
                }
            }
        } else if (!comparing) {
            Copy(IssueStrings.saved)
            RequestAction(IssueStrings.retry) { transcribe() }
        }
        Link(IssueStrings.discard, danger = true) {
            removeIssueAudio()
            focusIssue = !reviewingAudio(fields)
        }
        return
    }
    if (field("issueAudio").isNotEmpty()) {
        Copy(if (comparing) IssueStrings.textOnly else IssueStrings.attachAudio, Ink)
        Link(IssueStrings.removeAudio) { removeIssueAudio() }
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
                Kicker(IssueStrings.photo(index + 1, photos.size))
                if (preview != null) {
                    Box(
                        Modifier.fillMaxWidth().height(if (compact) 148.dp else 218.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        MediaImage(file, "", draft = preview)
                    }
                } else Copy(IssueStrings.missingPhoto)
                if (photos.size > 1)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(Modifier.weight(1f)) {
                            Action(CommonStrings.previous, false, enabled = index > 0) {
                                current = index - 1
                            }
                        }
                        Box(Modifier.weight(1f)) {
                            Action(CommonStrings.next, false, enabled = index < photos.lastIndex) {
                                current = index + 1
                            }
                        }
                    }
                Link(IssueStrings.removePhoto(index + 1), danger = true) {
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
        Confirm(IssueStrings.continueWithoutAdding, IssueStrings.discardQuestion, true) {
            perform { finishStart(existing.id) }
        }
    } else {
        val report = workspace.drafts.obj(manualRepair.draft).str("symptom")
        if (photos.isNotEmpty() || field("issueAudio").isNotBlank())
            Copy(IssueStrings.repairTextOnly)
        if (report.isNotBlank() && field("symptom").isNotBlank() && report != field("symptom"))
            Confirm(
                IssueStrings.closeWithoutDiagnosis,
                IssueStrings.replaceSymptom,
                primary = false,
            ) {
                closeWithoutDiagnosis()
            }
        else Action(IssueStrings.closeWithoutDiagnosis, false) { closeWithoutDiagnosis() }
    }
}

@Composable
private fun FieldModel.MatchReview(unit: Record) {
    Heading(UnitStrings.duplicate)
    Copy(UnitStrings.compare)
    if (results.flag("saved")) Copy(UnitStrings.savedMatch, Blue, 15, true)
    if (
        field("site").isNotBlank() &&
            (field("site") != field("selectedSite") || field("siteId") != unit.str("site_id"))
    ) {
        Alert(UnitStrings.enteredSite(joined(field("site"), field("address"))))
    }
    if (results.flag("model_changed")) Alert(UnitStrings.enteredModel(field("model")))
    if (
        plateFlag("manufacturer") != null ||
            plateFlag("serial") != null ||
            plateFlag("model") != null
    )
        Alert(UnitStrings.checkNameplate)
    Panel {
        Kicker(UnitStrings.existing)
        Heading(unit.title(), 21)
        Copy(unit.str("site_address"))
        androidx.compose.foundation.text.selection.SelectionContainer {
            Copy(unit.equipment, Ink, 18, true)
        }
        Copy(joined(unit.str("refrigerant"), unit.str("voltage")))
    }
    if (field("_plate").isNotEmpty()) {
        Kicker(UnitStrings.yourPhoto)
        MediaImage(field("_plate"), "", local = true)
    }
    Action(UnitStrings.link) { confirmUnitMatch(unit) }
    Action(UnitStrings.checkEntries, false) { results = obj() }
}

@Composable
private fun FieldModel.Identify() {
    val id = route.id
    if (
        record.int("version") != route.version ||
            (record.flag("pending") && !record.flag("can_identify"))
    ) {
        Alert(UnitStrings.changed)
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
    Options(listOf("existing" to UnitStrings.find, "new" to UnitStrings.add), mode) {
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
        Input("unit", UnitStrings.searchHint, onSearch = find)
        if (results.flag("saved")) Copy(UnitStrings.offlineUnits, Blue, 15, true)
        RequestAction(
            if (results.flag("saved")) UnitStrings.retryList else UnitStrings.search,
            icon = Icons.Default.Search,
            onClick = find,
        )
        results.rows("items").forEach { asset ->
            Panel {
                Heading(asset.title(), 20)
                Copy(asset.equipment)
                Copy(asset.str("site_address"))
                Action(UnitStrings.useUnit, false) {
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
            Copy(UnitStrings.photoSaved)
            RequestAction(UnitStrings.readNameplate, false) { perform { readPlate() } }
            Confirm(UnitStrings.removePhoto, UnitStrings.confirmRemove, true) { removePlate() }
            Copy(UnitStrings.replacePhoto)
        }
        Photo(PhotoPurpose.Nameplate)
        Input("site", UnitStrings.siteName)
        if (results.flag("saved")) Copy(UnitStrings.offlineSites, Blue, 15, true)
        RequestAction(
            if (results.flag("saved")) UnitStrings.retryList else UnitStrings.findSites,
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
        if (existing) Copy(UnitStrings.selectedSite, Blue)
        else Input("address", UnitStrings.address)
        Input("manufacturer", UnitStrings.manufacturer)
        plateFlag("manufacturer")?.let { Alert(it) }
        Input("model", UnitStrings.model)
        plateFlag("model")?.let { Alert(it) }
        RequestAction(UnitStrings.matchManuals, false) {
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
        if (matched) Copy(UnitStrings.matched, Blue)
        Input("serial", UnitStrings.serial)
        plateFlag("serial")?.let { Alert(it) }
        Input("refrigerant", UnitStrings.refrigerant)
        plateFlag("refrigerant")?.let { Alert(it) }
        Input("voltage", UnitStrings.voltage)
        plateFlag("voltage")?.let { Alert(it) }
        Confirm(UnitStrings.confirm, UnitStrings.checkUnit) {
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
                                "name" to required("site", UnitStrings.requiredSite),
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
                            "manufacturer_text" to
                                required("manufacturer", UnitStrings.requiredMaker),
                            "model_text" to required("model", UnitStrings.requiredModel),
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
        Copy(if (results.flag("saved")) UnitStrings.noSavedMatch else UnitStrings.noMatch)
    val cursor = results.str("next_cursor")
    if (results.flag("saved") && cursor.startsWith("saved-")) {
        Action(UnitStrings.moreSaved, false) { search("", true) }
    } else if (cursor.isNotEmpty()) {
        RequestAction(UnitStrings.more, false) { search("", true) }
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
                        .onFailure { feedback = JobStrings.mapsUnavailable }
                },
                modifier = Modifier.heightIn(min = 48.dp),
                enabled = !busy,
            ) {
                Icon(Icons.Default.LocationOn, null, Modifier.size(18.dp), tint = OnSecondary)
                Spacer(Modifier.width(5.dp))
                Copy(JobStrings.directions, OnSecondary, 15, true)
            }
            TextButton(
                onClick = {
                    feedback =
                        if (copyLocally(context, site.text)) JobStrings.addressCopied
                        else JobStrings.selectAddress
                },
                modifier = Modifier.heightIn(min = 48.dp),
                enabled = !busy,
            ) {
                Copy(JobStrings.copyAddress, OnSecondary, 15, true)
            }
        }
        Copy(feedback, Ink, 15, true, Modifier.semantics { liveRegion = LiveRegionMode.Polite })
    }
}
