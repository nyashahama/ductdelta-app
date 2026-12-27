package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class UpdateLinkTests {
    @Test
    fun onlyAnOptedInReleaseOffersTheDuctDeltaListing() {
        val release = "com.ductdelta.mobile"
        assertEquals(
            "https://play.google.com/store/apps/details?id=com.ductdelta.mobile",
            playStoreURL(true, release),
        )
        assertNull(playStoreURL(false, release))
        assertNull(playStoreURL(true, BuildConfig.APPLICATION_ID))
        assertNull(playStoreURL(true, ""))
        assertNull(playStoreURL(true, "com.ductdelta.mobile&src=test"))
        assertFalse(BuildConfig.PLAY_STORE)
    }
}
