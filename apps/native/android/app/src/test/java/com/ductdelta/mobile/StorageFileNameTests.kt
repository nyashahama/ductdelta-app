package com.ductdelta.mobile

import java.security.MessageDigest
import org.junit.Assert.assertEquals
import org.junit.Test

class StorageFileNameTests {
    @Test
    fun existingAccountAndDraftFilesStayAtTheSamePaths() {
        // Compare against the previous formatter, including non-ASCII names.
        for (part in listOf("credentials", "work", "staged", "réparation-東", "account-02", "")) {
            val previous =
                MessageDigest.getInstance("SHA-256").digest(part.toByteArray()).joinToString("") {
                    "%02x".format(it)
                }
            assertEquals(previous, storageFileName(part))
        }
    }
}
