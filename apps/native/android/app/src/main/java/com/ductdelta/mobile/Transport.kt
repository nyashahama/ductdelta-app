package com.ductdelta.mobile

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class ServiceError(
    val status: Int,
    message: String,
    val retryAfter: Int = 0,
    val code: String = "",
    val current: Record = obj(),
) :
    IOException(
        when {
            retryAfter == 1 -> CommonStrings.retrySecond
            retryAfter > 1 -> CommonStrings.retrySeconds(retryAfter)
            else -> message
        }
    )

private fun serverDelay(raw: String?): Int {
    val header = raw?.trim() ?: return 0
    header.toIntOrNull()?.let {
        return it.coerceAtLeast(0)
    }
    return runCatching {
            val date =
                java.time.ZonedDateTime.parse(
                    header,
                    java.time.format.DateTimeFormatter.RFC_1123_DATE_TIME,
                )
            (date.toEpochSecond() - java.time.Instant.now().epochSecond)
                .coerceIn(0L, Int.MAX_VALUE.toLong())
                .toInt()
        }
        .getOrDefault(0)
}

interface Transport {
    suspend fun follow(id: String, after: Int, token: String, progress: suspend (String) -> Unit)

    suspend fun send(
        path: String,
        method: String,
        token: String,
        body: Record?,
        key: String,
        version: Int,
    ): Record

    suspend fun download(address: String, token: String): ByteArray

    suspend fun upload(bytes: ByteArray, slot: Record)
}

class API(private val origin: String, private val debug: Boolean) : Transport {
    private suspend fun <T> HttpURLConnection.exchange(
        block: suspend HttpURLConnection.() -> T
    ): T =
        withContext(Dispatchers.IO) {
            // A blocked read or write cannot observe cancellation. Close the socket from a
            // sibling on IO, including when the caller cancels from the main thread.
            val closer =
                launch(start = CoroutineStart.UNDISPATCHED) {
                    try {
                        awaitCancellation()
                    } finally {
                        disconnect()
                    }
                }
            try {
                ensureActive()
                block()
            } catch (error: Exception) {
                // Disconnect can surface as an IOException. A cancelled call must not trigger
                // retries.
                ensureActive()
                throw error
            } finally {
                closer.cancel()
            }
        }

    override suspend fun follow(
        id: String,
        after: Int,
        token: String,
        progress: suspend (String) -> Unit,
    ) {
        val req =
            request("/sessions/$id/stream", token).apply {
                setRequestProperty("Accept", "text/event-stream")
                setRequestProperty("Last-Event-ID", after.toString())
                readTimeout = 45000
            }
        req.exchange {
            if (responseCode != 200) throw ServiceError(responseCode, refusal(responseCode, obj()))
            inputStream.bufferedReader().use { input ->
                var kind = ""
                while (true) {
                    val line = input.readLine() ?: break
                    if (line.startsWith("event:")) kind = line.substringAfter(':').trim()
                    if (line.isEmpty()) kind = ""
                    if (!line.startsWith("data:")) continue
                    // A frame is only an invalidation. Always reload and validate the durable log.
                    if (kind in listOf("card", "error", "superseded")) break
                    if (kind == "progress") {
                        val stage = json(line.substringAfter(':')).str("stage")
                        withContext(Dispatchers.Main) { progress(stage) }
                    }
                }
            }
        }
    }

    private fun connect(url: URL): HttpURLConnection {
        require(
            url.userInfo == null &&
                (url.protocol == "https" ||
                    debug && url.protocol == "http" && url.host == "127.0.0.1")
        )
        return (url.openConnection() as HttpURLConnection).apply {
            connectTimeout = 12000
            readTimeout = 35000
            instanceFollowRedirects = false
            useCaches = false
        }
    }

    private fun request(path: String, token: String): HttpURLConnection {
        require(allowedOrigin(origin, debug) && path.startsWith("/") && !path.contains(".."))
        return connect(URL("$origin/v1$path")).apply {
            setRequestProperty("X-App-Version", BuildConfig.VERSION_NAME)
            setRequestProperty("User-Agent", "DuctDelta/" + BuildConfig.VERSION_NAME + " (Android)")
            setRequestProperty("X-Request-ID", uuid7())
            if (token.isNotEmpty()) setRequestProperty("Authorization", "Bearer $token")
        }
    }

    private suspend fun execute(
        connection: HttpURLConnection,
        bytes: ByteArray? = null,
        limit: Int = 24 * 1024 * 1024,
    ): ByteArray =
        connection.exchange {
            if (bytes != null) {
                doOutput = true
                setFixedLengthStreamingMode(bytes.size)
                outputStream.use { it.write(bytes) }
                currentCoroutineContext().ensureActive()
            }
            val status = responseCode
            if (status !in 200..299) {
                val problem =
                    runCatching {
                            json(
                                errorStream.use {
                                    it.readBounded(128 * 1024, contentLengthLong).decodeToString()
                                }
                            )
                        }
                        .getOrDefault(obj())
                throw ServiceError(
                    status,
                    refusal(status, problem),
                    serverDelay(getHeaderField("Retry-After")),
                    problem.str("code"),
                    if (status == 412) problem.obj("current") else obj(),
                )
            }
            inputStream.use { it.readBounded(limit, contentLengthLong) }
        }

