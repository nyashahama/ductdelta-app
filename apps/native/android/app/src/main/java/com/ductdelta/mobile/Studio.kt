package com.ductdelta.mobile

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.*

val Blue = Color(0xFF193FCD)
val Ink = Color(0xFF101318)
val Muted = Color(0xFF404957)
val Mist = Color(0xFFF5F6F8)
val Sunken = Color(0xFFE9ECF0)
val Sky = Color(0xFFE7EEFF)
val OnSecondary = Color(0xFF173CC9)
val MeterAmber = Color(0xFFFFBB61)
val MeterBlue = Color(0xFF97B7FF)
val Mint = Color(0xFF91F5D0)
val Navy = Color(0xFF121929)
val SafetySurface = Color(0xFFFFF3CD)
val SafetyText = Color(0xFF451A03)
val DangerSurface = Color(0xFFFFE8E6)
val Red = Color(0xFF961D21)
val DangerOnNavy = Color(0xFFFFACA8)
val Border = Color(0xFFDDE0E5)
val StrongBorder = Color(0xFF707A8B)
val White = Color.White
val Face =
    FontFamily(
        Font(R.font.geist_regular),
        Font(R.font.geist_medium, FontWeight.Medium),
        Font(R.font.geist_semibold, FontWeight.SemiBold),
    )
val Mono = FontFamily(Font(R.font.geistmono_medium))
val pill = RoundedCornerShape(50)
val rounded = RoundedCornerShape(16.dp)

@Composable
private fun labelWidth(text: String, size: Int): Int {
    val style = TextStyle(
        fontFamily = Face,
        fontWeight = FontWeight.SemiBold,
        fontSize = size.sp,
        letterSpacing = (-0.25).sp,
    )
    return rememberTextMeasurer().measure(text, style, softWrap = false).size.width
}

@Composable
fun Copy(
    text: String,
    color: Color = Muted,
    size: Int = 16,
    bold: Boolean = false,
    modifier: Modifier = Modifier,
    textAlign: TextAlign? = null,
    lineHeight: Int = size + 6,
) {
    if (text.isNotBlank())
        Text(
            text,
            modifier,
            color = color,
            fontFamily = Face,
            fontSize = size.sp,
            fontWeight = if (bold) FontWeight.SemiBold else FontWeight.Normal,
            textAlign = textAlign,
            letterSpacing = (-0.25).sp,
            lineHeight = lineHeight.sp,
        )
}

@Composable
fun Heading(title: String, size: Int = 23, color: Color = Ink) {
    Text(
        title,
        Modifier.semantics { heading() },
        fontSize = size.sp,
        fontFamily = Face,
        fontWeight = FontWeight.SemiBold,
        lineHeight = (size + 5).sp,
        letterSpacing = (-size * 0.04).sp,
        color = color,
    )
}

@Composable
fun Kicker(text: String, color: Color = OnSecondary) {
    if (text.isNotBlank())
        Text(
            text.uppercase(),
            color = color,
            fontFamily = Mono,
            fontSize = 12.sp,
            lineHeight = 17.sp,
            letterSpacing = 0.6.sp,
        )
}

