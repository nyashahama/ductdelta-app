package com.ductdelta.mobile

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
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
import androidx.compose.ui.unit.dp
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
            val base = if (dial) center else point(position,size.height-2.dp.toPx())
            drawLine(color,base,point(position,2.dp.toPx()),3.dp.toPx(),StrokeCap.Round)
            drawCircle(color,4.dp.toPx(),base)
        }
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
    val compact = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.height.toDp() < 725.dp || fontScale > 1.2f }
    val unusual = number != null && number !in spec.normal
    val scale = meterScale(expected,unit,number)
    var help by remember(route) { mutableStateOf(false) }
    val haptic = LocalHapticFeedback.current
    fun changeValue(text:String) { set("reading",text); haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove) }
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
    Column(Modifier.fillMaxWidth().background(Navy,rounded).padding(horizontal = 13.dp,vertical = if (compact) 6.dp else 12.dp),
        verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) {
                Heading(raw.ifEmpty { "—" },when { raw.length > 12 -> 17; raw.length > 8 -> 24; else -> 34 }, White)
            }
            Copy(spec.label,Mint,17,true)
            IconButton({ changeValue(field("reading").dropLast(1)) }) { Icon(Icons.Default.Clear,"Delete last digit",tint=White) }
        }
        if (scale != null) {
            ScaleMarks(scale,!compact)
            val comparison = scale.comparison(spec.label)
            val range = "Expected " + scale.expected(spec.label)
            if (compact) Copy(joined(range,comparison),White,13,true)
            else {
                Copy(range,Sky,15)
                Copy(comparison.ifEmpty { "Enter the meter value" }, if (scale.outside) Color(0xFFFFCE88) else Mint,16,true)
            }
        }
    }
    Row(Modifier.fillMaxWidth(),verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f)) {
            if (compatible.size > 1) Options(compatible.map { it.key to it.value.label },unit) { set("unit",it) }
            else Copy(spec.label,Blue,16,true)
        }
        for (direction in listOf(-1,1)) {
            IconButton(onClick = { changeValue(adjustReading(field("reading"),direction)) },enabled = number != null,
                modifier = Modifier.semantics { contentDescription = if (direction < 0) "Decrease reading" else "Increase reading" }) {
                Copy(if (direction < 0) "−" else "+",if (number != null) Blue else Muted,22,true)
            }
        }
        IconButton({ help = true }) { Icon(Icons.Default.Info,"Step help",tint = Blue) }
    }
    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        for (keys in listOf("123","456","789","±0.")) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                keys.forEach { digit ->
                    Box(Modifier.weight(1f).clip(rounded).background(Mist).semantics {
                        if (digit == '±') contentDescription = "Change sign"
                        if (digit == '.') contentDescription = "Decimal point"
                    }.clickable(role = Role.Button) {
                        changeValue(pressMeterKey(field("reading"),digit))
                    }.heightIn(min = if (compact) 48.dp else 60.dp),contentAlignment = Alignment.Center) { Copy("$digit",Ink,23,true) }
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
    Copy(card.str("title"),size = 15)
}
