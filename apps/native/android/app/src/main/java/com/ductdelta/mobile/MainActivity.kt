package com.ductdelta.mobile

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.ReportDrawnWhen
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.*
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.core.net.toUri
import androidx.lifecycle.*
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val model by viewModels<FieldModel>()

    private fun receiveLink(intent: Intent) {
        if (intent.action != Intent.ACTION_VIEW) return
        val address = intent.dataString ?: return
        model.receiveLink(address, if (BuildConfig.DEBUG) "ductdelta-preview" else "ductdelta")
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        receiveLink(intent)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        applyFieldBars()
        if (savedInstanceState == null) receiveLink(intent)
        lifecycleScope.launch(kotlinx.coroutines.Dispatchers.IO) {
            cleanCaptureCache(applicationContext)
        }
        if (!BuildConfig.DEBUG) {
            if (android.os.Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false)
            else window.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
        }
        if (BuildConfig.DEBUG) {
            fullyDrawnReporter.addOnReportDrawnListener {
                val elapsed =
                    android.os.SystemClock.uptimeMillis() -
                        android.os.Process.getStartUptimeMillis()
                android.util.Log.i("DuctDeltaStart", "ready-ms=$elapsed")
            }
        }
        setContent {
            // The first frame can still be checking access. Wait for the
            // user to be able to act on the restored screen.
            ReportDrawnWhen { !model.opening && !model.busy }
            MaterialTheme(
                colorScheme =
                    lightColorScheme(
                        primary = Blue,
                        onPrimary = White,
                        background = White,
                        surface = White,
                        onSurface = Ink,
                        error = Red,
                    )
            ) {
                Connectivity(model)
                model.ReportFeedback()
                if (model.signedIn && !model.workspace.updateRequired) model.ObserveDay()
                // A new screen owns its scroll, text input, focus and layout nodes.
                DialogHost {
                    model.PhotoHost {
                        key(model.signedIn, model.codeSent, model.route) { model.FieldApp() }
                    }
                }
            }
        }
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.RESUMED) {
                var tick = 0
                while (true) {
                    delay(1000)
                    tick++
                    model.tick(tick)
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        model.resume()
    }

    override fun onPause() {
        model.pause()
        super.onPause()
    }
}

// The destination can finish loading before its first composition. Observe
// the transition outside the keyed route, and stay quiet on Activity recreation.
@Composable
private fun FieldModel.ReportFeedback() {
    val haptic = LocalHapticFeedback.current
    val delivered = reportDelivered
    var previous by remember { mutableStateOf(delivered) }
    LaunchedEffect(delivered) {
        if (delivered && !previous) {
            haptic.performHapticFeedback(androidx.compose.ui.hapticfeedback.HapticFeedbackType.Confirm)
        }
        previous = delivered
    }
}

@Composable
private fun FieldModel.FieldApp() {
    // Window metrics can lag a resize. Measure before system insets so the
    // header and the keypad use the same bounds on the very first frame.
    BoxWithConstraints(Modifier.fillMaxSize()) {
        FieldScreen(IntSize(constraints.maxWidth, constraints.maxHeight))
    }
}

