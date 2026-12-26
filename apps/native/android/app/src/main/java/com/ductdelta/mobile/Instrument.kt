package com.ductdelta.mobile

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material.icons.Icons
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
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

@Composable private fun ScaleMarks(scale:MeterScale, dial:Boolean) {
    val low = scale.position(scale.target-(scale.tolerance ?: 0.0))
    val high = scale.position(scale.target+(scale.tolerance ?: 0.0))
    Canvas(Modifier.fillMaxWidth().height(if (dial) 80.dp else 21.dp)) {
        val center = Offset(size.width/2,size.height - 5.dp.toPx())
        val radius = center.y - 2.dp.toPx()
        fun point(position:Float, inset:Float): Offset {
            if (!dial) return Offset(5.dp.toPx() + (size.width-10.dp.toPx())*position,inset)
            val radians = PI * (1+position)
            return center + Offset(cos(radians).toFloat(),sin(radians).toFloat())*(radius-inset)
        }
        for (tick in 0..50) {
            val index = tick/50f
            val inRange = index in low..high
            val major = tick % 5 == 0
            drawLine(if (inRange) Mint else if (major) White else Color(0xFF8190AA),
                point(index,1.dp.toPx()),point(index,(if (major || inRange) 12.dp else 7.dp).toPx()),
                if (major || inRange) 2.dp.toPx() else 1.dp.toPx(),StrokeCap.Round)
        }
        drawCircle(Mint,3.dp.toPx(),point(scale.position(scale.target),16.dp.toPx()))
        scale.reading?.let { reading ->
            val position = scale.position(reading)
            val color = if (scale.outside) Color(0xFFFFBB61) else Color(0xFF97B7FF)
            val base = if (dial) center else point(position,size.height-5.dp.toPx())
            drawLine(color,base,point(position,2.dp.toPx()),3.dp.toPx(),StrokeCap.Round)
            drawCircle(color,4.dp.toPx(),base)
        }
    }
}

@Composable private fun MeterUnits(choices: Map<String,UnitSpec>,unit:String,select:(String)->Unit) {
    val label = choices.getValue(unit).label
    if (choices.size == 1) {
        Copy(label,Blue,16,true)
        return
    }
    BoxWithConstraints {
        val measure = rememberTextMeasurer()
        val style = TextStyle(fontFamily = Face,fontSize = 15.sp,fontWeight = FontWeight.SemiBold)
        val width = with(LocalDensity.current) {
            choices.values.fold(0.dp) { total,spec ->
                total + maxOf(48.dp,measure.measure(spec.label,style).size.width.toDp()+16.dp)
            } + 4.dp*(choices.size-1)
        }
        if (width <= maxWidth) {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                for ((key,spec) in choices) {
                    val active = key == unit
                    Box(Modifier.clip(pill).background(if (active) Blue else Mist)
                        .semantics { selected = active }
                        .clickable(role = Role.RadioButton) { select(key) }
                        .sizeIn(minWidth = 48.dp,minHeight = 48.dp).padding(horizontal = 8.dp),
                        contentAlignment = Alignment.Center) { Copy(spec.label,if (active) White else Ink,15,true) }
                }
            }
        } else {
            var expanded by remember { mutableStateOf(false) }
            Row(Modifier.clip(pill).background(Blue).clickable(role = Role.Button,onClickLabel = "Change unit") { expanded = true }
                .heightIn(min = 48.dp).padding(horizontal = 6.dp),verticalAlignment = Alignment.CenterVertically) {
                BasicText(label,Modifier.weight(1f,false),style.copy(color = White),maxLines = 1,
                    autoSize = TextAutoSize.StepBased(10.sp,15.sp))
                Icon(Icons.Default.ArrowDropDown,null,Modifier.size(18.dp),tint = White)
            }
            DropdownMenu(expanded,{ expanded = false }) {
                for ((key,spec) in choices) {
                    DropdownMenuItem(text = { Copy(spec.label,Ink,16,key == unit) },onClick = {
                        expanded = false
                        select(key)
                    })
                }
            }
        }
    }
}

@Composable private fun CompactRange(scale:MeterScale,label:String,short:Boolean) {
    val range = "Expected " + scale.expected(label)
    val comparison = scale.comparison(label)
    val full = joined(range,comparison)
    val above = (scale.reading ?: scale.target) > scale.target
    val status = if (!scale.outside) comparison else if (above) "Above range" else "Below range"
    val brief = if (!scale.outside) comparison else if (above) "High" else "Low"
    val style = TextStyle(fontFamily = Face,fontSize = 13.sp,fontWeight = FontWeight.SemiBold,color = White)
    val measure = rememberTextMeasurer()
    BoxWithConstraints(Modifier.fillMaxWidth().height(if (short) 19.dp else 26.dp)
        .clearAndSetSemantics { contentDescription = full },contentAlignment = Alignment.CenterStart) {
        val visible = listOf(full,joined(range,status)).firstOrNull {
            measure.measure(it,style).size.width <= constraints.maxWidth
        } ?: joined(range,brief)
        BasicText(visible,style = style,maxLines = 1,autoSize = TextAutoSize.StepBased(8.sp,13.sp))
    }
}

