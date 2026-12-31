package com.ductdelta.mobile

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.text.modifiers.TextAutoSizeLayoutScope
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.*
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

val MeterVerdict.tint: Color
    get() = when (this) {
        MeterVerdict.REFERENCE -> MeterBlue
        MeterVerdict.WITHIN -> Mint
        MeterVerdict.OUTSIDE -> MeterAmber
    }

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ExpectedReading(scale: MeterScale, unitLabel: String) {
    Column(
        Modifier.fillMaxWidth()
            .background(Navy, rounded)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            Kicker(VisitStrings.expected, Mint)
            Heading(scale.expected(unitLabel), 24, White)
        }
        ScaleMarks(scale, dial = false)
    }
}

@Composable
fun ScaleMarks(scale: MeterScale, dial: Boolean) {
    val low = scale.position(scale.target - (scale.tolerance ?: 0.0))
    val high = scale.position(scale.target + (scale.tolerance ?: 0.0))
    Canvas(Modifier.fillMaxWidth().height(if (dial) 80.dp else 21.dp)) {
        val center = Offset(size.width / 2, size.height - 5.dp.toPx())
        val radius = center.y - 2.dp.toPx()
        fun point(position: Float, inset: Float): Offset {
            if (!dial) return Offset(5.dp.toPx() + (size.width - 10.dp.toPx()) * position, inset)
            val radians = PI * (1 + position)
            return center +
                Offset(cos(radians).toFloat(), sin(radians).toFloat()) * (radius - inset)
        }
        // Narrow tolerances can fall entirely between ticks.
        if (high > low) {
            for (segment in 0 until 32) {
                val a = low + (high - low) * segment / 32
                val b = low + (high - low) * (segment + 1) / 32
                drawLine(Mint, point(a, 2.dp.toPx()), point(b, 2.dp.toPx()), 3.dp.toPx(), StrokeCap.Round)
            }
        }
        for (tick in 0..50) {
            val index = tick / 50f
            val inRange = scale.tolerance != null && index in low..high
            val major = tick % 5 == 0
            drawLine(
                if (inRange) Mint else if (major) White else Color(0xFF8190AA),
                point(index, 1.dp.toPx()),
                point(index, (if (major || inRange) 12.dp else 7.dp).toPx()),
                if (major || inRange) 2.dp.toPx() else 1.dp.toPx(),
                StrokeCap.Round,
            )
        }
        val target = point(scale.position(scale.target), 16.dp.toPx())
        // At the target's inset, leave two dp between its edge and the needle.
        val clearOfNeedle = scale.reading?.let { reading ->
            val marker = point(scale.position(reading), 16.dp.toPx())
            (marker - target).getDistance() >= (if (dial) 8.dp else 10.dp).toPx()
        } ?: true
        if (clearOfNeedle)
            drawCircle(if (scale.tolerance == null) MeterBlue else Mint, 3.dp.toPx(), target)
        scale.reading?.let { reading ->
            val position = scale.position(reading)
            val color = scale.verdict.tint
            val base = if (dial) center else point(position, size.height - 5.dp.toPx())
            // Separate the needle from a matching tick or band.
            val tip = point(position, 3.dp.toPx())
            drawLine(Navy, base, tip, 6.dp.toPx(), StrokeCap.Round)
            drawCircle(Navy, 5.dp.toPx(), base)
            drawLine(color, base, tip, 3.dp.toPx(), StrokeCap.Round)
            drawCircle(color, 4.dp.toPx(), base)
            drawCircle(Navy, 1.5.dp.toPx(), base)
        }
    }
}