@Composable
private fun FieldModel.FieldScreen(window: IntSize) {
    LaunchedEffect(workspace.signedIn) {
        if (signedIn && !workspace.signedIn) streamFailed(ServiceError(401, refusal(401, obj())))
    }
    val page = route.page
    val nested = signedIn && (canBack || page !in listOf(Page.DAY, Page.PROFILE, Page.LIBRARY))
    val tabs = signedIn && !nested && !workspace.updateRequired
    val compact = window.width < with(LocalDensity.current) { 360.dp.roundToPx() }
    val typing = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    val bars = WindowInsets.systemBars
    val usableHeight =
        with(LocalDensity.current) {
            (window.height - bars.getTop(this) - bars.getBottom(this)).toDp().value
        }
    val tightDay =
        tabs && page == Page.DAY &&
            tightDaySpacing(usableHeight, with(LocalDensity.current) { 35.sp.toDp().value })
    val inList =
        tabs && !typing &&
            scrollDayShortcut(page, usableHeight, with(LocalDensity.current) { 17.sp.toDp().value })
    val signIn =
        with(LocalDensity.current) {
            SignInInsets(
                window.width.toDp().value,
                17.sp.toDp().value,
                compact || fontScale >= 1.3f,
            )
        }
    val meter = if (signedIn && page == Page.READING) meterLayout(window) else null
    val showSync = page != Page.SYNC && (workspace.offline || workspace.queue.isNotEmpty())
    // An extra banner would move the keypad while the technician is tapping.
    val meterStatus =
        if (meter != null && showSync && !opening && !locked && record.length() != 0)
            workspace.counts.meterStatus(workspace.offline)
        else null
    BackHandler(nested || codeSent || busy) { back() }
    var note by remember { mutableStateOf<VisitTools?>(null) }
    val writing = note?.takeIf { it == visitTarget }
    if (note != null && writing == null) SideEffect { note = null }
    if (transferProgress.isNotEmpty() && !photo.hasPreview)
        FieldAlert(
            onDismissRequest = { stopTransfer() },
            title = { Heading(transferProgress, 20) },
            text = { LinearProgressIndicator(Modifier.fillMaxWidth()) },
            confirmButton = {
                AlertChoice(
                    if (route.page == Page.IDENTIFY) CommonStrings.cancelScan
                    else CommonStrings.stopSending
                ) {
                    stopTransfer()
                }
            },
        )
    if (showLeaveIssue)
        FieldAlert(
            onDismissRequest = { showLeaveIssue = false },
            title = { Heading(DraftStrings.leaveIssue) },
            text = { Copy(DraftStrings.leaveInfo) },
            confirmButton = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Action(DraftStrings.saveLater) { leaveIssue(false) }
                    Action(DraftStrings.keepEditing, false) { showLeaveIssue = false }
                    AlertChoice(
                        DraftStrings.discardChanges,
                        Modifier.fillMaxWidth(),
                        danger = true,
                    ) {
                        leaveIssue(true)
                    }
                }
            },
        )
    val unsaved = draftExit
    if (unsaved != null && signedIn && workspace.signedIn && !workspace.updateRequired && !locked)
        FieldAlert(
            onDismissRequest = { draftExit = null },
            title = { Heading(DraftStrings.notSaved) },
            text = { Copy(DraftStrings.loseEdits) },
            confirmButton = {
                AlertChoice(DraftStrings.leaveWithoutSaving, danger = true) {
                    leaveFailedDraft(unsaved)
                    draftExit = null
                }
            },
            dismissButton = { AlertChoice(DraftStrings.keepEditing) { draftExit = null } },
        )
    if (showDiscard)
        FieldAlert(
            onDismissRequest = { showDiscard = false },
            title = { Heading(DraftStrings.discardEditsQuestion) },
            text = { Copy(DraftStrings.unsent) },
            confirmButton = {
                AlertChoice(DraftStrings.discardEdits, danger = true) {
                    showDiscard = false
                    leaveEditor()
                }
            },
            dismissButton = { AlertChoice(DraftStrings.keepEditing) { showDiscard = false } },
        )
    revision // recompose the shell after a workspace transaction
    val header: @Composable () -> Unit = {
        if (signedIn && !workspace.updateRequired) {
            if (meter?.inlineBack != true || record.length() == 0) {
                val target = visitTarget
                val title = if (target != null) visitTitle(page.title, window.width) else null
                Row(
                    Modifier.widthIn(max = 680.dp)
                        .fillMaxWidth()
                        .heightIn(min = if (typing) 48.dp else 56.dp)
                        .padding(horizontal = title?.inset ?: 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (nested) {
                        IconButton({ back() }) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, CommonStrings.back)
                        }
                        val visitLabel =
                            Modifier.weight(1f)
                                .clearAndSetSemantics {
                                    contentDescription = page.title
                                    heading()
                                }
                        if (meterStatus != null) MeterSync(meterStatus)
                        else if (page == Page.FIND)
                            Box(Modifier.weight(1f).padding(vertical = 4.dp)) {
                                Input(
                                    "q",
                                    Page.FIND.title,
                                    Page.FIND.title,
                                    onSearch = ::retryLookup,
                                )
                            }
                        else if (title?.separate == true) Spacer(Modifier.weight(1f))
                        else if (title != null) Text(title.text, visitLabel, style = title.style)
                        else Copy(page.title, Ink, 18, true, Modifier.weight(1f))
                        if (page == Page.JOB && record.id.isNotEmpty() && record.id == route.id)
                            JobMenu()
                    } else if (compactDayTools()) {
                        Spacer(Modifier.width(8.dp))
                        BrandMark()
                        Spacer(Modifier.width(8.dp))
                        Box(Modifier.weight(1f)) { DayTools(inToolbar = true) }
                    } else {
                        // The first job can sit below the fold on a short display.
                        // Reuse the wordmark space without shrinking the safety viewport.
                        val site = if (page == Page.DAY && shortDayHeader()) dayAction?.siteTitle else null
                        Spacer(Modifier.width(8.dp))
                        Box(Modifier.weight(1f)) { Logo(site) }
                    }
                    if (!nested || page == Page.HISTORY) {
                        IconButton({ go(Page.FIND, context = field("assigned")) }) {
                            Icon(Icons.Default.Search, Page.FIND.title, tint = Blue)
                        }
                    }
                    if (target != null) VisitMenu(target) { note = target }
                    else if (page != Page.READING && page != Page.FIND)
                        IconButton({ perform { refresh() } }) {
                            Icon(Icons.Default.Refresh, CommonStrings.refresh, tint = Blue)
                        }
                }
                if (title?.separate == true) {
                    Text(
                        title.text,
                        Modifier.fillMaxWidth().padding(horizontal = 14.dp).semantics { heading() },
                        style = title.style,
                    )
                }
            }
            val saved = workspace.savedDetail(route, record)
            if (showSync && meterStatus == null) {
                val status =
                    if (workspace.queue.isEmpty() && saved.isNotEmpty()) CommonStrings.offline
                    else workspace.counts.status(workspace.offline)
                Column(
                    Modifier.fillMaxWidth()
                        .background(Navy)
                        .clickable(role = Role.Button, onClickLabel = CommonStrings.reviewChanges) {
                            go(Page.SYNC)
                        }
                        .heightIn(min = 48.dp)
                        .padding(horizontal = 8.dp, vertical = 3.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Copy(status, White, 15, true)
                    if (saved.isNotEmpty()) Copy(saved, White, 14)
                }
            } else if (saved.isNotEmpty()) {
                Box(
                    Modifier.fillMaxWidth()
                        .background(Sky)
                        .padding(horizontal = 8.dp, vertical = 7.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Copy(saved, OnSecondary, 15)
                }
            }
        }
    }
    FieldFrame(showTabs = tabs && !typing, covered = writing != null) { scrollDay, available ->
        val line = with(LocalDensity.current) { 23.sp.toDp().value }
        val report = page == Page.EDIT || page == Page.REPAIR
        val scrollHeader =
            scrollDay ||
                (report || page == Page.NEW || page == Page.START) &&
                    scrollFormHeader(
                        typing,
                        available.value,
                        line,
                        workspace.offline || workspace.queue.isNotEmpty(),
                        longTitle = page == Page.START,
                    )
        val tight = typing && available.value < 66f + 40f + 2 * line
        if (!scrollHeader) header()
        if (busy && (!opening || workspace.updateRequired))
            LinearProgressIndicator(Modifier.fillMaxWidth())
        if (checkingPlan) Copy(CommonStrings.checkingPlan, size = 15)
        val scroll = rememberScrollState()
        var manualViewport by remember(scroll) { mutableStateOf<ManualViewport?>(null) }
        val measureList =
            if (page == Page.LIBRARY)
                Modifier.onGloballyPositioned {
                    manualViewport = ManualViewport(scroll, it.positionInRoot().y.roundToInt())
                }
            else Modifier
        val check =
            if (page == Page.VISIT) currentCard(workspace.displayVisit(record))?.int("seq") ?: 0
            else 0
        val focusOwner = androidx.compose.ui.platform.LocalFocusManager.current
        val findingSite = page == Page.NEW && field("siteMode") == "find"
        val keyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
        LaunchedEffect(findingSite) {
            if (page == Page.NEW && focusRequest != "site") {
                focusOwner.clearFocus()
                keyboard?.hide()
                if (findingSite) scroll.scrollTo(0)
            }
        }
        LaunchedEffect(devices.review) { if (page == Page.DEVICES) scroll.scrollTo(0) }
        LaunchedEffect(route, check) {
            if (check > 0) {
                focusOwner.clearFocus()
                scroll.scrollTo(0)
            }
        }
        LaunchedEffect(error, notice, editFailure) {
            if (route.canReviewFailedDraft && draftWriteFailed && typing) return@LaunchedEffect
            if (editFailure.isNotEmpty()) focusOwner.clearFocus()
            if (
                editFailure.isNotEmpty() ||
                    (error.isNotEmpty() || notice.isNotEmpty()) && focusRequest.isEmpty()
            )
                scroll.scrollTo(0)
        }
        var viewport by remember { mutableIntStateOf(0) }
        if (
            page in listOf(Page.FIND, Page.HISTORY) &&
                signedIn &&
                !locked &&
                !workspace.updateRequired
        ) {
            JobMatches(Modifier.weight(1f).widthIn(max = 680.dp).fillMaxWidth(), compact)
        } else
            Column(
                Modifier.weight(1f)
                    .widthIn(max = 680.dp)
                    .fillMaxWidth()
                    .onSizeChanged { viewport = it.height }
                    .then(measureList)
                    .verticalScroll(scroll)
            ) {
                if (scrollHeader) header()
                val top =
                    when {
                        tightDay -> 2.dp
                        typing || page == Page.READING -> 4.dp
                        else -> 12.dp
                    }
                val bottom = meter?.bottom?.dp ?: 24.dp
                val gap =
                    when {
                        !signedIn && typing -> 8.dp
                        meter != null -> meter.sectionGap.dp
                        compact -> 12.dp
                        else -> 16.dp
                    }
                Column(
                    Modifier.fillMaxWidth()
                        .padding(
                            horizontal =
                                when {
                                    !signedIn -> signIn.page.dp
                                    meter?.sideBySide == true -> meter.sideMargin.dp
                                    compact -> 14.dp
                                    else -> 20.dp
                                }
                        )
                        .padding(top = top, bottom = bottom),
                    verticalArrangement = Arrangement.spacedBy(gap),
                ) {
                    if (
                        error.isNotEmpty() &&
                            !(workspace.updateRequired && error == refusal(426, obj())) &&
                            (signedIn || locked || workspace.updateRequired || origin.isEmpty())
                    )
                        Alert(error, true)
                    if (
                        !workspace.updateRequired &&
                            notice.isNotEmpty() &&
                            !(page == Page.VISIT && notice == CommonStrings.saved)
                    )
                        Panel(Sky) { Copy(notice, OnSecondary, 15, true) }
                    when {
                        origin.isEmpty() -> {
                            Heading(AccountStrings.setupIncomplete)
                            Copy(AccountStrings.missingServer)
                        }
                        workspace.updateRequired -> UpdateGate()
                        opening -> {
                            val minHeight =
                                with(LocalDensity.current) { window.height.toDp() * 0.72f }
                            Column(
                                Modifier.fillMaxWidth().heightIn(min = minHeight),
                                verticalArrangement =
                                    Arrangement.spacedBy(18.dp, Alignment.CenterVertically),
                                horizontalAlignment = Alignment.CenterHorizontally,
                            ) {
                                Logo()
                                CircularProgressIndicator(
                                    Modifier.size(28.dp),
                                    color = Blue,
                                    strokeWidth = 3.dp,
                                )
                                Text(
                                    AccountStrings.checking,
                                    fontFamily = Face,
                                    fontSize = 16.sp,
                                    color = Muted,
                                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                                )
                            }
                        }
                        locked -> Action(CommonStrings.retry) { start() }
                        !signedIn -> Login(typing, signIn, available - top - bottom, gap)
                        else ->
                            CompositionLocalProvider(
                                LocalManualViewport provides manualViewport,
                                LocalTypingHeight provides if (typing) viewport else 0,
                            ) {
                                if (inList) DayDock(inList = true)
                                Content(
                                    page,
                                    revision,
                                    meter,
                                    meterStatus?.takeIf { meter?.inlineBack == true },
                                )
                            }
                    }
                }
            }
        if (signedIn && !workspace.updateRequired && !locked) {
            val brief =
                with(LocalDensity.current) {
                    compactReport(
                        typing,
                        window.width - 52.dp.roundToPx(),
                        available.roundToPx(),
                        17.sp.roundToPx(),
                    )
                }
            if (page == Page.NEW) NewJobFooter(tight)
            else if (route.canReviewFailedDraft && draftWriteFailed) {
                HorizontalDivider(color = Border)
                Box(
                    Modifier.widthIn(max = 680.dp)
                        .fillMaxWidth()
                        .padding(12.dp, if (tight) 2.dp else 6.dp)
                ) {
                    Action(
                        CommonStrings.retryDraft,
                        enabled = !busy,
                        shortLabel = if (brief) CommonStrings.retrySaving else null,
                    ) {
                        flush()
                    }
                }
            } else if (report) ReportFooter(typing, brief, tight)
            else if (page == Page.START) StartFooter(brief, tight)
        }
        if (tabs && !typing && !inList) DayDock(tight = tightDay)
    }
    if (writing != null) VisitNotePage(writing) { note = null }
}

