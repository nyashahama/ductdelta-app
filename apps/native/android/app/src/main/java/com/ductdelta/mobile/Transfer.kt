package com.ductdelta.mobile

import java.io.ByteArrayOutputStream
import java.io.InputStream

/** Count decompressed bytes even for chunked responses without Content-Length. */
fun InputStream.readBounded(limit: Int, length: Long): ByteArray {
    fun excessive(): Nothing =
        throw ServiceError(0, "This response is too large to open on the phone.")
    if (length > limit) excessive()
    val output = ByteArrayOutputStream()
    val chunk = ByteArray(8192)
    while (true) {
        val read = read(chunk)
        if (read < 0) return output.toByteArray()
        if (read > limit - output.size()) excessive()
        output.write(chunk, 0, read)
    }
}

fun uploadHeaders(headers: Record): Map<String, String> {
    val names = mutableSetOf<String>()
    return headers.keys().asSequence().associateWith { key ->
        val name = key.lowercase()
        val text = headers.opt(key) as? String
        if (
            !names.add(name) ||
                (name !in listOf("content-type", "if-none-match", "content-md5") &&
                    !name.matches(Regex("x-amz-[a-z0-9-]*"))) ||
                text == null ||
                text.any { it.code !in 32..126 }
        )
            throw ServiceError(0, "Invalid upload details.")
        text
    }
}