@Composable
private fun MeterUnits(choices: Map<String, UnitSpec>, unit: String, select: (String) -> Unit) {
    val label = choices.getValue(unit).label
    if (choices.size == 1) {
        Copy(label, Blue, 16, true)
        return
    }
    BoxWithConstraints {
        val measure = rememberTextMeasurer()
        val style = TextStyle(fontFamily = Face, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
        val width =
            with(LocalDensity.current) {
                choices.values.fold(0.dp) { total, spec ->
                    total +
                        maxOf(48.dp, measure.measure(spec.label, style).size.width.toDp() + 16.dp)
                } + 4.dp * (choices.size - 1)
            }
        if (width <= maxWidth) {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                for ((key, spec) in choices) {
                    val active = key == unit
                    Box(
                        Modifier.clip(pill)
                            .background(if (active) Blue else Mist)
                            .semantics { selected = active }
                            .clickable(role = Role.RadioButton) { select(key) }
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .padding(horizontal = 8.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Copy(spec.label, if (active) White else Ink, 15, true)
                    }
                }
            }
        } else {
            var expanded by remember { mutableStateOf(false) }
            Row(
                Modifier.clip(pill)
                    .background(Blue)
                    .clickable(role = Role.Button, onClickLabel = ReadingStrings.changeUnit) {
                        expanded = true
                    }
                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    .padding(horizontal = 6.dp),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicText(
                    label,
                    Modifier.weight(1f, false),
                    style.copy(color = White),
                    maxLines = 1,
                    autoSize = TextAutoSize.StepBased(10.sp, 15.sp),
                )
                Icon(Icons.Default.ArrowDropDown, null, Modifier.size(18.dp), tint = White)
            }
            DropdownMenu(expanded, { expanded = false }) {
                for ((key, spec) in choices) {
                    DropdownMenuItem(
                        text = { Copy(spec.label, Ink, 16, key == unit) },
                        onClick = {
                            expanded = false
                            select(key)
                        },
                    )
                }
            }
        }
    }
}

// Fit the labels within the readout before moving any keys. A long quantity
// or queue count must still wrap at the minimum size instead of losing digits.
private data class MeterLabelSize(
    val maxSp: Int,
    val lines: Int,
    val maxHeightPx: Int = Int.MAX_VALUE,
) : TextAutoSize {
    override fun TextAutoSizeLayoutScope.getFontSize(
        constraints: Constraints,
        text: AnnotatedString,
    ): TextUnit {
        for (size in maxSp downTo 10) {
            val result = performLayout(constraints, text, size.sp)
            if (result.lineCount <= lines && result.size.height <= maxHeightPx && !result.hasVisualOverflow)
                return size.sp
        }
        return 9.sp
    }
}

@Composable
internal fun FieldModel.MeterSync(status: MeterStatus, besideScale: Boolean = false) {
    val width = if (besideScale) Modifier.width(84.dp) else Modifier.fillMaxWidth()
    Box(
        width
            .clip(rounded)
            .background(if (besideScale) Sky else Navy)
            .clickable(role = Role.Button, onClickLabel = CommonStrings.reviewChanges) { go(Page.SYNC) }
            .heightIn(min = 48.dp)
            .padding(horizontal = 4.dp),
        contentAlignment = Alignment.Center,
    ) {
        val label = Modifier.clearAndSetSemantics { contentDescription = status.full }
        if (besideScale) {
            BasicText(
                status.compact,
                label,
                style =
                    TextStyle(
                        fontFamily = Face,
                        fontWeight = FontWeight.SemiBold,
                        color = OnSecondary,
                        textAlign = TextAlign.Center,
                        lineHeight = 15.sp,
                        letterSpacing = (-0.25).sp,
                    ),
                autoSize = MeterLabelSize(maxSp = 12, lines = 3),
            )
        } else Copy(status.full, White, 15, true, label, textAlign = TextAlign.Center)
    }
}

@Composable
private fun MeterRange(
    scale: MeterScale,
    label: String,
    correction: MeterCorrection?,
    layout: MeterLayout,
    help: Boolean,
    besideSync: Boolean,
) {
    val range = ReadingStrings.expected(scale.expected(label))
    val comparison = correction?.hint ?:
        if (scale.tolerance == null && scale.reading != null) ReadingStrings.reference
        else scale.comparison(label)
    val color = if (correction != null) DangerOnNavy else scale.verdict.tint
    if (help) {
        Copy(range, Sky, 15)
        Copy(comparison, color, 16, true)
        return
    }
    val density = LocalDensity.current
    // Reserve both rows in every unit. A longer converted target must never
    // displace the keypad, even with a difference or correction beside it.
    val tight = layout.shortDisplay && density.fontScale <= 1.15f
    val full = comparison.ifEmpty { ReadingStrings.enter }
    val above = (scale.reading ?: scale.target) > scale.target
    val status = if (above) ReadingStrings.above else ReadingStrings.below
    val brief = if (above) ReadingStrings.high else ReadingStrings.low
    val size = if (tight) 12.sp else 16.sp
    val style = TextStyle(fontFamily = Face, fontSize = size, fontWeight = FontWeight.SemiBold, color = color)
    if (tight || besideSync || density.fontScale > 1.15f) {
        val line =
            when {
                tight -> layout.rangeLine.dp
                // Allow two lines of a long expected value beside the offline status.
                layout.toolsBesideKeys -> 35.dp
                else -> with(density) { 21.sp.toDp() }
            }
        BasicText(
            range,
            Modifier.fillMaxWidth().heightIn(min = line).wrapContentHeight(),
            style.copy(color = Sky),
            // With nonlinear font scaling two single-line labels can have
            // different heights. Fit the reserved row in both dimensions.
            autoSize =
                MeterLabelSize(
                    maxSp = if (tight) 12 else 15,
                    lines = 1,
                    maxHeightPx = with(density) { line.roundToPx() },
                ),
        )
    } else Copy(range, Sky, 15)
    val measure = rememberTextMeasurer()
    val height = if (tight) layout.rangeLine.dp else with(density) { 22.sp.toDp() }
    BoxWithConstraints(
        Modifier.fillMaxWidth().height(height).clearAndSetSemantics {
            contentDescription = full
        },
        contentAlignment = Alignment.CenterStart,
    ) {
        val visible =
            when {
                !scale.outside || measure.measure(full, style).size.width <= constraints.maxWidth ->
                    full
                measure.measure(status, style).size.width <= constraints.maxWidth -> status
                else -> brief
            }
        BasicText(
            visible,
            style = style,
            maxLines = 1,
            autoSize = TextAutoSize.StepBased(9.sp, size),
        )
    }
}

@Composable
internal fun meterLayout(): MeterLayout {
    val density = LocalDensity.current
    val bars = WindowInsets.safeDrawing
    val size = LocalWindowInfo.current.containerSize
    val direction = LocalLayoutDirection.current
    val height = size.height - bars.getTop(density) - bars.getBottom(density)
    val width = size.width - bars.getLeft(density, direction) - bars.getRight(density, direction)
    return MeterLayout(height / density.density, density.fontScale, width / density.density)
}

@Composable
private fun MeterEditor(
    layout: MeterLayout,
    controls: Density,
    display: @Composable () -> Unit,
    digits: @Composable () -> Unit,
    tools: @Composable (Modifier) -> Unit,
    action: @Composable () -> Unit,
) {
    val readout: @Composable () -> Unit = {
        display()
        if (!layout.toolsBesideKeys) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                tools(Modifier.weight(1f))
            }
        }
    }
    if (layout.sideBySide) {
        Row(horizontalArrangement = Arrangement.spacedBy(layout.columnGap.dp)) {
            Column(
                Modifier.widthIn(min = layout.minDisplay.dp).fillMaxWidth(0.5f),
                verticalArrangement = Arrangement.spacedBy(layout.sectionGap.dp),
            ) {
                CompositionLocalProvider(LocalDensity provides controls, content = readout)
                action()
            }
            CompositionLocalProvider(LocalDensity provides controls, content = digits)
        }
    } else {
        CompositionLocalProvider(LocalDensity provides controls) {
            readout()
            if (layout.toolsBesideKeys) {
                Row(horizontalArrangement = Arrangement.spacedBy(layout.columnGap.dp)) {
                    Box(Modifier.weight(1f)) { digits() }
                    Column(
                        Modifier.width(layout.toolWidth.dp)
                            .height(layout.keypadHeight.dp)
                            .background(Sky, rounded),
                        verticalArrangement = Arrangement.SpaceBetween,
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        tools(Modifier.heightIn(min = 48.dp))
                    }
                }
            } else digits()
        }
        action()
    }
}

