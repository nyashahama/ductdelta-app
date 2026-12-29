package com.ductdelta.mobile

import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration

// Android HttpURLConnection supports PATCH. OpenJDK's JVM test implementation
// doesn't. Keep the substitute scoped to this method and the local test API.
internal fun liveTransport(origin: String): Transport {
    require(allowedOrigin(origin, true) && origin.startsWith("http://127.0.0.1:"))
    val mobile = API(origin, true)
    return object : Transport by mobile {
        private val http by lazy {
            HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build()
        }

        override suspend fun send(
            path: String,
            method: String,
            token: String,
            body: Record?,
            key: String,
            version: Int,
        ): Record {
            if (method != "PATCH") return mobile.send(path, method, token, body, key, version)
            require(
                path.startsWith("/fix-records/") &&
                    !path.contains("..") &&
                    key.isNotEmpty() &&
                    version > 0
            )
            val request =
                HttpRequest.newBuilder(URI.create(origin + "/v1" + path))
                    .timeout(Duration.ofSeconds(30))
                    .header("X-App-Version", BuildConfig.VERSION_NAME)
                    .header("X-Request-ID", uuid7())
                    .header("Accept", "application/json")
                    .header("Authorization", "Bearer " + token)
                    .header("Idempotency-Key", key)
                    .header("If-Match", "\"$version\"")
                    .header("Content-Type", "application/json")
                    .method(
                        method,
                        HttpRequest.BodyPublishers.ofString(requireNotNull(body).toString()),
                    )
                    .build()
            val response = http.send(request, HttpResponse.BodyHandlers.ofString())
            val status = response.statusCode()
            val data = json(response.body())
            if (status !in 200..299)
                throw ServiceError(
                    status,
                    refusal(status, data),
                    code = data.str("code"),
                    current = if (status == 412) data.obj("current") else obj(),
                )
            return data
        }
    }
}
