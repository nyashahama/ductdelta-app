package com.ductdelta.mobile

object OfficeStrings {
    const val notesTitle = "Office notes"
    const val unavailable = "The office summary is unavailable."
    const val earlier = "This report is from an earlier visit."
    const val reconnect = "Reconnect to confirm the customer update."
    const val unverifiedVisit =
        "Couldn’t confirm the current visit. Refresh the report before sharing."
    const val verifyFailed = "Couldn’t verify this report."
    const val savedChanged = "The saved report changed. Review it before copying."
    const val copiedEarlier = "Nothing copied. This is an earlier visit."
    const val copiedUnconfirmed = "Nothing copied. Couldn’t confirm this visit."
    const val changed = "The report changed. Review the update before copying."
    const val customerCopied = "Customer update copied"
    const val selectCustomer = "Select the update above to copy it."
    const val working = "Service was working when we checked it during this visit."
    const val unverified = "We were unable to verify service during this visit."

    fun unit(name: String, serial: String) = "Unit: $name (S/N $serial)"

    fun notes(notes: String) = "Notes: $notes"

    fun symptom(value: String) = "Symptom: $value"

    fun codes(value: String) = "Fault codes: $value"

    fun cause(value: String) = "Root cause: $value"

    fun action(value: String) = "Action taken: $value"

    fun service(value: String) = "Service at visit: $value"

    fun parts(value: String) = "Parts used: $value"

    fun refrigerant(value: String) = "Refrigerant: $value"

    fun part(name: String, quantity: String) = "$name x$quantity"

    fun gas(name: String, recovered: String, charged: String) =
        "$name recovered $recovered lb / charged $charged lb"

    fun work(action: String) = "Work performed: $action"
}