@Composable
fun FieldModel.Reading(card: Record, inlineSync: MeterStatus?) {
    val expected = card.obj("expected")
    val source = expected.str("unit")
    val preferred = preferredUnit(source, company.str("unit_system"))
    val compatible = meterUnits(source, specs)
    val selectedUnit = field("unit")
    val unit = selectedUnit.ifBlank { preferred }
    val spec = compatible[unit]
    if (spec == null) {
        if (inlineSync != null) MeterSync(inlineSync)
        Alert(ReadingStrings.unavailable, true)
        Action(CorrectionStrings.back) { back() }
        return
    }
    val raw = field("reading")
    val number = spec.parse(raw)
    val correction = spec.meterCorrection(raw, number)
    val density = LocalDensity.current
    val layout = meterLayout()
    val compact = layout.compact
    val short = layout.shortDisplay && !layout.sideBySide
    val scale = meterScale(expected, unit, number)
    var help by remember(route) { mutableStateOf(false) }
    val haptic = LocalHapticFeedback.current
    fun changeValue(text: String) {
        // Store the displayed default once. A faster unit tap may already have selected another.
        if (text.isNotEmpty() && field("unit").isEmpty()) set("unit", unit)
        set("reading", text)
        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
    }
    val controls = Density(density.density, density.fontScale.coerceAtMost(1.5f))
    val display: @Composable () -> Unit = {
        Column(
            Modifier.fillMaxWidth()
                .background(Navy, rounded)
                .padding(
                    horizontal = 13.dp,
                    vertical = if (short) 2.dp else if (compact) 6.dp else 12.dp,
                ),
            verticalArrangement = Arrangement.spacedBy(layout.readoutGap.dp),
        ) {
            val backButton: @Composable () -> Unit = {
                IconButton({ if (help) help = false else back() }) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, CommonStrings.back, tint = White)
                }
            }
            val unitLabel: @Composable () -> Unit = {
                Text(
                    spec.label,
                    color = Mint,
                    fontFamily = Face,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = if (short) 14.sp else 17.sp,
                    lineHeight = if (short) 17.sp else 22.sp,
                )
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                if (layout.inlineBack && !layout.toolsBesideKeys) backButton()
                Column(
                    Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(layout.readoutGap.dp),
                ) {
                    // On the smallest screens put the unit beside the value.
                    // A wider label must not reflow the title or shift a key.
                    Row(
                        if (layout.toolsBesideKeys) Modifier.height(layout.promptHeight.dp) else Modifier,
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        if (layout.toolsBesideKeys) backButton()
                        BasicText(
                            card.str("title"),
                            Modifier.weight(1f).semantics { heading() },
                            style =
                                TextStyle(
                                    color = Sky,
                                    fontFamily = Face,
                                    fontWeight = FontWeight.SemiBold,
                                    lineHeight =
                                        when {
                                            layout.toolsBesideKeys -> 15.sp
                                            short -> 17.sp
                                            else -> 20.sp
                                        },
                                    letterSpacing = (-0.2).sp,
                                ),
                            maxLines = layout.titleLines,
                            overflow = TextOverflow.Ellipsis,
                            autoSize = TextAutoSize.StepBased(12.sp, if (short) 13.sp else 15.sp),
                        )
                        if (!layout.toolsBesideKeys) unitLabel()
                    }
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            Modifier.weight(1f)
                                .height(if (short) 34.dp else if (compact) 50.dp else 48.dp),
                            contentAlignment = Alignment.CenterStart,
                        ) {
                            BasicText(
                                raw.ifEmpty { "—" },
                                Modifier.semantics {
                                    liveRegion = LiveRegionMode.Polite
                                    contentDescription =
                                        if (raw.isEmpty()) ReadingStrings.empty
                                        else "$raw ${spec.label}"
                                },
                                style =
                                    TextStyle(
                                        color = White,
                                        fontFamily = Face,
                                        fontWeight = FontWeight.SemiBold,
                                        fontFeatureSettings = "tnum",
                                    ),
                                maxLines = 1,
                                autoSize =
                                    TextAutoSize.StepBased(
                                        if (layout.toolsBesideKeys) 10.sp else 12.sp,
                                        34.sp,
                                    ),
                            )
                        }
                        if (layout.toolsBesideKeys) unitLabel()
                    }
                }
            }
            if (scale != null) {
                // The linear scale and its two labels already reserve a full touch target.
                // Leave the full width above them for the prompt and entered digits.
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(
                        Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(layout.readoutGap.dp),
                    ) {
                        if (help || layout.showMarks) ScaleMarks(scale, !compact)
                        MeterRange(scale, spec.label, correction, layout, help, inlineSync != null)
                    }
                    if (inlineSync != null) MeterSync(inlineSync, besideScale = true)
                }
            } else if (inlineSync != null) MeterSync(inlineSync, besideScale = true)
        }
    }
    val tools: @Composable (Modifier) -> Unit = { unitBox ->
        Box(unitBox, contentAlignment = Alignment.CenterStart) {
            MeterUnits(compatible, unit) { set("unit", it) }
        }
        val steps = if (layout.toolsBesideKeys) listOf(1, -1) else listOf(-1, 1)
        for (direction in steps) {
            val enabled = adjustReading(raw, direction, unit, spec) != null
            IconButton(
                onClick = {
                    if (field("unit").ifBlank { preferred } == unit) {
                        adjustReading(field("reading"), direction, unit, spec)?.let {
                            changeValue(it)
                        }
                    }
                },
                enabled = enabled,
                modifier =
                    Modifier.semantics {
                        contentDescription =
                            if (direction < 0) ReadingStrings.decrease
                            else ReadingStrings.increase
                    },
            ) {
                Copy(if (direction < 0) "−" else "+", if (enabled) Blue else Muted, 22, true)
            }
        }
        IconButton({ help = true }) {
            Icon(Icons.Default.Info, ReadingStrings.help, tint = Blue)
        }
        IconButton({ changeValue(field("reading").dropLast(1)) }, enabled = raw.isNotEmpty()) {
            Icon(
                painterResource(R.drawable.backspace),
                ReadingStrings.delete,
                tint = if (raw.isEmpty()) Muted else Blue,
            )
        }
    }
    val digits: @Composable () -> Unit = {
        Column(verticalArrangement = Arrangement.spacedBy(layout.keyGap.dp)) {
            for (keys in listOf("123", "456", "789", "±0.")) {
                Row(horizontalArrangement = Arrangement.spacedBy(layout.keySpacing.dp)) {
                    keys.forEach { digit ->
                        Box(
                            Modifier.weight(1f)
                                .clip(rounded)
                                .background(Mist)
                                .semantics {
                                    if (digit == '±') contentDescription = ReadingStrings.sign
                                    if (digit == '.') contentDescription = ReadingStrings.decimal
                                }
                                .clickable(role = Role.Button) {
                                    changeValue(pressMeterKey(field("reading"), digit))
                                }
                                .heightIn(min = layout.keyHeight.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Copy("$digit", Ink, 23, true)
                        }
                    }
                }
            }
        }
    }
    if (help) {
        CompositionLocalProvider(LocalDensity provides controls, content = display)
        BackHandler { help = false }
        Action(ReadingStrings.keypad, false) { help = false }
        card.strings("safety").forEach { Alert(it) }
        Heading(card.str("title"))
        Copy(card.str("instruction"), Ink, 17)
        for (ref in card.rows("citations")) Link(
            ref.str("label"),
            Icons.Default.Info,
            ref.str("claim"),
        ) {
            go(if (ref.str("source") == "page") Page.DOCUMENT else Page.REPORT, ref.id)
        }
        return
    }

    MeterEditor(layout, controls, display, digits, tools) {
        ReadingAction(card, selectedUnit, raw, spec, number, correction)
    }
}

