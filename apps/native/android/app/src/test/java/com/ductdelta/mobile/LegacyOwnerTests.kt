package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LegacyOwnerTests {
    @get:Rule val folder = TemporaryFolder()
    private val user = "018fb267-4489-7026-8890-eda258a507ca"

    @Test
    fun exactBareOwnerAndDraftPrefixKeepTheirCaseAndDelimiter() {
        for (id in listOf(user, user.uppercase())) {
            val prefix = "draft:$id:"
            assertArrayEquals(arrayOf(id, prefix, prefix), unscopedWorkParameters(id))
        }
    }

    @Test
    fun offlineLaunchSkipsOnlyAConfirmedMissingEarlierDatabase() {
        val api = ServiceStub()
        api.restore()
        val source = EarlierDatabase(folder.root)
        val clean = Workspace(api.origin, api, api.storage, source).apply { restore() }
        assertTrue(clean.earlierClear)
        val file = folder.newFolder("SQLite").resolve("ductdelta.db")
        assertFalse(file.exists())
        file.writeText("unreadable")
        val upgrade = Workspace(api.origin, api, api.storage, source).apply { restore() }
        assertFalse(upgrade.earlierClear)
        assertEquals("unreadable", file.readText())
    }

    @Test
    fun missingDatabaseIsNotCreatedAndInvalidOwnersNeverOpenIt() {
        val source: EarlierSource = EarlierDatabase(folder.root)
        val file = folder.newFolder("SQLite").resolve("ductdelta.db")
        assertFalse(source.hasUnscopedWork(user))
        assertFalse(file.exists())
        file.writeText("unreadable database")
        for (invalid in
            listOf(
                "",
                "tech",
                "1-2-3-4-5",
                "00000000-0000-0000-0000-000000000000",
                "$user:new-job",
                "$user\u0000x",
                "*",
                earlierOwner("https://field.example.test", user),
            )) {
            assertNull(unscopedWorkParameters(invalid))
            assertFalse(source.hasUnscopedWork(invalid))
        }
        assertEquals("unreadable database", file.readText())
    }
}