@Composable
fun Panel(
    color: Color = Mist,
    onClick: (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(
        Modifier.fillMaxWidth()
            .clip(RoundedCornerShape(20.dp))
            .background(color)
            .then(
                if (onClick == null) Modifier
                else Modifier.clickable(role = Role.Button, onClick = onClick)
            )
            .padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(9.dp),
        content = content,
    )
}

@Composable
fun Action(
    label: String,
    primary: Boolean = true,
    icon: ImageVector? = null,
    danger: Boolean = false,
    enabled: Boolean = true,
    shortLabel: String? = null,
    reserveLabel: String? = null,
    onClick: () -> Unit,
) {
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    Button(
        {
            // On Android 8 an input can keep the soft keyboard visible after
            // a clear and refocus. Leave the results area open on submission.
            keyboard?.hide()
            focus.clearFocus()
            onClick()
        },
        Modifier.fillMaxWidth()
            .heightIn(
                min = if (shortLabel != null) 48.dp else if (primary || danger) 60.dp else 50.dp
            ),
        shape = rounded,
        enabled = enabled,
        colors =
            ButtonDefaults.buttonColors(
                containerColor = if (danger) Red else if (primary) Blue else Sky,
                contentColor = if (primary || danger) White else OnSecondary,
                disabledContainerColor = Sunken,
                disabledContentColor = Muted,
            ),
        contentPadding = PaddingValues(14.dp, if (shortLabel == null) 12.dp else 4.dp),
    ) {
        if (icon != null) {
            Icon(icon, null)
            Spacer(Modifier.width(9.dp))
        }
        val space =
            if (reserveLabel == null) Modifier
            else {
                val width = labelWidth(reserveLabel, 17)
                Modifier.widthIn(min = with(LocalDensity.current) { width.toDp() })
            }
        Copy(
            shortLabel ?: label,
            LocalContentColor.current,
            17,
            true,
            if (shortLabel == null) space else space.clearAndSetSemantics { contentDescription = label },
            textAlign = if (reserveLabel == null) null else TextAlign.Center,
        )
    }
}

@Composable
fun Link(
    label: String,
    icon: ImageVector? = null,
    detail: String = "",
    danger: Boolean = false,
    expanded: Boolean? = null,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth()
            .clip(rounded)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics {
                if (expanded != null)
                    stateDescription =
                        if (expanded) CommonStrings.expanded else CommonStrings.collapsed
            }
            .heightIn(min = 52.dp)
            .padding(vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (icon != null)
            Box(
                Modifier.size(42.dp).background(if (danger) DangerSurface else Sky, pill),
                contentAlignment = Alignment.Center,
            ) {
                Icon(icon, null, tint = if (danger) Red else OnSecondary)
            }
        Column(Modifier.weight(1f)) {
            Copy(label, if (!enabled) Muted else if (danger) Red else Ink, 17, true)
            Copy(detail, size = 14)
        }
        Icon(
            when (expanded) {
                true -> Icons.Default.KeyboardArrowUp
                false -> Icons.Default.KeyboardArrowDown
                null -> Icons.AutoMirrored.Filled.KeyboardArrowRight
            },
            null,
            tint = Muted,
        )
    }
}

@Composable
fun Alert(text: String, danger: Boolean = false) {
    if (text.isBlank()) return
    val color = if (danger) Red else SafetyText
    Row(
        Modifier.fillMaxWidth()
            .background(if (danger) DangerSurface else SafetySurface, rounded)
            .padding(14.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
        horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        Icon(Icons.Default.Warning, null, tint = color)
        Copy(text, color, 16, true)
    }
}

internal val LocalTypingHeight = compositionLocalOf { 0 }

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FieldModel.Input(
    name: String,
    label: String,
    hint: String = "",
    lines: Int = 1,
    keyboard: KeyboardType = KeyboardType.Text,
    onSearch: (() -> Unit)? = null,
    inlineWarning: String? = null,
    initialValue: String = "",
    accessory: (@Composable () -> Unit)? = null,
    shortLabel: String? = null,
    onDone: (() -> Unit)? = null,
) {
    val focus = LocalFocusManager.current
    val target = remember { androidx.compose.ui.focus.FocusRequester() }
    val requester = remember { BringIntoViewRequester() }
    val problem = inlineWarning ?: reportWarnings.firstOrNull { it.field == name }?.message
    val controller = LocalSoftwareKeyboardController.current
    if (!busy && focusRequest == name) {
        val visible = WindowInsets.isImeVisible
        LaunchedEffect(route, name) {
            withFrameNanos {}
            if (focusRequest == name && !busy) {
                target.requestFocus()
                // A direct tap already reopens the IME. A clear or retry
                // can request focus on a field that kept focus after Back.
                if (!visible && (onSearch != null || name == "code")) controller?.show()
                // Adding a long code pushes the already focused field down.
                // Hardware Return changes neither focus nor keyboard insets.
                try {
                    requester.bringIntoView()
                } finally {
                    if (focusRequest == name) focusRequest = ""
                }
            }
        }
    }
    if (name == "symptom" && route.page == Page.START && focusIssue) {
        LaunchedEffect(route, busy) {
            if (!busy) {
                withFrameNanos {}
                target.requestFocus()
                focusIssue = false
            }
        }
    }
    val type =
        when (name) {
            "code" -> KeyboardType.NumberPassword
            else -> keyboard
        }
    val semantic =
        when (name) {
            "code" -> Modifier.semantics { contentType = ContentType.SmsOtpCode }
            else -> Modifier
        }
    val value = fields[name] ?: initialValue
    val clear: @Composable () -> Unit = {
        IconButton(
            { clearSearchInput(name) },
            enabled = !busy,
        ) {
            Icon(Icons.Default.Close, CommonStrings.clearSearch)
        }
    }
    var focused by remember { mutableStateOf(false) }
    var labelHeight by remember { mutableIntStateOf(0) }
    var correction by remember(problem) { mutableIntStateOf(0) }
    val density = LocalDensity.current
    val viewport = if (focused) LocalTypingHeight.current else 0
    val style = TextStyle(fontFamily = Face, fontSize = 17.sp, lineHeight = 23.sp, color = Ink)
    // At large accessibility sizes the font itself can be taller than
    // 23 sp. Measure the row advance used by the editor before fitting it.
    val rowHeight =
        if (viewport > 0 && lines > 1) {
            val measurer = rememberTextMeasurer()
            remember(measurer, style) {
                val sample = measurer.measure("H\nH", style)
                kotlin.math.ceil(sample.getLineBaseline(1) - sample.getLineBaseline(0)).toInt()
            }
        } else 0
    val tight =
        viewport in 1 until with(density) { (21.sp.toDp() + 23.sp.toDp() * 2 + 48.dp).roundToPx() }
    val rows =
        with(LocalDensity.current) {
            // Field padding, the label gap and 2 dp for rounding.
            typingRows(
                lines,
                viewport,
                labelHeight,
                maxOf(23.sp.roundToPx(), rowHeight),
                (if (tight) 36.dp else 40.dp).roundToPx(),
                correction,
            )
        }
    LaunchedEffect(viewport, labelHeight, correction) {
        if (viewport > 0 && labelHeight > 0) {
            withFrameNanos {}
            if (focused) requester.bringIntoView()
        }
    }
    Column(
        Modifier.fillMaxWidth().bringIntoViewRequester(requester).semantics {
            if (BuildConfig.DEBUG) testTagsAsResourceId = true
        },
        verticalArrangement = Arrangement.spacedBy(if (tight) 2.dp else 6.dp),
    ) {
        if (route.page != Page.FIND) {
            val measureLabel = Modifier.onSizeChanged { labelHeight = it.height }
            val line = if (tight) 17 else 21
            if (shortLabel == null) Copy(label, Ink, 15, true, measureLabel, lineHeight = line)
            else
                BoxWithConstraints(measureLabel) {
                    val visible = if (labelWidth(label, 15) <= constraints.maxWidth) label else shortLabel
                    Copy(visible, Ink, 15, true, lineHeight = line)
                }
        }
        OutlinedTextField(
            value,
            inputEdits.onChange { input -> if (name == "code") enterCode(input) else set(name, input) },
            Modifier.fillMaxWidth()
                .focusRequester(target)
                .onFocusChanged { focused = it.isFocused }
                .then(semantic)
                .semantics {
                    contentDescription = label
                    if (BuildConfig.DEBUG) testTag = "input-$name"
                    if (problem != null) error(problem)
                },
            isError = problem != null,
            enabled = !busy,
            singleLine = lines == 1,
            minLines = minOf(lines, rows),
            maxLines = rows,
            textStyle = style,
            shape = RoundedCornerShape(14.dp),
            colors =
                OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = Blue,
                    cursorColor = Blue,
                    errorBorderColor = Red,
                    errorCursorColor = Red,
                    unfocusedBorderColor = StrongBorder,
                    unfocusedContainerColor = White,
                    focusedContainerColor = White,
                ),
            placeholder = { Copy(hint, Muted, 16) },
            trailingIcon = if (onSearch != null && value.isNotEmpty()) clear else accessory,
            keyboardOptions =
                KeyboardOptions(
                    keyboardType = type,
                    imeAction =
                        when {
                            onSearch != null -> ImeAction.Search
                            onDone != null -> ImeAction.Done
                            lines == 1 -> ImeAction.Next
                            else -> ImeAction.Default
                        },
                ),
            keyboardActions =
                KeyboardActions(
                    onDone = {
                        if (name != "pendingCode" || value.isBlank()) {
                            controller?.hide()
                            focus.clearFocus()
                        }
                        onDone?.invoke()
                    },
                    onSearch = {
                        controller?.hide()
                        focus.clearFocus()
                        onSearch?.invoke()
                    },
                ),
        )
        if (problem != null)
            Copy(
                problem,
                Red,
                15,
                true,
                Modifier.onSizeChanged {
                        correction = it.height + with(density) { 6.dp.roundToPx() }
                    }
                    .semantics { liveRegion = LiveRegionMode.Polite },
            )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun Options(values: List<Pair<String, String>>, selected: String, select: (String) -> Unit) {
    FlowRow(
        modifier = Modifier.fillMaxWidth().selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        for ((key, label) in values) {
            val active = key == selected
            Row(
                Modifier.clip(RoundedCornerShape(14.dp))
                    .background(if (active) Blue else Mist)
                    .selectable(active, role = Role.RadioButton) { select(key) }
                    .heightIn(min = 48.dp)
                    .padding(horizontal = 12.dp, vertical = 9.dp),
                horizontalArrangement = Arrangement.spacedBy(7.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (active) Icon(Icons.Default.CheckCircle, null, Modifier.size(18.dp), tint = White)
                else Box(Modifier.size(18.dp).border(1.5.dp, StrongBorder, pill))
                Copy(label, if (active) White else Ink, 15, true)
            }
        }
    }
}

@Composable
fun StudioPhoto(column: Int = 0, row: Int = 0, height: Dp = 190.dp) {
    val resources = LocalResources.current
    val photo =
        remember(resources, column, row) {
            val bitmap = BitmapFactory.decodeResource(resources, R.drawable.studio)
            val w = bitmap.width / 2
            val h = bitmap.height / 2
            Bitmap.createBitmap(bitmap, column * w + 3, row * h + 3, w - 6, h - 6).asImageBitmap()
        }
    Image(
        photo,
        null,
        Modifier.fillMaxWidth().height(height).clip(RoundedCornerShape(22.dp)),
        contentScale = ContentScale.Crop,
    )
}

@Composable
fun FieldModel.ReportGroup(
    name: String,
    focusHeading: String? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val headingFocus =
        if (focusHeading != null) remember { androidx.compose.ui.focus.FocusRequester() } else null
    val keyboard = LocalSoftwareKeyboardController.current
    val target = remember { BringIntoViewRequester() }
    val preview = with(LocalDensity.current) { 220.dp.toPx() }
    var height by remember { mutableIntStateOf(0) }
    Column(
        Modifier.fillMaxWidth().bringIntoViewRequester(target).onSizeChanged { height = it.height },
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (focusHeading != null && headingFocus != null) {
            Box(
                Modifier.focusRequester(headingFocus)
                    .semantics(mergeDescendants = true) { heading() }
                    .focusable()
            ) {
                Kicker(focusHeading)
            }
        }
        content()
    }
    if (!busy && focusRequest == name) {
        LaunchedEffect(route, name) {
            withFrameNanos {}
            if (!busy && focusRequest == name) {
                // On Android 8 clearing focus alone can reopen the keyboard
                // on the first input as the previous form returns.
                if (headingFocus != null) {
                    headingFocus.requestFocus()
                    keyboard?.hide()
                }
                // For a long disclosure show its heading and first control.
                if (height > preview)
                    target.bringIntoView(androidx.compose.ui.geometry.Rect(0f, 0f, 1f, preview))
                else target.bringIntoView()
                if (focusRequest == name) focusRequest = ""
            }
        }
    }
}

@Composable
fun Confirm(
    label: String,
    detail: String,
    dangerous: Boolean = false,
    validate: () -> Boolean = { true },
    enabled: Boolean = true,
    shortLabel: String? = null,
    removalContext: String? = null,
    primary: Boolean = true,
    review: List<Pair<String, String>> = emptyList(),
    pinActions: Boolean = false,
    confirm: () -> Unit,
) {
    var visible by remember { mutableStateOf(false) }
    if (removalContext != null) {
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
            TextButton(
                { if (validate()) visible = true },
                enabled = enabled,
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Row(
                    Modifier.clearAndSetSemantics {
                        contentDescription = label + ", " + removalContext.replace("\n", ", ")
                    },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Default.Delete, null, tint = Red, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.width(8.dp))
                    Copy(label, Red, 16, true)
                }
            }
        }
    } else if (dangerous && !primary) {
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
            TextButton(
                { if (validate()) visible = true },
                enabled = enabled,
                modifier = Modifier.heightIn(min = 48.dp),
            ) { Copy(label, if (enabled) Red else Muted, 16, true) }
        }
    } else
        Action(
            label,
            primary = primary && !dangerous,
            danger = dangerous,
            enabled = enabled,
            shortLabel = shortLabel,
        ) {
            if (validate()) visible = true
        }
    if (visible)
        FieldAlert(
            onDismissRequest = { visible = false },
            title = { Heading(label + "?") },
            pinActions = pinActions || review.isNotEmpty(),
            text = {
                Copy(if (removalContext != null) removalContext + "\n\n" + detail else detail)
                for ((heading, value) in review) {
                    Spacer(Modifier.height(14.dp))
                    Copy(heading, Ink, bold = true)
                    Copy(value)
                }
            },
            confirmButton = {
                AlertChoice(label, danger = dangerous) {
                    visible = false
                    confirm()
                }
            },
            dismissButton = { AlertChoice(CommonStrings.goBack) { visible = false } },
        )
}
