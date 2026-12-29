package com.ductdelta.mobile

fun photoCount(event: Record): Int {
    if (event.str("kind") == "photo") return 1
    if (event.str("kind") != "symptom") return 0
    val list = event.obj("payload").optJSONArray("photo_keys") ?: return 0
    if (
        list.length() > 10 ||
            (0 until list.length()).any { list.opt(it) !is String || list.getString(it).isEmpty() }
    )
        return 0
    return list.length()
}

// Bind each in-flight preview to the record that controls access to it.
data class EvidenceImage(val parent: String) {
    companion object {
        private val name = Regex("[A-Za-z0-9_-]{1,100}")

        fun parse(address: String): EvidenceImage? {
            val p = address.split('/')
            if (
                p.first().isNotEmpty() ||
                    p.size < 3 ||
                    p[1] != "v1" ||
                    p.drop(1).any { !name.matches(it) }
            )
                return null
            if (p.size == 5 && p[2] == "assets" && p[4] == "nameplate")
                return EvidenceImage("/assets/" + p[3])
            if (
                p.size == 8 &&
                    p[2] == "sessions" &&
                    p[4] == "events" &&
                    p[6] == "photos" &&
                    p[7].toIntOrNull() in 1..10 &&
                    p[7].toInt().toString() == p[7]
            )
                return EvidenceImage("/sessions/" + p[3])
            return null
        }
    }
}
