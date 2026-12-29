package com.ductdelta.mobile

import kotlin.math.abs

// A common zero and extent make the bars comparable. A range crossing
// zero needs a signed scale even if both observations are positive.
internal class RepairAxis(before: Double, after: Double?, range: MeterScale?) {
    private val limits =
        range?.let {
            val delta = it.tolerance ?: 0.0
            if (delta < 0.0 || !(abs(it.target) + delta).isFinite()) null
            else (it.target - delta)..(it.target + delta)
        }
    private val maximum =
        maxOf(
            abs(before),
            abs(after ?: 0.0),
            abs(limits?.start ?: 0.0),
            abs(limits?.endInclusive ?: 0.0),
            0.001,
        )
    val origin = if (minOf(before, after ?: 0.0, limits?.start ?: 0.0) < 0) 0.5f else 0f

    fun position(value: Double) = origin + (value / maximum).toFloat() * (1 - origin)

    val reference = limits?.let { position(it.start)..position(it.endInclusive) }
}
