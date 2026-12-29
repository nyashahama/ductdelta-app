package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class UpdateLinkTests {
    private val release = "com.ductdelta.mobile"
    private val preview = "com.ductdelta.mobile.nativepreview"
    private val listing = "https://play.google.com/store/apps/details?id=com.ductdelta.mobile"

    @Test
    fun onlyAnOptedInReleaseOffersTheDuctDeltaListing() {
        assertEquals(listing, playStoreURL(true, release))
        assertNull(playStoreURL(false, release))
        assertNull(playStoreURL(true, preview))
        assertNull(playStoreURL(true, ""))
        assertNull(playStoreURL(true, "com.ductdelta.mobile&src=test"))
    }

    @Test
    fun updateActionFollowsTheRequestedDistributionChannel() {
        val requested = System.getProperty("ductDeltaPlayStore")?.toBooleanStrict() ?: false
        val expected = requested && !BuildConfig.DEBUG
        assertEquals(if (BuildConfig.DEBUG) preview else release, BuildConfig.APPLICATION_ID)
        assertEquals(expected, BuildConfig.PLAY_STORE)
        assertEquals(
            if (expected) listing else null,
            playStoreURL(BuildConfig.PLAY_STORE, BuildConfig.APPLICATION_ID),
        )
    }
}
