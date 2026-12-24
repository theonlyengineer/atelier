package dev.atelier.app

import android.app.Application
import android.graphics.Bitmap
import android.util.LruCache
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

enum class Gate { Login, Signup, Setup, Invite, Forgot }

sealed interface Stage {
    /** The server did not answer. */
    data object Unreachable : Stage
    data object Booting : Stage
    data class Gated(val gate: Gate) : Stage
    data object Main : Stage
}

data class UiState(
    val stage: Stage = Stage.Booting,
    val frame: Frame? = null,
    val live: Boolean = false,
    val error: String = "",
    val busy: Boolean = false,
    val dark: Boolean = true,
    val inviteProject: String = "",
    val inviteRole: String = "",
)

class Vm(app: Application) : AndroidViewModel(app) {
    private val store = Store(app)
    private val _ui = MutableStateFlow(UiState(dark = store.dark))
    val ui: StateFlow<UiState> = _ui.asStateFlow()
    private val _say = MutableSharedFlow<String>(extraBufferCapacity = 8)
    val say: SharedFlow<String> = _say

    private var events: Job? = null
    private var inviteToken = ""
    private val thumbs = object : LruCache<String, Bitmap>(24 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }

    private fun api() = Api(BuildConfig.BACKEND, store)

    init {
        viewModelScope.launch { Session.ended.collect { signedOut() } }
        boot()
    }

    /** However it came about: the sign-in screen, and nothing asked of the daemon until somebody signs in. */
    private fun signedOut() {
        events?.cancel()
        store.session = ""
        dropStore()
        _ui.update { it.copy(frame = null, live = false, stage = Stage.Gated(Gate.Login), error = "") }
    }

    fun tell(message: String) { _say.tryEmit(message) }

    /* --------------------------------------------------------------- boot */

    fun boot() {
        events?.cancel()
        _ui.update { it.copy(stage = Stage.Booting, error = "") }
        viewModelScope.launch {
            try {
                val status = api().post("auth.status").jsonObject
                val accounts = status["accounts"]?.jsonPrimitive?.boolean ?: false
                val signedIn = status["signedIn"]
                when {
                    !accounts -> _ui.update { it.copy(stage = Stage.Gated(Gate.Setup)) }
                    signedIn == null || signedIn is JsonPrimitive -> _ui.update { it.copy(stage = Stage.Gated(Gate.Login)) }
                    else -> follow()
                }
            } catch (e: SignedOut) {
                signedOut()
            } catch (e: Exception) {
                _ui.update { it.copy(stage = Stage.Unreachable, error = e.message ?: "no answer") }
            }
        }
    }

    private fun follow() {
        events?.cancel()
        events = viewModelScope.launch {
            while (isActive) {
                try {
                    api().events().collect { f -> _ui.update { it.copy(frame = f, live = true, stage = Stage.Main) } }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: SignedOut) {
                    signedOut()
                    return@launch
                } catch (_: Exception) {
                    _ui.update { it.copy(live = false) }
                }
                _ui.update { it.copy(live = false) }
                delay(3000)
            }
        }
    }

    /* ------------------------------------------------------------ account */

    private fun gate(block: suspend () -> Unit) {
        _ui.update { it.copy(busy = true, error = "") }
        viewModelScope.launch {
            try { block() } catch (e: Exception) { _ui.update { it.copy(error = e.message ?: "failed") } }
            _ui.update { it.copy(busy = false) }
        }
    }

    private suspend fun entered(result: kotlinx.serialization.json.JsonElement) {
        Session.start(store, result)
        follow()
    }

    fun login(email: String, password: String) = gate {
        signedIn(api().post("auth.login", buildJsonObject { put("email", email); put("password", password) }))
    }

