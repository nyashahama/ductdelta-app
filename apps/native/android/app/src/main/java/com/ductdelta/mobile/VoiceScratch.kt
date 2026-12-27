package com.ductdelta.mobile

import java.io.File
import java.nio.file.Files
import java.nio.file.LinkOption
import java.util.UUID

/** A process can share a cache across activity recreation and new recording attempts. */
internal class VoiceScratch {
    companion object {
        val current = VoiceScratch()
    }

    private val launch = UUID.randomUUID()

    fun next(directory: File): File =
        File(directory, "dd-voice.$launch." + UUID.randomUUID() + ".m4a")

    // Match only our complete names. Android's UUID parser can accept short components.
    private fun token(name: String): UUID? =
        runCatching { UUID.fromString(name) }.getOrNull()?.takeIf { it.toString() == name }

    fun clean(directory: File) {
        for (file in directory.listFiles().orEmpty()) {
            val parts = file.name.split('.')
            if (parts.size != 4 || parts[0] != "dd-voice" || parts[3] != "m4a") continue
            val process = token(parts[1]) ?: continue
            if (process == launch || token(parts[2]) == null) continue
            if (Files.isRegularFile(file.toPath(), LinkOption.NOFOLLOW_LINKS)) file.delete()
        }
    }
}