@Composable
private fun BrandMark() {
    // The launcher has an extra safe area around the same three strokes.
    Image(
        painterResource(R.drawable.launcher),
        null,
        Modifier.size(34.dp).clip(RoundedCornerShape(9.dp)).scale(1.18f),
    )
}

@Composable
private fun Logo(site: String? = null) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        BrandMark()
        Text(
            site ?: AccountStrings.appName,
            color = Ink,
            fontFamily = Face,
            fontSize = if (site == null) 23.sp else 18.sp,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = if (site == null) (-1).sp else 0.sp,
            maxLines = if (site == null) Int.MAX_VALUE else 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun FieldModel.Login(typing: Boolean, insets: SignInInsets, available: Dp, gap: Dp) {
    val height =
        (LocalWindowInfo.current.containerSize.height / LocalDensity.current.density).toInt()
    val compactCode =
        height - WindowInsets.ime.getBottom(LocalDensity.current) / LocalDensity.current.density <
            470 || LocalDensity.current.fontScale >= 1.3f
    val codeLayout = CodeLayout(typing, compactCode, field("code").length, verifySeconds)
    val brand = !typing || !codeSent && codeLayout.showWelcome
    val photo =
        !typing && !codeSent && !workspace.serverChanged && error.isEmpty() &&
            height >= 600 && !compactCode
    // Measure the live form first. The image only uses space left inside the
    // system bars, even if instructions wrap or the device has a navigation bar.
    Layout(
        content = {
            if (brand) Logo()
            if (photo) StudioPhoto(height = 300.dp)
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(gap)) {
                LoginFields(typing, insets, compactCode, codeLayout)
            }
        }
    ) { items, limits ->
        val fields = items.last().measure(limits)
        val logo = if (brand) items.first().measure(limits) else null
        val spacing = gap.roundToPx()
        val photoTop = if (logo == null) 0 else logo.height + spacing
        val room = available.roundToPx() - photoTop - spacing - fields.height
        val image =
            if (photo && room >= 112.dp.roundToPx()) items[1].measure(limits.copy(maxHeight = room))
            else null
        val fieldsTop = photoTop + if (image == null) 0 else image.height + spacing
        layout(fields.width, fieldsTop + fields.height) {
            logo?.placeRelative(0, 0)
            image?.placeRelative(0, photoTop)
            fields.placeRelative(0, fieldsTop)
        }
    }
}