    override suspend fun send(
        path: String,
        method: String,
        token: String,
        body: Record?,
        key: String,
        version: Int,
    ) =
        withContext(Dispatchers.IO) {
            val req =
                request(path, token).apply {
                    requestMethod = method
                    setRequestProperty("Accept", "application/json")
                    if (key.isNotEmpty()) setRequestProperty("Idempotency-Key", key)
                    if (version > 0) setRequestProperty("If-Match", "\"$version\"")
                    if (body != null) setRequestProperty("Content-Type", "application/json")
                }
            val response = execute(req, body?.toString()?.toByteArray())
            if (response.isEmpty()) obj() else json(response.decodeToString())
        }

    override suspend fun download(address: String, token: String) =
        withContext(Dispatchers.IO) {
            // Object storage uses a signed URL. Never forward a DuctDelta bearer.
            execute(
                if (address.startsWith("/v1/")) request(address.drop(3), token)
                else connect(URL(address))
            )
        }

    override suspend fun upload(bytes: ByteArray, slot: Record) =
        withContext(Dispatchers.IO) {
            val req =
                connect(URL(slot.str("put_url"))).apply {
                    requestMethod = "PUT"
                    uploadHeaders(slot.obj("required_headers")).forEach { (name, value) ->
                        setRequestProperty(name, value)
                    }
                }
            execute(req, bytes, 128 * 1024)
            Unit
        }
}

interface Storage {
    fun read(key: String): ByteArray?

    fun write(key: String, bytes: ByteArray?)

    fun clear(scope: String)

    fun reconcileFiles(folder: String, expected: Map<String, Int>) =
        expected.filter { (id, bytes) -> read(folder + "\n" + id)?.size == bytes }.keys.toSet()

    fun record(key: String) = read(key)?.let { json(it.decodeToString()) } ?: obj()

    fun save(key: String, data: Record) = write(key, data.toString().toByteArray())
}

// Existing private files use lowercase hex with two characters per byte.
internal fun storageFileName(name: String): String =
    MessageDigest.getInstance("SHA-256").digest(name.toByteArray()).toHexString()

class PrivateStorage(context: Context) : Storage {
    private val root = context.noBackupFilesDir
    private val secret by lazy {
        val alias = "field.credentials.v2"
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        store.getKey(alias, null) as? SecretKey
            ?: KeyGenerator.getInstance("AES", "AndroidKeyStore").run {
                init(
                    KeyGenParameterSpec.Builder(
                            alias,
                            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                        )
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256)
                        .build()
                )
                generateKey()
            }
    }

    @Synchronized
    override fun reconcileFiles(folder: String, expected: Map<String, Int>): Set<String> {
        val dir = file(folder)
        if (!dir.exists()) return emptySet()
        val entries = dir.listFiles() ?: throw IOException(ManualStrings.unreadable)
        val names = expected.keys.associateBy(::storageFileName)
        val available = mutableSetOf<String>()
        for (entry in entries) {
            val id = names[entry.name]
            // PrivateStorage prepends a 12-byte IV and includes the 16-byte GCM tag.
            if (id != null && entry.length() == expected.getValue(id).toLong() + 28)
                available.add(id)
            else if (!entry.delete()) throw IOException(ManualStrings.cleanupFailed)
        }
        return available
    }

    private fun file(key: String) =
        key.split('\n').fold(root) { dir, name -> File(dir, storageFileName(name)) }

    @Synchronized
    override fun read(key: String): ByteArray? {
        val source = AtomicFile(file(key))
        if (!source.baseFile.exists() && !File(source.baseFile.path + ".bak").exists()) return null
        val data = source.readFully()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, secret, GCMParameterSpec(128, data, 0, 12))
        cipher.updateAAD(key.toByteArray())
        return cipher.doFinal(data, 12, data.size - 12)
    }

    @Synchronized
    override fun write(key: String, bytes: ByteArray?) {
        val start = System.nanoTime()
        val target = AtomicFile(file(key))
        val located = System.nanoTime()
        if (bytes == null) return target.delete()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secret)
        cipher.updateAAD(key.toByteArray())
        val encrypted = cipher.iv + cipher.doFinal(bytes)
        val prepared = System.nanoTime()
        val stream = target.startWrite()
        try {
            stream.write(encrypted)
            target.finishWrite(stream)
        } catch (error: Exception) {
            target.failWrite(stream)
            throw error
        }
        if (BuildConfig.DEBUG && key.endsWith("\nwork")) {
            val elapsed = listOf(start, located, prepared, System.nanoTime()).zipWithNext { a,b -> (b-a)/1000 }
            android.util.Log.i("DraftTiming", "persist stages $elapsed")
        }
    }

    @Synchronized
    override fun clear(scope: String) {
        check(file(scope).deleteRecursively())
    }
}
