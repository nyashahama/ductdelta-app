package com.ductdelta.mobile

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.IOException

class DevicePrompt {
    var review by mutableStateOf<DeviceReview?>(null)
    private var until = 0L
    var wait by mutableIntStateOf(0)
        private set

    fun pause(seconds: Int, now: Long = System.currentTimeMillis()) {
        until = maxOf(until, now + maxOf(1, seconds) * 1000L)
        tick(now)
    }

    fun tick(now: Long = System.currentTimeMillis()) {
        wait = ((until - now + 999) / 1000).coerceIn(0L, Int.MAX_VALUE.toLong()).toInt()
    }

    fun canConfirm(device: DeviceReview, offline: Boolean) =
        review == device && !offline && wait == 0
}

fun FieldModel.deviceDetail(device: SignedDevice): String {
    val precise = "d MMM yyyy · HH:mm:ss z"
    return joined("Signed in " + format(device.signedIn, precise), device.distinction) +
        "\nLast active " +
        format(device.active, precise)
}

fun FieldModel.selectDevice(id: String) {
    if (route.page != Page.DEVICES || busy) return
    devices.review = workspace.deviceReview(record, id)
    error = if (devices.review == null) "Refresh signed-in devices to continue." else ""
    notice = ""
}

fun FieldModel.signOutDevice(selection: DeviceReview) {
    if (route.page != Page.DEVICES || !devices.canConfirm(selection, workspace.offline)) return
    perform {
        try {
            val updated = workspace.revokeDevice(selection, record)
            if (route.page != Page.DEVICES || devices.review != selection) return@perform
            record = updated
            devices.review = null
            notice = selection.target.name + " signed out."
        } catch (issue: IOException) {
            if (issue is ServiceError && issue.status == 429) {
                devices.pause(issue.retryAfter)
                error = "Too many requests. Review this device before trying again."
            } else {
                // Require a live read before offering another removal.
                devices.review = null
                record = obj()
                throw issue
            }
        }
    }
}
