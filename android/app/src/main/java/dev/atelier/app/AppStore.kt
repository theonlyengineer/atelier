package dev.atelier.app

import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Build
import android.provider.Settings
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import java.io.ByteArrayOutputStream

@Serializable data class Release(
    val releaseId: String = "", val versionCode: Long = 0, val versionName: String = "", val notes: String = "",
    val bytes: Long = 0, val minSdk: Int = 0, val publishedBy: String = "", val createdAt: String = "",
)

@Serializable data class StoreApp(
    val id: String = "", val `package`: String = "", val name: String = "", val description: String = "",
    val project: String = "", val projectId: String = "", val icon: String? = null,
    val latest: Release = Release(), val versions: List<Release> = emptyList(),
)

@Serializable data class Install(
    val id: String = "", val appId: String = "", val `package`: String = "", val releaseId: String = "",
    val versionCode: Long = 0, val versionName: String = "", val status: String = "", val error: String = "",
) {
    val active: Boolean get() = status == "queued" || status == "downloading" || status == "confirm"
}

@Serializable data class Synced(val seq: Long = 0, val removed: Boolean = false, val apps: List<StoreApp> = emptyList(), val installs: List<Install> = emptyList(), val notifications: List<Notice> = emptyList())

data class Installed(val versionCode: Long, val versionName: String)

data class ShelfState(
    val loaded: Boolean = false,
    val apps: List<StoreApp> = emptyList(),
    val installs: List<Install> = emptyList(),
    val installed: Map<String, Installed> = emptyMap(),
    /** Download progress by release id, 0..1. */
    val progress: Map<String, Float> = emptyMap(),
    val error: String = "",
) {
    fun installOf(app: StoreApp): Install? = installs.firstOrNull { it.appId == app.id }
    fun hasUpdate(app: StoreApp): Boolean = installed[app.`package`]?.let { it.versionCode < app.latest.versionCode } ?: false
}

/** The store as this phone knows it. One per process: the service fills it, the screens draw it. */
object Shelf {
    val state = MutableStateFlow(ShelfState())

    /** An app somebody asked to see, by tapping a notification. */
    val open = MutableStateFlow<String?>(null)

    /** Whether the app is on screen, which decides if the installer's question can be shown at once. */
    @Volatile var inFront = false

    private val lock = Mutex()

    fun clear() { state.value = ShelfState() }

    fun installedOn(context: Context, packages: Collection<String>): Map<String, Installed> = packages.mapNotNull { name ->
        try {
            val info = context.packageManager.getPackageInfo(name, 0)
            val code = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()
            name to Installed(code, info.versionName ?: code.toString())
        } catch (_: PackageManager.NameNotFoundException) { null }
    }.toMap()

    private fun iconOf(context: Context, name: String): String? = try {
        val drawable = context.packageManager.getApplicationIcon(name)
        val bitmap = Bitmap.createBitmap(192, 192, Bitmap.Config.ARGB_8888)
        drawable.setBounds(0, 0, 192, 192)
        drawable.draw(Canvas(bitmap))
        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
        Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    } catch (_: Exception) { null }

    fun api(context: Context): Api? {
        val store = Store(context)
        return if (store.session.isEmpty()) null else Api(BuildConfig.BACKEND, store)
    }

    /**
     * One exchange with the daemon: what is installed here and how installs went, for what there is.
     * With `wait` the daemon answers when something changes after `since`.
     */
    suspend fun sync(context: Context, since: Long = 0, wait: Int = 0, results: List<Pair<String, Pair<String, String>>> = emptyList()): Synced? {
        val api = api(context) ?: return null
        val known = state.value.apps
        val installed = withContext(Dispatchers.IO) { installedOn(context, known.map { it.`package` }) }
        val body = buildJsonObject {
            putJsonObject("device") {
                put("id", Store(context).deviceId)
                put("name", Settings.Global.getString(context.contentResolver, "device_name") ?: Build.MODEL)
                put("model", "${Build.MANUFACTURER} ${Build.MODEL}")
                put("sdk", Build.VERSION.SDK_INT)
            }
            // Nothing is claimed about installed apps until the list of which to look for has arrived.
            if (state.value.loaded) put("installed", JsonObject(installed.mapValues { (_, v) -> buildJsonObject { put("versionCode", v.versionCode); put("versionName", v.versionName) } }))
            put("results", buildJsonArray { results.forEach { (id, r) -> add(buildJsonObject { put("id", id); put("status", r.first); put("error", r.second) }) } })
            put("icons", buildJsonArray {
                known.filter { it.icon == null && it.`package` in installed }.forEach { app ->
                    iconOf(context, app.`package`)?.let { png -> add(buildJsonObject { put("package", app.`package`); put("base64", png) }) }
                }
            })
            put("since", since)
            put("wait", wait)
        }
        val answer = json.decodeFromJsonElement<Synced>(api.post("devices.sync", body, readMs = (wait + 20) * 1000))
        lock.withLock {
            val now = withContext(Dispatchers.IO) { installedOn(context, answer.apps.map { it.`package` }) }
            state.update { it.copy(loaded = true, apps = answer.apps, installs = answer.installs, installed = now, error = "") }
        }
        return answer
    }

    /** Ask for an app on this phone. It goes through the daemon, so the dashboard shows it too. */
    suspend fun request(context: Context, app: StoreApp, version: String? = null) {
        val api = api(context) ?: return
        api.post("installs.create", buildJsonObject {
            put("projectId", app.projectId); put("app", app.id); put("device", Store(context).deviceId)
            if (version != null) put("version", version)
        })
        sync(context)
    }

    suspend fun cancel(context: Context, app: StoreApp, install: Install) {
        val api = api(context) ?: return
        api.post("installs.cancel", buildJsonObject { put("projectId", app.projectId); put("id", install.id) })
        sync(context)
    }
}
