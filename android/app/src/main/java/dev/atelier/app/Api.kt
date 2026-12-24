package dev.atelier.app

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.net.HttpURLConnection
import java.net.URL

open class ApiError(message: String, val status: Int = 0) : Exception(message)

val json = Json { ignoreUnknownKeys = true; coerceInputValues = true; isLenient = true }

/**
 * The daemon's HTTP API. Every call carries `x-atelier-client: app`, which is how the daemon knows
 * to hand back tokens in the body instead of setting a cookie, and `x-atelier-session` once there
 * is a sign-in. They all go through [call], so one place decides what a status means.
 */
class Api(private val base: String, private val store: Store) {

    private fun open(path: String, method: String, token: String = ""): HttpURLConnection {
        val c = URL(base + path).openConnection() as HttpURLConnection
        c.requestMethod = method
        c.connectTimeout = 6000
        c.readTimeout = 20000
        c.setRequestProperty("x-atelier-client", "app")
        if (token.isNotEmpty()) c.setRequestProperty("x-atelier-session", token)
        return c
    }

    private suspend fun token(stale: String = "") = Session.token(store, stale) { refresh -> renew(refresh) }

    private fun renew(refresh: String): JsonElement {
        val c = open("/api/auth.refresh", "POST")
        try {
            c.doOutput = true
            c.setRequestProperty("content-type", "application/json")
            c.outputStream.use { it.write(JsonObject(mapOf("refresh" to JsonPrimitive(refresh))).toString().toByteArray()) }
            val ok = c.responseCode in 200..299
            val text = (if (ok) c.inputStream else c.errorStream)?.bufferedReader()?.readText() ?: ""
            val answer = try { json.parseToJsonElement(text).jsonObject } catch (_: Exception) { JsonObject(emptyMap()) }
            if (ok) answer["result"]?.let { return it }
            // Only the daemon says this. Anything else, a proxy's own 401 included, is no answer.
            if (c.responseCode == 401 && answer["ended"]?.jsonPrimitive?.contentOrNull == "true") throw SignedOut()
            throw ApiError("Atelier did not answer properly. It may be restarting.")
        } finally {
            c.disconnect()
        }
    }

    /**
     * One request: [send] writes it, [read] takes a good answer. A 401 is answered by renewing the
     * access token once and asking again. [open] is for signing in, which needs no sign-in.
     */
    private suspend fun <T> call(path: String, method: String, open: Boolean = false, send: (HttpURLConnection) -> Unit = {}, read: suspend (HttpURLConnection) -> T): T =
        withContext(Dispatchers.IO) {
            try {
                var token = if (open) "" else token()
                var again = token.isNotEmpty()
                while (true) {
                    val c = open(path, method, token)
                    try {
                        send(c)
                        val status = c.responseCode
                        if (status in 200..299) return@withContext read(c)
                        val failed = failure(c)
                        if (status != 401 || open) throw failed
                        if (token.isEmpty()) throw SignedOut()
                        if (!again) throw failed
                    } finally {
                        c.disconnect()
                    }
                    again = false
                    token = token(token)
                }
                @Suppress("UNREACHABLE_CODE") throw ApiError("no answer")
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: ApiError) {
                throw e
            } catch (e: Exception) {
                throw ApiError(reachable(e))
            }
        }

    private fun failure(c: HttpURLConnection): ApiError {
        val text = try { (c.errorStream ?: c.inputStream).bufferedReader().readText() } catch (_: Exception) { "" }
        val msg = try { json.parseToJsonElement(text).jsonObject["error"]?.jsonPrimitive?.contentOrNull } catch (_: Exception) { null }
        return ApiError(msg ?: "the server answered ${c.responseCode}", c.responseCode)
    }

    /** POST /api/<route>; returns the `result` of the daemon's `{ ok, result }` envelope. */
    suspend fun post(route: String, body: JsonObject = JsonObject(emptyMap()), readMs: Int = 20000): JsonElement =
        call("/api/$route", "POST", open = route in SIGN_IN, send = { c ->
            c.readTimeout = readMs
            c.doOutput = true
            c.setRequestProperty("content-type", "application/json")
            c.outputStream.use { it.write(body.toString().toByteArray()) }
        }) { c -> json.parseToJsonElement(c.inputStream.bufferedReader().readText()).jsonObject["result"] ?: JsonPrimitive("") }

    suspend fun bytes(path: String): ByteArray = call(path, "GET") { it.inputStream.readBytes() }

    /** A file too large to hold in memory, written where it is asked for. */
    suspend fun download(path: String, into: java.io.File, progress: (Long) -> Unit = {}) = call(path, "GET") { c ->
        val part = java.io.File(into.path + ".part")
        try {
            var got = 0L
            c.inputStream.use { input ->
                part.outputStream().use { out ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        out.write(buffer, 0, n)
                        got += n
                        progress(got)
                    }
                }
            }
            if (!part.renameTo(into)) throw ApiError("could not save the download")
        } finally {
            part.delete()
        }
    }

    suspend fun text(path: String): String = String(bytes(path))

    /** POST a raw body (a project file) and read the JSON answer. The daemon asks for this header on a write that is not /api. */
    suspend fun upload(path: String, data: ByteArray): JsonObject = call(path, "POST", send = { c ->
        c.doOutput = true
        c.setFixedLengthStreamingMode(data.size)
        c.setRequestProperty("content-type", "application/octet-stream")
        c.setRequestProperty("x-atelier-ui", "1")
        c.readTimeout = 120000
        c.outputStream.use { it.write(data) }
    }) { c -> json.parseToJsonElement(c.inputStream.bufferedReader().readText()).jsonObject }

    /** An image, decoded no larger than needed: a grid of full-size captures would exhaust memory. */
    suspend fun image(id: String, maxSide: Int): Bitmap? = withContext(Dispatchers.IO) {
        val data = bytes("/asset/$id")
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(data, 0, data.size, bounds)
        var sample = 1
        while (bounds.outWidth / (sample * 2) >= maxSide && bounds.outHeight / (sample * 2) >= maxSide) sample *= 2
        BitmapFactory.decodeByteArray(data, 0, data.size, BitmapFactory.Options().apply { inSampleSize = sample })
    }

    /** The overview stream. Completes or throws when the connection ends; the caller decides whether to reconnect. */
    fun events(): Flow<Frame> = callbackFlow {
        var live: HttpURLConnection? = null
        val reader = launch(Dispatchers.IO) {
            try {
                // The daemon sends a frame every 25 seconds.
                call("/events", "GET", send = { live = it; it.readTimeout = 75_000 }) { c ->
                    c.inputStream.bufferedReader().useLines { lines ->
                        for (line in lines) {
                            if (line.startsWith("data: ")) trySend(json.decodeFromString<Frame>(line.substring(6)))
                        }
                    }
                }
                close()
            } catch (e: Exception) {
                close(e)
            }
        }
        awaitClose { live?.disconnect(); reader.cancel() }
    }

    private fun reachable(e: Exception): String = when (e) {
        is java.net.UnknownHostException -> "Atelier could not be reached. Check your internet connection."
        is java.net.ConnectException -> "Atelier is not answering. It may be restarting."
        is java.net.SocketTimeoutException -> "Atelier did not answer in time."
        is java.io.IOException -> "The connection to Atelier was lost. Try again."
        else -> e.message ?: e.javaClass.simpleName
    }

    private companion object {
        val SIGN_IN = setOf("auth.login", "auth.signup", "auth.setup", "auth.forgot", "auth.exchange")
    }
}
