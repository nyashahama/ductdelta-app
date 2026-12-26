package com.ductdelta.mobile

import java.net.InetAddress
import java.net.ServerSocket
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CancellationTests {
    private fun stalledRequest(
        method: String,
        stallWrite: Boolean = false,
        request: suspend (API, String) -> Unit,
    ) = runBlocking {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
            server.soTimeout = 5000
            val origin = "http://127.0.0.1:${server.localPort}"
            val call = launch(Dispatchers.IO) { request(API(origin, debug = true), origin) }
            try {
                server.accept().use { peer ->
                    server.close()
                    peer.soTimeout = 2000
                    val input = peer.getInputStream().bufferedReader()
                    assertEquals(method, input.readLine().substringBefore(' '))
                    var length = 0
                    while (true) {
                        val header = input.readLine() ?: error("Incomplete request")
                        if (header.isEmpty()) break
                        if (header.startsWith("Content-Length:", ignoreCase = true))
                            length = header.substringAfter(':').trim().toInt()
                    }
                    // All test bodies are ASCII. Stop reading a large PUT to block the client
                    // write.
                    if (!stallWrite) assertEquals(length.toLong(), input.skip(length.toLong()))
                    assertTrue(call.isActive)
                    withTimeout(2000) { call.cancelAndJoin() }
                    if (stallWrite) assertTrue(input.skip(length.toLong()) < length)
                    assertEquals(-1, input.read())
                }
            } finally {
                call.cancel()
            }
        }
    }

    @Test
    fun cancelDownload() = stalledRequest("GET") { api, origin -> api.download("$origin/page", "") }

    @Test
    fun cancelSessionStream() = stalledRequest("GET") { api, _ -> api.follow(uuid7(), 0, "") {} }

    @Test
    fun cancelMutation() =
        stalledRequest("POST") { api, _ -> api.send("/sync", "POST", "", obj(), uuid7(), 0) }

    @Test
    fun cancelUpload() =
        stalledRequest("PUT") { api, origin ->
            api.upload(
                "photo".toByteArray(),
                obj("put_url" to "$origin/upload", "required_headers" to obj()),
            )
        }

    @Test
    fun cancelBlockedWrite() =
        stalledRequest("PUT", stallWrite = true) { api, origin ->
            api.upload(
                ByteArray(8 * 1024 * 1024),
                obj("put_url" to "$origin/upload", "required_headers" to obj()),
            )
        }
}
