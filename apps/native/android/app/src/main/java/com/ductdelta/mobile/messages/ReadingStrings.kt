package com.ductdelta.mobile

object ReadingStrings {
    const val keypad = "Return to keypad"
    const val unusual = "Outside the usual range. Check the meter and unit."
    const val unavailable =
        "The expected unit is unavailable. Return to the visit and check the step."
    const val empty = "No reading"
    const val enter = "Enter the meter value"
    const val above = "Above range"
    const val below = "Below range"
    const val high = "High"
    const val low = "Low"
    const val reference = "No tolerance given"
    const val within = "Within range"
    const val changeUnit = "Change unit"
    const val decrease = "Decrease reading"
    const val increase = "Increase reading"
    const val help = "Step help"
    const val delete = "Delete last digit"
    const val sign = "Change sign"
    const val decimal = "Decimal point"
    const val unusualTitle = "Confirm unusual reading"
    const val save = "Save reading"
    const val deleteExtra = "Delete extra digit"
    const val digitLimit = "Use at most 15 digits. Delete the extra digit before saving."
    const val checkValue = "Check value and unit"
    const val tiny = "Less than 0.001"
    const val before = "Before"
    const val after = "After"
    const val optional = "Optional follow-up reading"
    const val unusualFollowUp = "This reading is unusual. Check the value and unit."
    const val decimalFormat = "Use digits and at most one decimal point or comma."
    const val remove = "Remove reading"
    const val restore = "Restore reading"

    fun entryLimits(low: String, high: String, unit: String) = "Entry limits are $low to $high $unit."

    fun unusualQuestion(value: String, unit: String) =
        "Record $value $unit outside the usual range?"

    fun repairCheck(step: Int) = "Step $step · Repair check"

    fun afterRepair(unit: String) = "After repair ($unit)"

    fun expected(range: String) = "Expected $range"

    fun aboveRange(amount: String, unit: String) = "$amount $unit above range"

    fun belowRange(amount: String, unit: String) = "$amount $unit below range"
}