@Composable
private fun FieldModel.ReadingAction(
    card: Record,
    selectedUnit: String,
    raw: String,
    spec: UnitSpec,
    number: Double?,
    correction: MeterCorrection?,
) {
    val preferred = preferredUnit(card.obj("expected").str("unit"), company.str("unit_system"))
    val unit = selectedUnit.ifBlank { preferred }
    val unusual = number != null && number !in spec.normal
    when {
        unusual -> Alert(ReadingStrings.unusual)
        correction != null -> Alert(correction.explanation, true)
    }
    if (draftWriteFailed) return
    val saveReading = {
        if (
            !draftWriteFailed &&
                raw == field("reading") &&
                unit == field("unit").ifBlank { preferred } &&
                number != null
        ) {
            submit(
                event(
                    route.id,
                    "reading",
                    obj(
                        "for_card_seq" to route.version,
                        "quantity" to obj("unit" to unit, "value" to number),
                        "confirmed_out_of_range" to unusual,
                    ),
                ),
                Route(Page.VISIT, route.id, route.context),
            )
        }
    }
    if (unusual)
        key(raw, unit) {
            Confirm(
                ReadingStrings.unusualTitle,
                ReadingStrings.unusualQuestion(raw, spec.label),
                confirm = saveReading,
            )
        }
    else Action(ReadingStrings.save, enabled = number != null, onClick = saveReading)
}
