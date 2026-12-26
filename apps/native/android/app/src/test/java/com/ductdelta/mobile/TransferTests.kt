package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class TransferTests {
    @Test
    fun countAllChunksEvenWithoutLengthOrWhenLengthIsWrong() {
        val data = ByteArray(12001) { it.toByte() }
        for (length in listOf(-1L, 2L, 12001L)) {
            assertArrayEquals(data, data.inputStream().readBounded(data.size, length))
            assertThrows(ServiceError::class.java) { data.inputStream().readBounded(12000, length) }
        }
        assertThrows(ServiceError::class.java) { ByteArray(0).inputStream().readBounded(4, 5) }
    }

    @Test
    fun signedObjectPutOnlyForwardsStorageHeaders() {
        val headers =
            uploadHeaders(
                obj(
                    "Content-Type" to "image/jpeg",
                    "If-None-Match" to "*",
                    "X-Amz-Meta-Sha256" to "ok",
                )
            )
        assertEquals(3, headers.size)
        for (name in
            listOf(
                "Authorization",
                "proxy-authorization",
                "Host",
                "Cookie",
                "Content-Length",
                "X-Amz-A\r\nOther",
            )) {
            assertThrows(ServiceError::class.java) { uploadHeaders(obj(name to "x")) }
        }
        assertThrows(ServiceError::class.java) {
            uploadHeaders(obj("Content-Type" to "image/jpeg\r\nX: y"))
        }
        assertThrows(ServiceError::class.java) {
            uploadHeaders(obj("Content-Type" to "image/jpeg", "content-type" to "audio/mp4"))
        }
        assertThrows(ServiceError::class.java) { uploadHeaders(obj("If-None-Match" to 42)) }
    }
}
