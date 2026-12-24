package dev.atelier.app

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.launch

/* The store: the apps published to Atelier, laid out the way a phone's own store is. */

private fun androidName(sdk: Int): String = mapOf(24 to "7.0", 25 to "7.1", 26 to "8.0", 27 to "8.1", 28 to "9", 29 to "10", 30 to "11", 31 to "12", 32 to "12L", 33 to "13", 34 to "14", 35 to "15", 36 to "16")[sdk] ?: "API $sdk"

/** What can be done with an app right now. */
private class Deed(val label: String, val primary: Boolean, val act: () -> Unit)

@Composable
private fun AppIcon(vm: Vm, app: StoreApp, size: Dp) {
    val p = P.c
    val bitmap by produceState<android.graphics.Bitmap?>(null, app.icon) { value = app.icon?.let { vm.icon(it) } }
    val shape = RoundedCornerShape(size * .22f)
    val b = bitmap
    if (b != null) Image(b.asImageBitmap(), null, Modifier.size(size).clip(shape), contentScale = ContentScale.Crop)
    else Box(Modifier.size(size).clip(shape).background(p.sunk), contentAlignment = Alignment.Center) {
        Serif(app.name.take(1).uppercase(), (size.value * .42f).sp)
    }
}

/** Where the request for an app has got to, in words. */
private fun progressText(shelf: ShelfState, install: Install): String = when (install.status) {
    "queued" -> "Waiting"
    "downloading" -> shelf.progress[install.releaseId]?.let { "${(it * 100).toInt()}%" } ?: "Downloading"
    "confirm" -> "Confirm to install"
    else -> ""
}

@Composable
private fun deed(vm: Vm, shelf: ShelfState, app: StoreApp): Deed {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    fun go(block: suspend () -> Unit) = scope.launch { try { block() } catch (e: Exception) { vm.tell(e.message ?: "that did not work") } }
    val install = shelf.installOf(app)
    val get: () -> Unit = {
        if (!Installer.allowed(context)) context.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")))
        else go { Shelf.request(context, app) }
    }
    return when {
        // Asked for and not on screen any more: asking again brings the installer's question back.
        install?.status == "confirm" -> Deed("Install", true) { go { Shelf.request(context, app, install.versionCode.toString()) } }
        install != null && install.active -> Deed("Cancel", false) { go { Shelf.cancel(context, app, install) } }
        shelf.hasUpdate(app) -> Deed("Update", true, get)
        app.`package` in shelf.installed -> Deed("Open", false) {
            val launch = context.packageManager.getLaunchIntentForPackage(app.`package`)
            if (launch != null) context.startActivity(launch) else vm.tell("It has nothing to open")
        }
        else -> Deed("Install", true, get)
    }
}

@Composable
private fun Action(deed: Deed, modifier: Modifier = Modifier) {
    val p = P.c
    val shape = RoundedCornerShape(99.dp)
    if (deed.primary) Button(deed.act, modifier, shape = shape, colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = Color.White)) { Text(deed.label, fontWeight = FontWeight.SemiBold) }
    else OutlinedButton(deed.act, modifier, shape = shape, colors = ButtonDefaults.outlinedButtonColors(contentColor = p.accent)) { Text(deed.label, fontWeight = FontWeight.SemiBold) }
}

@Composable
private fun AppRow(vm: Vm, shelf: ShelfState, app: StoreApp, open: () -> Unit) {
    val install = shelf.installOf(app)
    val doing = if (install?.active == true) progressText(shelf, install) else ""
    Row(Modifier.fillMaxWidth().clickable(onClick = open).padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        AppIcon(vm, app, 56.dp)
        Column(Modifier.weight(1f).padding(horizontal = 14.dp)) {
            Body(app.name, weight = FontWeight.SemiBold, maxLines = 1)
            Dim(doing.ifEmpty { "${app.latest.versionName} · ${bytesText(app.latest.bytes)} · ${app.project}" }, maxLines = 1)
        }
        Action(deed(vm, shelf, app))
    }
}

/** The one-time grants the store needs, each offered only while it is missing. */
@Composable
private fun Grants() {
    val context = LocalContext.current
    var looked by remember { mutableIntStateOf(0) }
    val owner = LocalLifecycleOwner.current
    // Coming back from a system settings screen: look again.
    LaunchedEffect(owner) { owner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { looked++ } }
    val missing = remember(looked) {
        listOfNotNull(
            if (Installer.allowed(context)) null else "Allow installing apps" to Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")),
            if (androidx.core.app.NotificationManagerCompat.from(context).areNotificationsEnabled()) null else "Turn on notifications" to Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName),
            if (!StoreService.restricted(context)) null else "Stay connected in the background" to Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${context.packageName}")),
        )
    }
    missing.forEach { (label, intent) ->
        AtCard(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), onClick = { context.startActivity(intent) }, border = P.c.warn) {
            Body("$label  ›", weight = FontWeight.SemiBold, size = 14.sp)
        }
    }
}

