package com.ductdelta.mobile

import android.content.Intent
import android.graphics.Color as SystemColor
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.ReportDrawnWhen
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.*
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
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
        // The field workspace stays white even when Android uses night mode.
        val lightBars = SystemBarStyle.light(SystemColor.TRANSPARENT, SystemColor.BLACK)
        enableEdgeToEdge(statusBarStyle = lightBars, navigationBarStyle = lightBars)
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
                if (model.signedIn && !model.workspace.updateRequired) model.ObserveDay()
                // A new screen owns its scroll, text input, focus and layout nodes.
                model.PhotoHost {
                    key(model.signedIn, model.codeSent, model.route) { model.FieldApp() }
                }
            }
        }
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.RESUMED) {
                var tick = 0
                while (true) {
                    delay(1000)
                    model.tick()
                    tick++
                    if (!model.busy && model.signedIn) {
                        if (tick % 20 == 0 && model.waitingForReply) model.perform { load() }
                        else if (
                            tick % 45 == 0 &&
                                model.workspace.canPoll &&
                                (model.workspace.offline ||
                                    sendable(model.workspace.queue).isNotEmpty())
                        )
                            model.resume()
                    }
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

@Composable
private fun FieldModel.FieldApp() {
    LaunchedEffect(workspace.signedIn) {
        if (signedIn && !workspace.signedIn) streamFailed(ServiceError(401, refusal(401, obj())))
    }
    val page = route.page
    val nested = signedIn && (canBack || page !in listOf(Page.DAY, Page.PROFILE, Page.LIBRARY))
    val tabs = signedIn && !nested && !workspace.updateRequired
    val compact =
        LocalWindowInfo.current.containerSize.width <
            with(LocalDensity.current) { 360.dp.roundToPx() }
    val typing = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    val window = LocalWindowInfo.current.containerSize
    val bars = WindowInsets.systemBars
    val inList =
        tabs &&
            !typing &&
            with(LocalDensity.current) {
                val available = window.height - bars.getTop(this) - bars.getBottom(this)
                scrollDayShortcut(page, available.toDp().value, 17.sp.toDp().value)
            }
    val signIn =
        with(LocalDensity.current) {
            SignInInsets(
                window.width.toDp().value,
                17.sp.toDp().value,
                compact || fontScale >= 1.3f,
            )
        }
    val meter = if (signedIn && page == Page.READING) meterLayout() else null
    BackHandler(nested || codeSent || busy) { back() }
    if (transferProgress.isNotEmpty() && !photo.hasPreview)
        AlertDialog(
            onDismissRequest = { stopTransfer() },
            title = { Heading(transferProgress, 20) },
            text = { LinearProgressIndicator(Modifier.fillMaxWidth()) },
            confirmButton = {
                TextButton({ stopTransfer() }) {
                    Copy(
                        if (route.page == Page.IDENTIFY) "Cancel scan" else "Stop sending",
                        Blue,
                        16,
                        true,
                    )
                }
            },
        )
    if (showLeaveIssue)
        AlertDialog(
            onDismissRequest = { showLeaveIssue = false },
            title = { Heading("Leave this issue?") },
            text = {
                Column {
                    Copy("Save the issue and attachments on this phone or discard your changes.")
                    TextButton({ leaveIssue(true) }) { Copy("Discard changes", Red, 16, true) }
                }
            },
            confirmButton = {
                TextButton({ leaveIssue(false) }) { Copy("Save for later", Blue, 16, true) }
            },
            dismissButton = {
                TextButton({ showLeaveIssue = false }) { Copy("Keep editing", Blue, 16, true) }
            },
        )
    val unsaved = draftExit
    if (unsaved != null && signedIn && workspace.signedIn && !workspace.updateRequired && !locked)
        AlertDialog(
            onDismissRequest = { draftExit = null },
            title = { Heading("Draft not saved") },
            text = {
                Copy("Leaving loses your latest edits. Any earlier draft stays on this phone.")
            },
            confirmButton = {
                TextButton({
                    leaveFailedDraft(unsaved)
                    draftExit = null
                }) {
                    Copy("Leave without saving", Red, bold = true)
                }
            },
            dismissButton = {
                TextButton({ draftExit = null }) { Copy("Keep editing", Blue, bold = true) }
            },
        )
    if (showDiscard)
        AlertDialog(
            onDismissRequest = { showDiscard = false },
            title = { Heading("Discard report edits?") },
            text = { Copy("Your changes have not been sent.") },
            confirmButton = {
                TextButton({
                    showDiscard = false
                    leaveEditor()
                }) {
                    Copy("Discard edits", Red, 16, true)
                }
            },
            dismissButton = {
                TextButton({ showDiscard = false }) { Copy("Keep editing", Blue, 16, true) }
            },
        )
    revision // recompose the shell after a workspace transaction
    Column(
        Modifier.fillMaxSize().background(White).safeDrawingPadding().imePadding(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (signedIn && !workspace.updateRequired) {
            if (meter?.inlineBack != true || record.length() == 0) {
                Row(
                    Modifier.widthIn(max = 680.dp)
                        .fillMaxWidth()
                        .heightIn(min = if (typing) 48.dp else 56.dp)
                        .padding(horizontal = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    val target = visitTarget
                    if (nested) {
                        IconButton({ back() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") }
                        val shortTitle =
                            target != null &&
                                with(LocalDensity.current) {
                                    // Four 48 dp controls plus the row padding.
                                    window.width.toDp() - 4 * 48.dp - 20.dp < 18.sp.toDp() * 5.1f
                                }
                        if (page == Page.FIND)
                            Box(Modifier.weight(1f).padding(vertical = 4.dp)) {
                                Input("q", "Find a job", "Find a job", onSearch = ::retryLookup)
                            }
                        else if (shortTitle)
                            Copy(
                                "Visit",
                                Ink,
                                18,
                                true,
                                Modifier.weight(1f).clearAndSetSemantics {
                                    contentDescription = page.title
                                },
                            )
                        else Copy(page.title, Ink, 18, true, Modifier.weight(1f))
                        if (page == Page.JOB && record.id.isNotEmpty() && record.id == route.id)
                            JobMenu()
                    } else {
                        Spacer(Modifier.width(8.dp))
                        Logo()
                        Spacer(Modifier.weight(1f))
                    }
                    if (!nested || page == Page.HISTORY) {
                        IconButton({ go(Page.FIND, context = field("assigned")) }) {
                            Icon(Icons.Default.Search, "Find a job", tint = Ink)
                        }
                    }
                    if (target != null) VisitMenu(target)
                    else if (page != Page.READING && page != Page.FIND)
                        IconButton({ perform { refresh() } }) {
                            Icon(Icons.Default.Refresh, "Refresh", tint = Blue)
                        }
                }
            }
            val saved = workspace.savedDetail(route, record)
            if (page != Page.SYNC && (workspace.offline || workspace.queue.isNotEmpty())) {
                val status =
                    if (workspace.queue.isEmpty() && saved.isNotEmpty()) "Offline"
                    else workspace.counts.status(workspace.offline)
                Column(
                    Modifier.fillMaxWidth()
                        .background(Navy)
                        .clickable(role = Role.Button, onClickLabel = "Review changes in Sync") {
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
        if (busy && (!opening || workspace.updateRequired))
            LinearProgressIndicator(Modifier.fillMaxWidth())
        if (checkingPlan) Copy("Checking the office plan…", size = 15)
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
                    .padding(
                        horizontal =
                            if (!signedIn) signIn.page.dp else if (compact) 14.dp else 20.dp
                    )
                    .padding(
                        top = if (typing || page == Page.READING) 4.dp else 12.dp,
                        bottom = meter?.bottom?.dp ?: 24.dp,
                    ),
                verticalArrangement =
                    Arrangement.spacedBy(
                        if (!signedIn && typing) 8.dp
                        else if (meter != null) meter.sectionGap.dp
                        else if (compact) 12.dp else 16.dp
                    ),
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
                        !(page == Page.VISIT && notice == "Saved")
                )
                    Panel(Sky) { Copy(notice, OnSecondary, 15, true) }
                when {
                    origin.isEmpty() -> {
                        Heading("Setup incomplete")
                        Copy(
                            "This build needs a valid DuctDelta server address. Contact your administrator."
                        )
                    }
                    workspace.updateRequired -> UpdateGate()
                    opening -> {
                        val minHeight = with(LocalDensity.current) { window.height.toDp() * 0.72f }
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
                                "Checking access and saved work…",
                                fontFamily = Face,
                                fontSize = 16.sp,
                                color = Muted,
                                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                            )
                        }
                    }
                    locked -> Action("Retry") { start() }
                    !signedIn -> Login(typing, signIn)
                    else ->
                        CompositionLocalProvider(
                            LocalManualViewport provides manualViewport,
                            LocalTypingHeight provides if (typing) viewport else 0,
                        ) {
                            if (inList) DayDock(inList = true)
                            Content(page, revision)
                        }
                }
            }
        if (signedIn && !workspace.updateRequired && !locked) {
            if (page == Page.NEW) NewJobFooter()
            else if (route.canReviewFailedDraft && draftWriteFailed) {
                HorizontalDivider(color = Border)
                Box(Modifier.widthIn(max = 680.dp).fillMaxWidth().padding(12.dp, 6.dp)) {
                    Action("Retry saving draft", enabled = !busy) { flush() }
                }
            } else if (page == Page.EDIT || page == Page.REPAIR) {
                val brief =
                    with(LocalDensity.current) {
                        compactReport(
                            typing,
                            window.width - 52.dp.roundToPx(),
                            window.height - WindowInsets.ime.getBottom(this),
                            17.sp.roundToPx(),
                        )
                    }
                ReportFooter(typing, brief)
            } else if (page == Page.START) StartFooter()
        }
        if (tabs && !typing) {
            if (!inList) DayDock()
            HorizontalDivider(color = Border)
            Row(
                Modifier.widthIn(max = 680.dp)
                    .fillMaxWidth()
                    .padding(horizontal = 5.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                listOf(
                        Triple(Page.DAY, "Day", Icons.Default.DateRange),
                        Triple(Page.LIBRARY, "Library", Icons.AutoMirrored.Filled.List),
                        Triple(Page.PROFILE, "Profile", Icons.Default.Person),
                        Triple(Page.NEW, "New job", Icons.Default.Add),
                    )
                    .forEach { (target, title, icon) ->
                        val active = page == target
                        val color =
                            if (target == Page.NEW) White else if (active) OnSecondary else Muted
                        Column(
                            Modifier.weight(1f)
                                .padding(horizontal = 2.dp)
                                .background(
                                    if (target == Page.NEW) Blue else if (active) Sky else White,
                                    rounded,
                                )
                                .clickable { go(target) }
                                .heightIn(min = 60.dp)
                                .padding(vertical = 8.dp),
                            verticalArrangement = Arrangement.Center,
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            Icon(icon, null, tint = color)
                            val scale = LocalDensity.current.fontScale
                            val cap = if (compact) 1.2f else 1.5f
                            Text(
                                title,
                                color = color,
                                fontFamily = Face,
                                fontWeight = FontWeight.SemiBold,
                                fontSize = (13f * minOf(scale, cap) / scale).sp,
                                lineHeight = 18.sp,
                                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                                maxLines = 1,
                            )
                        }
                    }
            }
        }
    }
}

@Composable
private fun Logo() {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Image(painterResource(R.drawable.launcher), null, Modifier.size(34.dp))
        Text(
            "DuctDelta",
            color = Ink,
            fontFamily = Face,
            fontSize = 23.sp,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = (-1).sp,
        )
    }
}

@Composable
private fun FieldModel.Login(typing: Boolean, insets: SignInInsets) {
    val height =
        (LocalWindowInfo.current.containerSize.height / LocalDensity.current.density).toInt()
    val context = LocalContext.current
    var help by remember { mutableStateOf(false) }
    val compactCode =
        height - WindowInsets.ime.getBottom(LocalDensity.current) / LocalDensity.current.density <
            470 || LocalDensity.current.fontScale >= 1.3f
    val layout = CodeLayout(typing, compactCode, field("code").length, verifySeconds)
    if (!typing || !codeSent && layout.showWelcome) {
        Logo()
        if (
            !typing &&
                !codeSent &&
                !workspace.serverChanged &&
                error.isEmpty() &&
                height >= 600 &&
                !compactCode
        )
            StudioPhoto(height = (height - 485).coerceIn(128, 300).dp)
    }
    if (!codeSent) {
        if (workspace.serverChanged) {
            if (layout.showWelcome) {
                Heading("Server changed", 30)
                Copy(
                    "Keep this app installed. Ask your lead to restore the original server connection to finish earlier work.",
                    Ink,
                    17,
                )
            } else Alert("Server changed. Earlier work needs the original server.")
        } else if (layout.welcomeForEmail(error.isNotEmpty())) {
            Heading("Welcome back", 34)
            Copy("Enter your work email to receive a sign-in code.", size = 17)
        }
        WorkEmail(insets, layout.brief, if (compactCode) "me@work.test" else "you@company.com")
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
            if (resendSeconds > 0) "Retry in $resendSeconds s" else "Send code",
            enabled = !busy && resendSeconds == 0 && field("email").isNotBlank(),
        ) {
            login()
        }
    } else {
        if (!typing) Heading("Check your email", 32)
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (typing)
                IconButton({ back() }, enabled = !busy) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, "Change email", tint = Blue)
                }
            Copy(field("email"), Ink, 17, true)
        }
        Input("code", "Email code", "6 digits") { login() }
        if (error.isNotEmpty()) Alert(layout.feedback(error), true)
        else Copy(layout.expiry, Muted, 15)
        if (layout.showVerify)
            Action(
                if (verifySeconds > 0) "Retry in $verifySeconds s" else "Verify & sign in",
                enabled = !busy && field("code").length == 6 && verifySeconds == 0,
            ) {
                login()
            }
        if (resendSeconds > 0) Copy("Resend in $resendSeconds s", Muted, 15, true)
        else Link("Send a new code", Icons.Default.Email) { login(true) }
        if (!typing) Link("Change email", Icons.Default.Edit) { back() }
    }
    if (!typing) {
        Link("No invite or code?", Icons.Default.Info) { help = !help }
        if (help) {
            Copy(
                "Check your work email and spam folder. Ask your company administrator to check your invitation."
            )
            Action("Email your administrator", false) {
                runCatching {
                        context.startActivity(
                            Intent(
                                Intent.ACTION_SENDTO,
                                "mailto:?subject=DuctDelta%20invitation".toUri(),
                            )
                        )
                    }
                    .onFailure { error = "Contact your company administrator directly." }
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
        Copy("Checking for updates…", Muted, 15)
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
private fun FieldModel.Content(page: Page, revision: Int) {
    if (route.path.isNotEmpty() && record.length() == 0) {
        if (busy && page in listOf(Page.JOB, Page.REPORT, Page.VISIT, Page.LOG))
            LoadingDetail(workspace, route)
        if (page == Page.DAY && !busy)
            Link("History", Icons.Default.DateRange) {
                go(Page.HISTORY, context = field("assigned"))
            }
        if (!busy) Action("Try again") { perform { load() } }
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
        Page.LOG -> Visit()
        Page.REPORT,
        Page.REPAIR,
        Page.EDIT -> Repair()
    }
}
