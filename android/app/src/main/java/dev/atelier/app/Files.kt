package dev.atelier.app

import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext

/* The phone's own file picker, both ways. Nothing is written or read without the person choosing where. */

/** Returns a function that asks where to save, then writes `bytes` there. */
@Composable
fun rememberSaveFile(vm: Vm): (String, ByteArray) -> Unit {
    val ctx = LocalContext.current
    var pending by remember { mutableStateOf<ByteArray?>(null) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri: Uri? ->
        val data = pending
        pending = null
        if (uri != null && data != null) {
            try { ctx.contentResolver.openOutputStream(uri)?.use { it.write(data) }; vm.tell("Saved") }
            catch (e: Exception) { vm.tell("Could not save it: ${e.message}") }
        }
    }
    return { name, bytes -> pending = bytes; launcher.launch(name) }
}

/** Returns a function that asks for a file, then hands over its name and contents. */
@Composable
fun rememberPickFile(vm: Vm, onPicked: (String, ByteArray) -> Unit): () -> Unit {
    val ctx = LocalContext.current
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
        if (uri != null) {
            try {
                val name = ctx.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                    if (c.moveToFirst()) c.getString(0) else null
                } ?: "file"
                val bytes = ctx.contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: ByteArray(0)
                onPicked(name, bytes)
            } catch (e: Exception) { vm.tell("Could not read it: ${e.message}") }
        }
    }
    return { launcher.launch(arrayOf("*/*")) }
}
