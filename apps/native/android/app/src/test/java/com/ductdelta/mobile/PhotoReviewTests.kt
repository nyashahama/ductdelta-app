package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class PhotoReviewTests {
    private val visit = Route(Page.VISIT, "session", "job", 3)
    private val photo = byteArrayOf(1, 2, 3)

    private fun source(seq: Int? = null, id: String = "check") =
        VisitCapture(VisitTools(visit.id, visit.context, "unit", 1), seq, if (seq == null) null else id)

    @Test
    fun keepTheReviewedPhotoUntilTheLocalWriteSucceeds() {
        for (scope in
            listOf(
                PhotoScope(1, Route(Page.START, "job", "unit", 2), PhotoPurpose.Issue),
                PhotoScope(1, Route(Page.IDENTIFY, "job", "", 2), PhotoPurpose.Nameplate),
                PhotoScope(1, visit, PhotoPurpose.Visit(source())),
            )) {
            val picking = PhotoReview().begin(scope)
            val token = checkNotNull(picking.token)
            assertTrue(picking.pending)
            assertNull(picking.bytesForUse(token, scope))
            assertEquals(token, picking.begin(scope).token)
            val input = photo.copyOf()
            val review = picking.complete(token, scope, input)
            input.fill(0)
            assertEquals(scope.purpose, review.purpose)
            assertArrayEquals(photo, review.begin(scope).preview)
            assertArrayEquals(photo, review.complete(token, scope, byteArrayOf(4)).preview)
            review.preview?.fill(0)
            val current = if (scope.purpose.isVisitNote) source() else null
            checkNotNull(review.bytesForUse(token, scope, current)).fill(0)
            assertArrayEquals(photo, review.bytesForUse(token, scope, current))
            val saved = review.discard(token, scope)
            assertFalse(saved.pending)
            assertNull(saved.preview)
            assertNull(saved.bytesForUse(token, scope))
        }
    }

    @Test
    fun cancelOrEmptyResultAllowsRetryAndLateCallbacksCannotTouchIt() {
        val scope = PhotoScope(1, visit, PhotoPurpose.Visit(source()))
        val first = PhotoReview().begin(scope)
        val old = checkNotNull(first.token)
        assertFalse(first.complete(old, scope, null).pending)
        assertFalse(first.complete(old, scope, byteArrayOf()).pending)
        val retry = first.discard(old, scope).begin(scope)
        val token = checkNotNull(retry.token)
        assertNotEquals(old, token)
        assertNull(retry.complete(old, scope, photo).preview)
        val review = retry.complete(token, scope, photo)
        assertNull(review.bytesForUse(old, scope))
        assertArrayEquals(photo, review.discard(old, scope).preview)
    }

    @Test
    fun scopeChecksTheAccountFullRouteAndPurposeAtEveryTransition() {
        val scope = PhotoScope(1, visit, PhotoPurpose.Visit(source(8)))
        val picking = PhotoReview().begin(scope)
        val token = checkNotNull(picking.token)
        val review = picking.complete(token, scope, photo)
        val current = source(8)
        for (other in
            listOf(
                scope.copy(epoch = 2),
                scope.copy(route = visit.copy(page = Page.LOG)),
                scope.copy(route = visit.copy(id = "other")),
                scope.copy(route = visit.copy(context = "other")),
                scope.copy(route = visit.copy(version = 4)),
                scope.copy(purpose = PhotoPurpose.Visit(source())),
                scope.copy(purpose = PhotoPurpose.Visit(source(9))),
            )) {
            assertFalse(picking.matches(token, other))
            assertEquals(scope, picking.begin(other).scope)
            assertNull(picking.complete(token, other, photo).preview)
            assertNull(review.bytesForUse(token, other, current))
            assertArrayEquals(photo, review.discard(token, other).preview)
        }
        assertNull(review.bytesForUse(token, scope))
        assertNull(review.bytesForUse(token, scope, source(8, "replacement")))
        assertNull(review.bytesForUse(token, scope, source(9)))
        assertArrayEquals(photo, review.bytesForUse(token, scope, current))
    }

    @Test
    fun cannotStartAnInvalidCapture() {
        for (purpose in
            listOf(PhotoPurpose.Issue, PhotoPurpose.Nameplate, PhotoPurpose.Visit(source(0)))) {
            assertFalse(PhotoReview().begin(PhotoScope(1, visit, purpose)).pending)
        }
    }
}