@Composable
private fun FieldModel.LoginFields(
    typing: Boolean,
    insets: SignInInsets,
    compactCode: Boolean,
    layout: CodeLayout,
) {
    val context = LocalContext.current
    var help by remember { mutableStateOf(false) }
    if (!codeSent) {
        if (workspace.serverChanged) {
            if (layout.showWelcome) {
                Heading(SignInStrings.serverChanged, 30)
                Copy(SignInStrings.restoreEarlier, Ink, 17)
            } else Alert(SignInStrings.needsOriginal)
        } else if (layout.welcomeForEmail(error.isNotEmpty())) {
            Heading(SignInStrings.welcome, 34)
            Copy(SignInStrings.instructions, size = 17)
        }
        WorkEmail(
            insets,
            layout.brief,
            if (compactCode) SignInStrings.compactExample else SignInStrings.example,
        )
        if (error.isNotEmpty()) {
            if (layout.brief)
                Copy(
                    layout.feedback(error),
                    Red,
                    15,
                    true,
                    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            else Alert(error, true)
        }
        Action(
            if (resendSeconds > 0) CommonStrings.retryIn(resendSeconds) else SignInStrings.send,
            enabled = !busy && resendSeconds == 0 && signInInput.address.isNotEmpty(),
        ) {
            login()
        }
    } else {
        if (!typing) Heading(SignInStrings.checkEmail, 32)
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (typing)
                IconButton({ back() }, enabled = !busy) {
                    Icon(
                        Icons.AutoMirrored.Filled.ArrowBack,
                        SignInStrings.changeEmail,
                        tint = Blue,
                    )
                }
            Copy(signInInput.address, Ink, 17, true)
        }
        Input(
            "code",
            SignInStrings.code,
            SignInStrings.length,
            onDone = inputEdits.onSubmit { login() },
        )
        if (error.isNotEmpty()) Alert(layout.feedback(error), true)
        else Copy(layout.expiry, Muted, 15)
        if (layout.showVerify)
            Action(
                if (verifySeconds > 0) CommonStrings.retryIn(verifySeconds)
                else SignInStrings.verify,
                enabled = !busy && field("code").length == 6 && verifySeconds == 0,
            ) {
                login()
            }
        if (resendSeconds > 0) Copy(SignInStrings.resendIn(resendSeconds), Muted, 15, true)
        else Link(SignInStrings.resend, Icons.Default.Email) { login(true) }
        if (!typing) Link(SignInStrings.changeEmail, Icons.Default.Edit) { back() }
    }
    if (!typing) {
        Link(SignInStrings.missingCode, Icons.Default.Info, expanded = help) { help = !help }
        if (help) {
            Copy(SignInStrings.checkInvite)
            Action(SignInStrings.emailAdmin, false) {
                runCatching {
                        context.startActivity(
                            Intent(
                                Intent.ACTION_SENDTO,
                                "mailto:?subject=DuctDelta%20invitation".toUri(),
                            )
                        )
                    }
                    .onFailure { error = SignInStrings.contactDirectly }
            }
        }
        DataUse()
    }
}

