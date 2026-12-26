package com.ductdelta.mobile

import java.io.IOException
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

data class SignedDevice(
    val id: String,
    val name: String,
    val current: Boolean,
    val signedIn: String,
    val active: String,
    val distinction: String = "",
)

// Match compatibility tokens last. Never display untrusted client strings.
private fun deviceName(kind: String, agent: String): String {
    val ua = agent.lowercase()
    fun has(vararg words: String) = words.any { ua.contains(it) }
    if (kind == "bearer")
        return when {
            has("android", "okhttp") -> "Android phone"
            has("ipad") -> "iPad"
            has("iphone", "cfnetwork", "darwin") -> "iPhone"
            else -> "Phone"
        }
    val browser =
        when {
            has("edg/", "edga/", "edgios/") -> "Edge"
            has("firefox/", "fxios/") -> "Firefox"
            has("chrome/", "crios/") -> "Chrome"
            has("safari/") -> "Safari"
            else -> return "Web browser"
        }
    val system =
        when {
            has("android") -> "Android"
            has("iphone") -> "iPhone"
            has("ipad") -> "iPad"
            has("windows") -> "Windows"
            has("macintosh", "mac os x") -> "Mac"
            has("linux", "x11") -> "Linux"
            else -> return browser
        }
    return "$browser on $system"
}

fun deviceRows(response: Record): List<SignedDevice>? {
    data class Row(val device: SignedDevice, val start: Instant, val seen: Instant)
    val items = response.optJSONArray("items") ?: return null
    val ids = mutableSetOf<String>()
    val rows =
        (0 until items.length()).map { index ->
            val item = items.optJSONObject(index) ?: return null
            val id = item.id
            val current = item.opt("current") as? Boolean ?: return null
            val kind = item.str("kind")
            val start = item.str("created_at")
            val seen = item.str("last_seen_at")
            if (
                !validEditID(id) ||
                    runCatching { UUID.fromString(id).toString() }.getOrNull() != id ||
                    !ids.add(id) ||
                    kind != "bearer" && (current || kind != "cookie")
            )
                return null
            Row(
                SignedDevice(id, deviceName(kind, item.str("user_agent")), current, start, seen),
                reportTime(start) ?: return null,
                reportTime(seen) ?: return null,
            )
        }
    if (rows.count { it.device.current } != 1) return null
    // Stable numbering, even when a different device becomes the most recently used.
    val labels = mutableMapOf<String, String>()
    for (group in rows.groupBy { it.device.name to it.start.epochSecond }.values) {
        if (group.size < 2) continue
        group.sortedWith(compareBy<Row> { it.start }.thenBy { it.device.id }).forEachIndexed {
            i,
            row ->
            labels[row.device.id] = (i + 1).toString() + " of " + group.size
        }
    }
    return rows
        .sortedWith(
            compareByDescending<Row> { it.device.current }
                .thenByDescending { it.seen }
                .thenByDescending { it.start }
                .thenBy { it.device.id }
        )
        .map { it.device.copy(distinction = labels[it.device.id].orEmpty()) }
}

data class DeviceReview(
    val target: SignedDevice,
    val current: String,
    val scope: String,
    val epoch: Long,
)

fun Workspace.deviceReview(response: Record, id: String): DeviceReview? {
    if (!signedIn || updateRequired || !validSession(origin, profile)) return null
    val devices = deviceRows(response) ?: return null
    val target = devices.firstOrNull { !it.current && it.id == id } ?: return null
    return DeviceReview(target, devices.first().id, profileScope(origin, profile), epoch)
}

suspend fun Workspace.revokeDevice(review: DeviceReview, response: Record): Record {
    if (offline || deviceReview(response, review.target.id) != review)
        throw ServiceError(0, "Refresh signed-in devices before trying again.")
    // On a dropped response or a session that has already expired, verify
    // with a live list instead of automatically issuing a second DELETE.
    try {
        request("/auth/sessions/" + review.target.id, "DELETE")
    } catch (issue: IOException) {
        if (issue is ServiceError && issue.status != 404) throw issue
    }
    currentCoroutineContext().ensureActive()
    if (epoch != review.epoch) throw CancellationException()
    val fresh = get("/auth/sessions", save = false)
    val rows = deviceRows(fresh)
    if (rows == null || rows.first().id != review.current || rows.any { it.id == review.target.id })
        throw ServiceError(0, "Couldn’t confirm sign-out. Refresh signed-in devices.")
    return fresh
}
