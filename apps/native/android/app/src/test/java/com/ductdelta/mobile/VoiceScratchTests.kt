package com.ductdelta.mobile

import java.io.File
import java.nio.file.Files
import org.junit.Assert.*
import org.junit.Test

class VoiceScratchTests {
    @Test
    fun restartOnlyRemovesAbandonedNativeTakes() {
        val root = Files.createTempDirectory("native-takes").toFile()
        try {
            val old = VoiceScratch()
            val active = VoiceScratch.current
            val abandoned = old.next(root)
            val now = active.next(root)
            val changed = File(root, abandoned.name + ".saved")
            val unrelated = File(root, uuid7() + ".m4a")
            val folder = old.next(root)
            assertTrue(folder.mkdir())
            val invalid = File(root, "dd-voice.1-1-1-1-1." + uuid7() + ".m4a")
            val kept = listOf(now, changed, unrelated, invalid, File(folder, "evidence"))
            val bytes = byteArrayOf(5, 0, 9)
            for (file in kept + abandoned) file.writeBytes(bytes)
            // A Windows host may require extra privileges to create symbolic links.
            val link =
                if (File.separatorChar == '/')
                    Files.createSymbolicLink(old.next(root).toPath(), now.toPath())
                else null
            assertNotEquals(now, active.next(root))
            VoiceScratch.current.clean(root)
            assertFalse(abandoned.exists())
            active.clean(root)
            if (link != null) assertEquals(now.toPath(), Files.readSymbolicLink(link))
            for (file in kept) assertArrayEquals(bytes, file.readBytes())
        } finally {
            root.deleteRecursively()
        }
    }
}
