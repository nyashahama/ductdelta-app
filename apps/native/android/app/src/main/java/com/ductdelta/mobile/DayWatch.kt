package com.ductdelta.mobile

import kotlinx.coroutines.CancellationException

val FieldModel.dayAction
    get() = workspace.dayResume(dayOrder, dayVisit, dayStage)

fun FieldModel.selectDay(list: Record) {
    val next = chooseDayJob(list.rows("items"), user.id, workspace.queue, preferredDayJob) ?: obj()
    val summary = next.obj("session")
    val old = dayOrder.obj("session")
    if (
        dayOrder.id != next.id ||
            old.id != summary.id ||
            next.str("asset_id") != dayOrder.str("asset_id") ||
            next.int("version") != dayOrder.int("version") ||
            old.str("status") != summary.str("status")
    ) {
        dayGeneration++
        dayVisit = obj()
        dayStage = ""
        dayFailed = false
    } else if (summary.int("step_count") > old.int("step_count")) dayGeneration++
    dayOrder = next
    dayReceipt = if (next.length() == 0) workspace.dayReport(list) else null
    if (next.id.isNotEmpty()) preferredDayJob = next.id
}

suspend fun FieldModel.watchDay() {
    val key = dayGeneration
    val account = workspace.epoch
    val id = dayOrder.obj("session").id
    val job = dayOrder.id
    if (!validReportSession(id) || !validReportSession(job)) return
    dayFailed = false
    dayStage = ""
    try {
        workspace.observeVisit(
            id,
            job,
            null,
            { stage -> if (key == dayGeneration && account == workspace.epoch) dayStage = stage },
        ) { visit ->
            if (key == dayGeneration && account == workspace.epoch) dayVisit = visit
        }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (e: Exception) {
        if (key != dayGeneration) return
        dayVisit = obj()
        dayFailed = true
        throw e
    }
}
