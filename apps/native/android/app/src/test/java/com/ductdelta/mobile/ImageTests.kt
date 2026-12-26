package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class ImageTests {
    @Test
    fun captureSizingAndDecodedImageLimits() {
        assertEquals(2048f / 4032, photoScale(4032, 3024), 0f)
        assertEquals(1f, photoScale(300, 500), 0f)
        assertEquals(0.5f, photoScale(1024, 4096), 0f)
        assertEquals(0f, photoScale(0, 2), 0f)
        assertEquals(2, imageSample(4032, 3024))
        assertEquals(1, imageSample(2700, 1200))
        assertEquals(4, imageSample(8024, 4012))
        assertEquals(8, imageSample(3024, 23000))
    }

    @Test
    fun panningStopsAtEdgesAndRecentersOnZoomOut() {
        assertEquals(180f, photoPanLimit(1200, 800, 360, 640, 2f), 0f)
        assertEquals(0f, photoPanLimit(800, 1200, 640, 360, 2f), 0f)
        assertEquals(160f, photoPanLimit(800, 1200, 640, 360, 4f), 0f)
        assertEquals(0f, photoPanLimit(4096, 2048, 375, 667, 1f), 0f)
        assertEquals(0f, photoPanLimit(0, 100, 375, 667, 2f), 0f)
    }
}
