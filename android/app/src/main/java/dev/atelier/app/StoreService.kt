package dev.atelier.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.File

private const val CONNECTION = "connection"
private const val RELEASES = "releases"
private const val TICKETS = "tickets"

fun channels(context: Context) {
    val manager = context.getSystemService(NotificationManager::class.java)
    manager.createNotificationChannel(NotificationChannel(CONNECTION, "Connection", NotificationManager.IMPORTANCE_MIN))
    manager.createNotificationChannel(NotificationChannel(RELEASES, "New versions and installs", NotificationManager.IMPORTANCE_HIGH))
    manager.createNotificationChannel(NotificationChannel(TICKETS, "Your tickets", NotificationManager.IMPORTANCE_HIGH))
}

private fun openApp(context: Context, appId: String?): PendingIntent = PendingIntent.getActivity(
    context, (appId ?: "").hashCode(),
    Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK).putExtra("app", appId ?: ""),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
)

private fun openTicket(context: Context, ticketId: String): PendingIntent = PendingIntent.getActivity(
    context, "ticket:$ticketId".hashCode(),
    Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK).putExtra("ticket", ticketId),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
)

private fun announce(context: Context, key: String, title: String, text: String, tap: PendingIntent, channel: String = RELEASES) {
    if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return
    val note = NotificationCompat.Builder(context, channel)
        .setSmallIcon(R.drawable.ic_stat).setContentTitle(title).setContentText(text)
        .setStyle(NotificationCompat.BigTextStyle().bigText(text))
        .setContentIntent(tap).setAutoCancel(true).build()
    try { NotificationManagerCompat.from(context).notify(key, 1, note) } catch (_: SecurityException) { }
}

/** Show each thing an agent said once, and take it down when it has been read, here or anywhere else. */
private fun tellNotices(context: Context, unread: List<Notice>) {
    val store = Store(context)
    val before = store.told
    val now = unread.map { it.id }.toSet()
    if (before == now) return
    (before - now).forEach { NotificationManagerCompat.from(context).cancel("notice:$it", 1) }
    unread.filter { it.id !in before }.reversed().forEach { n ->
        announce(context, "notice:${n.id}", "${n.ref} ${n.title}", n.message, openTicket(context, n.ticketId), TICKETS)
    }
    store.told = now
}

/** Say once about each new version. The first list a phone sees is only remembered, not announced. */
private fun announceNew(context: Context, apps: List<StoreApp>) {
    val store = Store(context)
    val before = store.announced
    val installed = Shelf.installedOn(context, apps.map { it.`package` })
    for (app in apps) {
        val have = installed[app.`package`]
        if (app.latest.releaseId in (before ?: emptySet())) continue
        if (have != null && have.versionCode >= app.latest.versionCode) continue
        if (before == null && have == null) continue
        val title = if (have == null) "${app.name} is available" else "Update for ${app.name}"
        announce(context, app.id, title, listOf(app.latest.versionName, app.latest.notes).filter { it.isNotBlank() }.joinToString(" · "), openApp(context, app.id))
    }
    store.announced = apps.map { it.latest.releaseId }.toSet()
}

/**
 * Keeps one request open to the daemon, so a published version, an install asked for
 * elsewhere, or a word from an agent about a ticket reaches the phone as it happens.
 */
class StoreService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var loop: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        channels(this)
        val note: Notification = NotificationCompat.Builder(this, CONNECTION)
            .setSmallIcon(R.drawable.ic_stat).setContentTitle("Connected")
            .setContentIntent(openApp(this, null)).setOngoing(true).build()
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(1, note)
        if (loop?.isActive != true) loop = scope.launch { follow() }
        return START_STICKY
    }

    private suspend fun follow() {
        var since = 0L
        while (scope.isActive) {
            if (Shelf.api(this) == null) break
            try {
                val knownBefore = Shelf.state.value.apps.map { it.`package` }.toSet()
                val loadedBefore = Shelf.state.value.loaded
                val answer = Shelf.sync(this, since, if (since == 0L) 0 else 50) ?: break
                if (!answer.removed) tellNotices(this, answer.notifications)
                announceNew(this, answer.apps)
                // Having just learned which apps to look for, say at once which are installed.
                since = if (!loadedBefore || answer.apps.any { it.`package` !in knownBefore }) 0 else answer.seq
                answer.installs.filter { it.status == "queued" || it.status == "downloading" }.forEach { install ->
                    val app = answer.apps.firstOrNull { it.id == install.appId } ?: return@forEach
                    scope.launch { Installer.run(applicationContext, app, install) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                Shelf.state.update { it.copy(error = e.message ?: "") }
                if (e is SignedOut) break
                delay(5000)
                since = 0
            } catch (e: Exception) {
                delay(5000)
                since = 0
            }
        }
        stopSelf()
    }

    override fun onDestroy() { scope.cancel(); super.onDestroy() }

    companion object {
        fun start(context: Context) {
            // Refused when the system will not let a background app start one; the next open of the app does it.
            try { ContextCompat.startForegroundService(context, Intent(context, StoreService::class.java)) } catch (_: Exception) { }
        }

        fun stop(context: Context) { context.stopService(Intent(context, StoreService::class.java)) }

        /** Whether the system may put the connection to sleep when the phone is idle. */
        fun restricted(context: Context): Boolean =
            !context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName)
    }
}