@Composable fun FieldModel.Reading(card:Record) {
    val expected = card.obj("expected")
    val source = expected.str("unit")
    val preferred = preferredUnit(source,company.str("unit_system"))
    val compatible = specs.filter { it.value.dimension == specs[source]?.dimension }
    val unit = field("unit").ifBlank { preferred }
    val spec = compatible[unit]
    if (spec == null) {
        Alert("The expected unit is unavailable. Return to the visit and check the step.",true)
        return
    }
    val raw = field("reading")
    val number = spec.parse(raw)
    val density = LocalDensity.current
    val bars = WindowInsets.safeDrawing
    val available = LocalWindowInfo.current.containerSize.height - bars.getTop(density) - bars.getBottom(density)
    val compact = with(density) { available.toDp() < 725.dp || fontScale > 1.2f }
    val short = with(density) { available.toDp() < 565.dp }
    val unusual = number != null && number !in spec.normal
    val scale = meterScale(expected,unit,number)
    var help by remember(route) { mutableStateOf(false) }
    val haptic = LocalHapticFeedback.current
    fun changeValue(text:String) { set("reading",text); haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove) }
    Column(Modifier.fillMaxWidth().background(Navy,rounded)
        .padding(horizontal = 13.dp,vertical = if (short) 3.dp else if (compact) 6.dp else 12.dp),
        verticalArrangement = Arrangement.spacedBy(if (short) 1.dp else 5.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically,horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(card.str("title"),Modifier.weight(1f).semantics { heading() },color = Sky,fontFamily = Face,
                fontWeight = FontWeight.SemiBold,fontSize = if (short) 13.sp else 15.sp,
                lineHeight = if (short) 17.sp else 20.sp,maxLines = 1,overflow = TextOverflow.Ellipsis)
            Text(spec.label,color = Mint,fontFamily = Face,fontWeight = FontWeight.SemiBold,
                fontSize = if (short) 14.sp else 17.sp,lineHeight = if (short) 17.sp else 22.sp)
        }
        // Reserve the full row for the sign, point, 15 digits and first excess digit.
        Box(Modifier.fillMaxWidth().height(if (short) 36.dp else if (compact) 50.dp else 48.dp),
            contentAlignment = Alignment.CenterStart) {
            BasicText(raw.ifEmpty { "—" },style = TextStyle(color = White,fontFamily = Face,
                fontWeight = FontWeight.SemiBold,fontFeatureSettings = "tnum"),maxLines = 1,
                autoSize = TextAutoSize.StepBased(12.sp,34.sp))
        }
        if (scale != null) {
            ScaleMarks(scale,!compact)
            if (compact && !help) CompactRange(scale,spec.label,short)
            else {
                Copy("Expected " + scale.expected(spec.label),Sky,15)
                Copy(scale.comparison(spec.label).ifEmpty { "Enter the meter value" },
                    if (scale.outside) Color(0xFFFFCE88) else Mint,16,true)
            }
        }
    }
    if (help) {
        BackHandler { help = false }
        Action("Return to keypad",false) { help = false }
        card.strings("safety").forEach { Alert(it) }
        Heading(card.str("title"))
        Copy(card.str("instruction"),Ink,17)
        for (ref in card.rows("citations")) Link(ref.str("label"),Icons.Default.Info,ref.str("claim")) {
            go(if (ref.str("source") == "page") Page.DOCUMENT else Page.REPORT,ref.id)
        }
        return
    }
    Row(Modifier.fillMaxWidth(),verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f)) { MeterUnits(compatible,unit) { set("unit",it) } }
        for (direction in listOf(-1,1)) {
            IconButton(onClick = { changeValue(adjustReading(field("reading"),direction)) },enabled = number != null,
                modifier = Modifier.semantics { contentDescription = if (direction < 0) "Decrease reading" else "Increase reading" }) {
                Copy(if (direction < 0) "−" else "+",if (number != null) Blue else Muted,22,true)
            }
        }
        IconButton({ help = true }) { Icon(Icons.Default.Info,"Step help",tint = Blue) }
        IconButton({ changeValue(field("reading").dropLast(1)) },enabled = raw.isNotEmpty()) {
            Icon(Icons.Default.Clear,"Delete last digit",tint = if (raw.isEmpty()) Muted else Blue)
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(if (short) 2.dp else 5.dp)) {
        for (keys in listOf("123","456","789","±0.")) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                keys.forEach { digit ->
                    Box(Modifier.weight(1f).clip(rounded).background(Mist).semantics {
                        if (digit == '±') contentDescription = "Change sign"
                        if (digit == '.') contentDescription = "Decimal point"
                    }.clickable(role = Role.Button) {
                        changeValue(pressMeterKey(field("reading"),digit))
                    }.heightIn(min = 64.dp),contentAlignment = Alignment.Center) { Copy("$digit",Ink,23,true) }
                }
            }
        }
    }
    when {
        unusual -> Alert("Outside the usual range. Check the meter and unit.")
        raw.count(Char::isDigit) > 15 -> Alert("Use at most 15 digits. Delete the extra digit before saving.",true)
        raw.isNotEmpty() && raw != "-" && number == null -> Alert("Check the value and unit.",true)
    }
    val saveReading = {
        if (raw == field("reading") && unit == field("unit").ifBlank { preferred } && number != null) {
            submit(event(route.id,"reading",obj("for_card_seq" to route.version,"quantity" to obj("unit" to unit,"value" to number),
                "confirmed_out_of_range" to unusual)),Route(Page.VISIT,route.id,route.context))
        }
    }
    if (unusual) key(raw,unit) { Confirm("Confirm unusual reading","Record $raw " + spec.label + " outside the usual range?",confirm=saveReading) }
    else Action("Save reading", enabled = number != null, onClick = saveReading)
}
