package dev.atelier.app

import android.os.SystemClock
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

/** The daemon wants a person. The one failure that shows the sign-in screen. */
class SignedOut(message: String = "You are signed out. Sign in again.") : ApiError(message, 401)

/**
 * The sign-in, shared by the screens and the background service. The refresh token is what is kept
 * ([Store.session]) and lasts sixty days from its last use; the access token made from it goes with
 * every request and lasts an hour. Only the daemon saying the refresh token is over signs out: an
 * expired access token, a dead network or a restarting server does not.
 */
object Session {
    /** Told once when the sign-in ends underneath the app. */
    val ended = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    private val lock = Mutex()
    private var access = ""
    private var madeFrom = ""
    private var until = 0L

    /** What signing in returned. */
    suspend fun start(store: Store, result: JsonElement) = lock.withLock {
        val refresh = result.jsonObject["refresh"]?.jsonPrimitive?.contentOrNull ?: throw ApiError("the server did not start a session")
        store.session = refresh
        keep(refresh, result)
    }

    private fun keep(refresh: String, result: JsonElement) {
        val o = result.jsonObject
        access = o["token"]?.jsonPrimitive?.contentOrNull ?: throw ApiError("Atelier did not answer properly. It may be restarting.")
        madeFrom = refresh
        until = SystemClock.elapsedRealtime() + ((o["expiresIn"]?.jsonPrimitive?.longOrNull ?: 0L) - 60) * 1000
    }

    /** An access token that works now, or "" when nobody is signed in. [stale] is one just refused. */
    suspend fun token(store: Store, stale: String = "", renew: suspend (String) -> JsonElement): String = lock.withLock {
        val refresh = store.session
        if (refresh.isEmpty()) return@withLock ""
        if (madeFrom == refresh && access.isNotEmpty() && access != stale && SystemClock.elapsedRealtime() < until) return@withLock access
        try {
            keep(refresh, renew(refresh))
        } catch (e: SignedOut) {
            // Unless somebody has signed in since: then the refusal is about the sign-in before.
            if (store.session == refresh) { store.session = ""; ended.tryEmit(Unit) }
            throw e
        }
        access
    }
}