@Composable
fun AppsScreen(vm: Vm, openId: String?, open: (String?) -> Unit) {
    val shelf by Shelf.state.collectAsState()
    val context = LocalContext.current
    var query by rememberSaveable { mutableStateOf("") }
    // Opening the store looks again, whatever the connection in the background is doing, and so does coming
    // back to it: an app may have been installed or removed in the system's own dialog.
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(openId, owner) {
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            try { Shelf.sync(context) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { vm.tell(e.message ?: "could not load the apps") }
        }
    }

    val app = shelf.apps.firstOrNull { it.id == openId }
    if (app != null) return AppPage(vm, shelf, app) { open(null) }

    val shown = shelf.apps.filter { "${it.name} ${it.`package`}".contains(query.trim(), ignoreCase = true) }
    val updates = shown.filter { shelf.hasUpdate(it) }
    val rest = shown.filter { !shelf.hasUpdate(it) }
    val scope = rememberCoroutineScope()
    LazyColumn(Modifier.fillMaxSize()) {
        item { Grants() }
        item { Box(Modifier.padding(horizontal = 16.dp, vertical = 6.dp)) { Field(query, { query = it }, "Search apps") } }
        if (updates.isNotEmpty()) {
            item {
                Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Section("Updates available", Modifier.weight(1f))
                    if (updates.size > 1) Body("Update all", Modifier.clickable {
                        scope.launch { updates.forEach { try { Shelf.request(context, it) } catch (e: Exception) { vm.tell(e.message ?: "that did not work") } } }
                    }.padding(8.dp), color = P.c.accent, weight = FontWeight.SemiBold, size = 14.sp)
                }
            }
            items(updates, key = { it.id }) { AppRow(vm, shelf, it) { open(it.id) } }
            if (rest.isNotEmpty()) item { Section("All apps", Modifier.padding(start = 16.dp, top = 12.dp)) }
        }
        items(rest, key = { it.id }) { AppRow(vm, shelf, it) { open(it.id) } }
        if (shelf.loaded && shelf.apps.isEmpty()) item { Box(Modifier.padding(32.dp).fillMaxWidth()) { Dim("No apps yet. Ask your agent to publish one.", Modifier.fillMaxWidth(), 14.sp) } }
    }
}

@Composable
private fun Stat(big: String, small: String, modifier: Modifier) = Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
    Body(big, weight = FontWeight.SemiBold, size = 14.sp, maxLines = 1, align = TextAlign.Center)
    Dim(small, size = 12.sp)
}

@Composable
private fun AppPage(vm: Vm, shelf: ShelfState, app: StoreApp, back: () -> Unit) {
    val context = LocalContext.current
    val p = P.c
    val install = shelf.installOf(app)
    val v = app.latest
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 32.dp), verticalArrangement = Arrangement.spacedBy(18.dp)) {
        Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Back", Modifier.padding(top = 8.dp).clip(RoundedCornerShape(99.dp)).clickable(onClick = back).padding(10.dp), tint = p.dim)
        Row(verticalAlignment = Alignment.CenterVertically) {
            AppIcon(vm, app, 76.dp)
            Column(Modifier.padding(start = 18.dp)) {
                Serif(app.name, 24.sp)
                Body(app.project, color = p.accent, size = 14.sp, weight = FontWeight.SemiBold)
            }
        }
        Row(Modifier.fillMaxWidth()) {
            Stat(v.versionName, "Version", Modifier.weight(1f))
            Stat(bytesText(v.bytes), "Size", Modifier.weight(1f))
            Stat(ago(v.createdAt), "Updated", Modifier.weight(1f))
            Stat(androidName(v.minSdk) + "+", "Android", Modifier.weight(1f))
        }
        val main = deed(vm, shelf, app)
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            if (app.`package` in shelf.installed && app.`package` != context.packageName && install?.active != true) {
                Action(Deed("Uninstall", false) { context.startActivity(Intent(Intent.ACTION_DELETE, Uri.parse("package:${app.`package`}"))) }, Modifier.weight(1f).height(46.dp))
            }
            Action(main, Modifier.weight(1f).height(46.dp))
        }
        if (install?.active == true) {
            val part = shelf.progress[install.releaseId]
            if (part != null && install.status == "downloading") LinearProgressIndicator({ part }, Modifier.fillMaxWidth(), color = p.accent)
            Dim(progressText(shelf, install))
        } else if (install?.status == "failed") Body(install.error, color = p.bad, size = 13.sp)
        shelf.installed[app.`package`]?.let { Dim("Installed: ${it.versionName}") }
        if (v.notes.isNotBlank()) Stack(gap = 6.dp) { Section("What's new"); Body(v.notes, size = 14.sp) }
        if (app.description.isNotBlank()) Stack(gap = 6.dp) { Section("About"); Body(app.description, size = 14.sp) }
        if (app.versions.size > 1) Stack(gap = 10.dp) {
            Section("Versions")
            app.versions.forEach { r -> Row { Body(r.versionName, Modifier.weight(1f), size = 14.sp, weight = FontWeight.SemiBold); Dim("${ago(r.createdAt)} · ${r.publishedBy}") } }
        }
    }
}