    /** Google in the person's own browser, which already knows them. The answer comes back to [finishGoogle]. */
    fun google() {
        val raw = ByteArray(32).also { java.security.SecureRandom().nextBytes(it) }
        val b64 = { b: ByteArray -> android.util.Base64.encodeToString(b, android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP or android.util.Base64.NO_PADDING) }
        val verifier = b64(raw)
        store.verifier = verifier
        val app = getApplication<android.app.Application>()
        val uri = android.net.Uri.parse(origin() + "/auth/google/start").buildUpon()
            .appendQueryParameter("return", app.packageName + ":/signed-in")
            .appendQueryParameter("challenge", b64(java.security.MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray())))
            .build()
        try {
            app.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, uri).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: android.content.ActivityNotFoundException) { _ui.update { it.copy(error = "No browser to sign in with.") } }
    }

    fun finishGoogle(code: String?, problem: String?) {
        val verifier = store.verifier
        // Nothing was started here, or it was finished already: not ours to answer.
        if (verifier.isEmpty()) return
        store.verifier = ""
        gate {
            if (code == null) throw ApiError(when (problem) {
                "google_link" -> "That email already has an account. Sign in with your password, then connect Google from your account page on the web."
                "google_cancelled" -> "Google sign-in was cancelled."
                "google_off" -> "Google sign-in is not set up on this server."
                else -> "Google sign-in did not work. Try again."
            })
            signedIn(api().post("auth.exchange", buildJsonObject { put("code", code); put("verifier", verifier) }))
        }
    }

    private suspend fun signedIn(r: kotlinx.serialization.json.JsonElement) {
        // Somebody who looked up an invite and then signed in to use an account they already have: spend it now.
        if (joinAfterSignIn && inviteToken.isNotEmpty()) {
            Session.start(store, r)
            try {
                api().post("auth.acceptInvite", buildJsonObject { put("token", inviteToken) })
                tell("Joined ${_ui.value.inviteProject}")
            } catch (e: Exception) { tell(e.message ?: "could not join") }
            inviteToken = ""; joinAfterSignIn = false
            _ui.update { it.copy(inviteProject = "", inviteRole = "user") }
        }
        entered(r)
    }

    private var joinAfterSignIn = false

    /** For a person who already has an account: sign in first, and the invite is accepted as that account. */
    fun signInToJoin() { joinAfterSignIn = true; _ui.update { it.copy(stage = Stage.Gated(Gate.Login), error = "") } }

    /** Already signed in: take an invite as the account you are. */
    fun joinWithLink(link: String, ok: () -> Unit) = run { api ->
        val token = Regex("(?:invite=|/join/)([A-Za-z0-9_-]+)").find(link)?.groupValues?.get(1) ?: link.trim()
        if (token.isEmpty()) throw ApiError("paste the invite link you were sent")
        val r = api.post("auth.acceptInvite", buildJsonObject { put("token", token) }).jsonObject
        tell("Joined ${r["joined"]?.jsonPrimitive?.contentOrNull ?: "the project"}")
        ok()
    }

    fun setup(name: String, email: String, password: String) = gate {
        entered(api().post("auth.setup", buildJsonObject { put("name", name); put("email", email); put("password", password) }))
    }

    /** An account of one's own. It belongs to no project until its owner makes one or joins one. */
    fun signup(name: String, email: String, password: String) = gate {
        entered(api().post("auth.signup", buildJsonObject { put("name", name); put("email", email); put("password", password) }))
    }

    /** The link arrives by mail and opens in the browser; the new password is then used here. */
    fun forgot(email: String, ok: () -> Unit) = gate {
        api().post("auth.forgot", buildJsonObject { put("email", email) })
        ok()
    }

    /** An invite link, or just its secret. */
    fun lookUpInvite(link: String) = gate {
        val token = Regex("(?:invite=|/join/)([A-Za-z0-9_-]+)").find(link)?.groupValues?.get(1) ?: link.trim()
        if (token.isEmpty()) throw ApiError("paste the invite link you were sent")
        val info = api().post("auth.inviteInfo", buildJsonObject { put("token", token) }).jsonObject
        inviteToken = token
        _ui.update {
            it.copy(
                stage = Stage.Gated(Gate.Invite),
                inviteProject = info["project"]?.jsonPrimitive?.contentOrNull ?: "",
                inviteRole = info["role"]?.jsonPrimitive?.contentOrNull ?: "user",
            )
        }
    }

    fun join(name: String, email: String, password: String) = gate {
        entered(api().post("auth.acceptInvite", buildJsonObject {
            put("token", inviteToken); put("name", name); put("email", email); put("password", password)
        }))
    }

    fun showGate(g: Gate) {
        // Going somewhere else abandons an invite that was only looked up.
        if (g != Gate.Invite) { inviteToken = ""; joinAfterSignIn = false }
        _ui.update { it.copy(stage = Stage.Gated(g), error = "", inviteProject = if (g == Gate.Invite) it.inviteProject else "") }
    }

    /** The connection and what it knows belong to the daemon and the person signed in. */
    private fun dropStore() {
        StoreService.stop(getApplication())
        Shelf.clear()
        store.announced = null
        val shown = androidx.core.app.NotificationManagerCompat.from(getApplication())
        store.told.forEach { shown.cancel("notice:$it", 1) }
        store.told = emptySet()
        wantedTicket.value = null
    }

    fun signOut() {
        viewModelScope.launch {
            // Signing out takes this phone off the person's list of devices.
            try { api().post("devices.remove", buildJsonObject { put("id", store.deviceId) }) } catch (_: Exception) { }
            events?.cancel()
            dropStore()
            try { api().post("auth.logout") } catch (_: Exception) { }
            signedOut()
        }
    }

    fun setDark(on: Boolean) { store.dark = on; _ui.update { it.copy(dark = on) } }

    /* ------------------------------------------------------------ actions */

    /** One call whose effect arrives on the stream; the person is told if it was refused. */
    fun act(route: String, body: JsonObject = JsonObject(emptyMap()), done: String = "", ok: () -> Unit = {}) = actIn(route, body, done, ::tell, ok)

    /** For a dialog, which covers the place a message is normally shown: a refusal goes to [failed]. */
    fun actIn(route: String, body: JsonObject, done: String, failed: (String) -> Unit, ok: () -> Unit) {
        viewModelScope.launch {
            try { api().post(route, body); if (done.isNotEmpty()) tell(done); ok() } catch (e: Exception) { failed(e.message ?: "that did not work") }
        }
    }

    /** Anything that has to be waited on and answered in place: loads, and writes that return something. */
    fun run(block: suspend (Api) -> Unit) {
        viewModelScope.launch {
            try { block(api()) } catch (e: Exception) { tell(e.message ?: "that did not work") }
        }
    }

    fun origin(): String = BuildConfig.BACKEND

    /** A file somebody handed to the app (Open with, Share): waits here until it is signed in and has a place to show it. */
    private val _incoming = MutableStateFlow<Pair<String, ByteArray>?>(null)
    val incoming: StateFlow<Pair<String, ByteArray>?> = _incoming.asStateFlow()
    fun offerFile(name: String, bytes: ByteArray) { _incoming.value = name to bytes }
    fun clearIncoming() { _incoming.value = null }

    /** A workflow bundle: every workflow arrives as a draft, and a taken name is saved beside the original. */
    fun importWorkflows(name: String, bytes: ByteArray, report: (String) -> Unit) = run { api ->
        val bundle = try { json.parseToJsonElement(String(bytes)) } catch (_: Exception) { tell("$name is not valid JSON."); return@run }
        val r = api.post("workflows.import", buildJsonObject { put("bundle", bundle); put("onConflict", "rename") }).jsonObject
        val imported = r["imported"]?.jsonArray ?: kotlinx.serialization.json.JsonArray(emptyList())
        val parts = mutableListOf("${imported.size} ${if (imported.size == 1) "workflow" else "workflows"} imported as drafts. Read each one, then activate it.")
        val renamed = imported.map { it.jsonObject }.filter { it["name"]?.jsonPrimitive?.contentOrNull != it["savedAs"]?.jsonPrimitive?.contentOrNull }
        if (renamed.isNotEmpty()) parts += "Name already in use, saved as: " + renamed.joinToString { it["savedAs"]?.jsonPrimitive?.contentOrNull ?: "" } + "."
        r["needValues"]?.jsonArray?.forEach { n -> val o = n.jsonObject; parts += "${o["workflow"]?.jsonPrimitive?.contentOrNull} needs a value for: ${o["steps"]?.jsonArray?.joinToString { it.jsonPrimitive.content }}." }
        report(parts.joinToString(" "))
    }

    fun setStepValue(name: String, stepId: String, mode: String, sample: String, input: String, ok: () -> Unit = {}) = act("workflows.setStepValue", buildJsonObject {
        put("name", name); put("stepId", stepId); put("valueMode", mode); put("sampleValue", sample)
        if (mode == "dynamic" && input.isNotBlank()) put("inputName", input)
    }, "Saved", ok)
    fun setStepDelay(name: String, seconds: Double, ok: () -> Unit = {}) = act("workflows.setStepDelay", buildJsonObject {
        put("name", name); put("stepDelayMs", Math.round((if (seconds > 0) seconds else 1.0) * 1000))
    }, "Saved", ok)
    fun describeAsset(id: String, text: String, ok: () -> Unit = {}) = act("assets.describe", buildJsonObject { put("id", id); put("description", text) }, "Saved", ok)
    fun deleteTag(name: String) = act("tags.delete", buildJsonObject { put("name", name) }, "Tag deleted")
    fun renameProject(id: String, name: String) = act("projects.rename", buildJsonObject { put("id", id); put("name", name) }, "Renamed")
    fun setNote(id: String, note: String) = act("projects.setNote", buildJsonObject { put("id", id); put("note", note) }, "Saved")
    fun deleteProject(id: String, ok: () -> Unit = {}) = act("projects.delete", buildJsonObject { put("id", id) }, "Project deleted", ok)

    fun answer(id: String, answer: String) = act("asks.answer", buildJsonObject { put("id", id); put("answer", answer) }, "Sent")
    fun switchProject(id: String) = act("projects.activate", buildJsonObject { put("id", id) })
    fun createProject(name: String) {
        viewModelScope.launch {
            try {
                val made = api().post("projects.create", buildJsonObject { put("name", name) }).jsonObject
                val id = made["project"]?.jsonObject?.get("id")?.jsonPrimitive?.contentOrNull
                if (id != null) api().post("projects.activate", buildJsonObject { put("id", id) })
            } catch (e: Exception) { tell(e.message ?: "that did not work") }
        }
    }
    fun setStatus(name: String, status: String) = act("workflows.setStatus", buildJsonObject { put("name", name); put("status", status) })
    fun activate(name: String) = act("workflows.activate", buildJsonObject { put("name", name) }, "Activated")
    fun testRun(name: String) = act("workflows.test", buildJsonObject { put("name", name) }, "Started a test run")
    fun deleteWorkflow(name: String) = act("workflows.delete", buildJsonObject { put("name", name) }, "Deleted")
    fun describe(name: String, text: String, ok: () -> Unit = {}) = act("workflows.setDescription", buildJsonObject { put("name", name); put("description", text) }, "Saved", ok)
    fun removeStep(name: String, stepId: String) = act("workflows.removeStep", buildJsonObject { put("name", name); put("stepId", stepId) }, "Step removed")
    fun resume(id: String) = act("jobs.resume", buildJsonObject { put("id", id) }, "Resumed")
    fun cancel(id: String) = act("jobs.cancel", buildJsonObject { put("id", id) }, "Cancelled")
    fun deleteAssets(ids: List<String>) = act("assets.delete", buildJsonObject { put("ids", buildJsonArray { ids.forEach { add(JsonPrimitive(it)) } }) }, "Deleted")
    fun tag(ids: List<String>, add: String? = null, remove: String? = null) = act("assets.tag", buildJsonObject {
        put("ids", buildJsonArray { ids.forEach { add(JsonPrimitive(it)) } })
        if (add != null) put("add", buildJsonArray { add(JsonPrimitive(add)) })
        if (remove != null) put("remove", buildJsonArray { add(JsonPrimitive(remove)) })
    })

    /** A decoded capture, kept in memory so scrolling a grid back and forth does not fetch it again. */
    suspend fun assetText(id: String, cap: Int): String {
        val raw = api().bytes("/asset/$id")
        val text = String(raw, 0, minOf(raw.size, cap))
        return if (raw.size > cap) text + "\n… ${raw.size - cap} more bytes" else text
    }

    /** A store icon, kept like a thumbnail. */
    suspend fun icon(path: String): Bitmap? {
        thumbs.get(path)?.let { return it }
        return try {
            val data = api().bytes(path)
            android.graphics.BitmapFactory.decodeByteArray(data, 0, data.size)?.also { thumbs.put(path, it) }
        } catch (_: Exception) { null }
    }

    suspend fun thumb(id: String, maxSide: Int): Bitmap? {
        val key = "$id@$maxSide"
        thumbs.get(key)?.let { return it }
        return try { api().image(id, maxSide)?.also { thumbs.put(key, it) } } catch (_: Exception) { null }
    }
}
