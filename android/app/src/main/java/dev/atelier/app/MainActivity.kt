package dev.atelier.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.sp

class MainActivity : ComponentActivity() {
    private val vm: Vm by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (savedInstanceState == null) takeSignIn(intent)
        takeFile(intent)
        takeApp(intent)
        setContent {
            val ui by vm.ui.collectAsState()
            AtelierTheme(dark = ui.dark) {
                androidx.compose.foundation.layout.Box(Modifier.fillMaxSize().background(P.c.page)) { Root(vm, ui) }
            }
        }
    }

    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        takeSignIn(intent)
        takeFile(intent)
        takeApp(intent)
    }

    override fun onStart() { super.onStart(); Shelf.inFront = true }
    override fun onStop() { Shelf.inFront = false; super.onStop() }

    /** The browser came back from Google with a one-time code, or a reason there is none. */
    private fun takeSignIn(intent: android.content.Intent?) {
        val uri = intent?.data?.takeIf { it.scheme == packageName } ?: return
        vm.finishGoogle(uri.getQueryParameter("code"), uri.getQueryParameter("error"))
    }

    /** A tapped notification: show that app's page, or that ticket. */
    private fun takeApp(intent: android.content.Intent?) {
        intent?.getStringExtra("app")?.takeIf { it.isNotEmpty() }?.let { Shelf.open.value = it }
        intent?.getStringExtra("ticket")?.let { wantedTicket.value = it; intent.removeExtra("ticket") }
    }

    /** Open with / Share: read what was handed over, and let the signed-in screen decide what to do with it. */
    private fun takeFile(intent: android.content.Intent?) {
        val uri: android.net.Uri = when (intent?.action) {
            android.content.Intent.ACTION_VIEW -> intent.data?.takeIf { it.scheme != packageName }
            android.content.Intent.ACTION_SEND -> if (android.os.Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(android.content.Intent.EXTRA_STREAM, android.net.Uri::class.java)
                else @Suppress("DEPRECATION") intent.getParcelableExtra(android.content.Intent.EXTRA_STREAM)
            else -> null
        } ?: return
        try {
            val name = contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null } ?: uri.lastPathSegment ?: "file"
            val bytes = contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: return
            vm.offerFile(name, bytes)
        } catch (e: Exception) { vm.tell("Could not read it: ${e.message}") }
    }
}

@Composable
fun Root(vm: Vm, ui: UiState) {
    when (val s = ui.stage) {
        Stage.Booting -> Booting()
        Stage.Unreachable -> UnreachableScreen(vm, ui)
        is Stage.Gated -> GateScreen(vm, ui, s.gate)
        Stage.Main -> {
            val f = ui.frame
            if (f == null) Booting() else if (f.noProject) NoProjectScreen(vm, f.me) else MainScreen(vm, ui, f)
            Incoming(vm)
            KeepListening()
        }
    }
}

/** Once signed in: ask to notify, and start the connection that brings news of new versions. */
@Composable
private fun KeepListening() {
    val context = androidx.compose.ui.platform.LocalContext.current
    val ask = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) { }
    androidx.compose.runtime.LaunchedEffect(Unit) {
        if (android.os.Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            ask.launch(android.Manifest.permission.POST_NOTIFICATIONS)
        }
        StoreService.start(context)
    }
}

/** A project file becomes a new project; a workflow bundle becomes drafts. Nothing is written until the person says so. */
@Composable
private fun Incoming(vm: Vm) {
    val file by vm.incoming.collectAsState()
    var report by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf<String?>(null) }
    val f = file
    if (f != null) {
        if (f.first.endsWith(".zip", ignoreCase = true) || (f.second.size > 3 && f.second[0] == 'P'.code.toByte() && f.second[1] == 'K'.code.toByte())) {
            ImportProject(vm, f) { vm.clearIncoming() }
        } else {
            androidx.compose.runtime.LaunchedEffect(f) {
                vm.importWorkflows(f.first, f.second) { report = it }
                vm.clearIncoming()
            }
        }
    }
    report?.let {
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { report = null }, containerColor = P.c.panel,
            title = { Serif("Imported", 18.sp) }, text = { Dim(it, size = 14.sp) },
            confirmButton = { androidx.compose.material3.TextButton({ report = null }) { Body("OK", color = P.c.accent, weight = androidx.compose.ui.text.font.FontWeight.Bold) } },
        )
    }
}