/** Downloads a version and hands it to the system installer. */
object Installer {
    private val running = java.util.Collections.synchronizedSet(mutableSetOf<String>())
    private val one = Mutex()

    fun allowed(context: Context): Boolean = context.packageManager.canRequestPackageInstalls()

    suspend fun run(context: Context, app: StoreApp, install: Install) {
        if (!running.add(install.id)) return
        try {
            if (!allowed(context)) {
                announce(context, app.id, "Allow Atelier to install apps", "Needed once, before ${app.name} can be installed.", openApp(context, app.id))
                return
            }
            one.withLock {
                val api = Shelf.api(context) ?: return
                // Looked at again: it may have been cancelled while waiting its turn.
                if (Shelf.state.value.installs.none { it.id == install.id && it.active }) return
                report(context, install.id, "downloading")
                val dir = File(context.cacheDir, "apk").apply { mkdirs() }
                val file = File(dir, "${install.releaseId}.apk")
                val size = app.versions.firstOrNull { it.releaseId == install.releaseId }?.bytes ?: app.latest.bytes
                if (!file.exists() || file.length() != size) {
                    file.delete()
                    var shown = 0f
                    api.download("/apk/${install.releaseId}", file) { got ->
                        val part = if (size > 0) got.toFloat() / size else 0f
                        if (part - shown > .02f) { shown = part; Shelf.state.update { it.copy(progress = it.progress + (install.releaseId to part)) } }
                    }
                }
                commit(context, app, install, file)
                file.delete()
                Shelf.state.update { it.copy(progress = it.progress - install.releaseId) }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            report(context, install.id, "failed", e.message ?: "the install failed")
        } finally {
            running.remove(install.id)
        }
    }

    private fun commit(context: Context, app: StoreApp, install: Install, file: File) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(app.`package`)
        // The system then asks nothing for an update of an app this one installed, where its rules allow.
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val id = installer.createSession(params)
        try {
            installer.openSession(id).use { session ->
                session.openWrite("app.apk", 0, file.length()).use { out ->
                    file.inputStream().use { it.copyTo(out) }
                    session.fsync(out)
                }
                val answer = Intent(context, InstallReceiver::class.java)
                    .putExtra("install", install.id).putExtra("app", app.id).putExtra("name", app.name).putExtra("package", app.`package`)
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
                session.commit(PendingIntent.getBroadcast(context, id, answer, flags).intentSender)
            }
        } catch (e: Exception) {
            try { installer.abandonSession(id) } catch (_: Exception) { }
            throw e
        }
    }

    suspend fun report(context: Context, install: String, status: String, error: String = "") {
        try { Shelf.sync(context, results = listOf(install to (status to error))) } catch (e: CancellationException) { throw e } catch (_: Exception) { }
    }
}

/** What the system installer says about a session. */
class InstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val install = intent.getStringExtra("install") ?: return
        val appId = intent.getStringExtra("app") ?: ""
        val name = intent.getStringExtra("name") ?: "The app"
        channels(context)
        val pending = goAsync()
        val scope = CoroutineScope(Dispatchers.IO)
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: ""
        var result = "failed" to message
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                result = "confirm" to ""
                @Suppress("DEPRECATION")
                val ask = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                if (ask != null) {
                    // A screen cannot be raised from the background, so there it is a notification to tap.
                    if (Shelf.inFront) context.startActivity(ask)
                    else announce(context, appId, "Tap to install $name", "Waiting for your confirmation.",
                        PendingIntent.getActivity(context, install.hashCode(), ask, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
                }
            }
            PackageInstaller.STATUS_SUCCESS -> {
                result = "installed" to ""
                val launch = context.packageManager.getLaunchIntentForPackage(intent.getStringExtra("package") ?: "")
                announce(context, appId, "$name is installed", "Tap to open.",
                    if (launch == null) openApp(context, appId) else PendingIntent.getActivity(context, install.hashCode(), launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
            }
            PackageInstaller.STATUS_FAILURE_ABORTED -> result = "cancelled" to ""
            PackageInstaller.STATUS_FAILURE_CONFLICT, PackageInstaller.STATUS_FAILURE_INCOMPATIBLE ->
                result = "failed" to "The phone refused it. An app signed with a different key may already be installed. $message"
            PackageInstaller.STATUS_FAILURE_STORAGE -> result = "failed" to "Not enough space on the phone."
        }
        scope.launch {
            try { Installer.report(context, install, result.first, result.second) } finally { pending.finish() }
        }
    }
}

/** Picks the connection up again after a restart, or after this app updated itself. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (Shelf.api(context) != null) StoreService.start(context)
    }
}