@Composable
private fun LoadingDetail(workspace: Workspace, route: Route) {
    var preview by remember(workspace, route) { mutableStateOf<DetailPreview?>(null) }
    LaunchedEffect(workspace, route) {
        // Skip the saved copy on a quick response. Leaving this screen cancels the read.
        delay(250)
        preview =
            try {
                workspace.detailPreview(route)
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
    }
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Copy(CommonStrings.checkingUpdates, Muted, 15)
        preview?.let {
            Kicker(it.stamp)
            Heading(it.title, 27)
            if (it.subtitle.isNotEmpty()) Copy(it.subtitle, Muted, 16, true)
            if (it.text.isNotEmpty()) Panel { Copy(it.text, Ink, 18) }
        }
    }
}

@Suppress("UNUSED_PARAMETER")
@Composable
private fun FieldModel.Content(
    page: Page,
    revision: Int,
    meter: MeterLayout?,
    inlineSync: MeterStatus?,
) {
    if (route.path.isNotEmpty() && record.length() == 0) {
        if (busy && page in listOf(Page.JOB, Page.REPORT, Page.VISIT, Page.LOG))
            LoadingDetail(workspace, route)
        if (page == Page.DAY && !busy)
            Link(Page.HISTORY.title, Icons.Default.DateRange) {
                go(Page.HISTORY, context = field("assigned"))
            }
        if (!busy) Action(CommonStrings.tryAgain) { perform { load() } }
        return
    }
    when (page) {
        Page.DAY -> Jobs()
        Page.HISTORY,
        Page.FIND -> Unit // Both use the scrolling results list.
        Page.NEW,
        Page.JOB,
        Page.START,
        Page.UNIT,
        Page.IDENTIFY -> WorkOrder()
        Page.PROFILE,
        Page.SYNC,
        Page.CORRECT,
        Page.ACCOUNT,
        Page.DRAFTS,
        Page.DEVICES,
        Page.SIGNOUT -> Profile()
        Page.LIBRARY,
        Page.DOCUMENT -> Library()
        Page.HELP,
        Page.INBOX,
        Page.REPLY,
        Page.PLAN -> Handoff()
        Page.VISIT,
        Page.READING,
        Page.EVIDENCE,
        Page.LOG -> Visit(meter, inlineSync)
        Page.REPORT,
        Page.REPAIR,
        Page.EDIT -> Repair()
    }
}
