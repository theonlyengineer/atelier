package dev.atelier.app

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.FileProvider
import java.io.File

/* Hand a thing to the rest of the phone: the clipboard, the share sheet, another app that can open a file. */

fun copyText(ctx: Context, label: String, text: String) {
    val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    cm.setPrimaryClip(ClipData.newPlainText(label, text))
}

fun shareText(ctx: Context, title: String, text: String) {
    val send = Intent(Intent.ACTION_SEND).apply { type = "text/plain"; putExtra(Intent.EXTRA_TEXT, text); putExtra(Intent.EXTRA_SUBJECT, title) }
    ctx.startActivity(Intent.createChooser(send, title).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
}

/** A file in the app's cache that another app may read for as long as it needs, and no longer. */
fun cacheFile(ctx: Context, name: String, bytes: ByteArray): Uri {
    val dir = File(ctx.cacheDir, "shared").apply { mkdirs() }
    // Anything older than a day is somebody's finished business; the cache must not grow with every look.
    dir.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 86_400_000 }?.forEach { it.delete() }
    val f = File(dir, name.replace(Regex("[^A-Za-z0-9._-]"), "_"))
    f.writeBytes(bytes)
    return FileProvider.getUriForFile(ctx, "${ctx.packageName}.files", f)
}

fun openFile(ctx: Context, uri: Uri, mime: String) {
    val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    try { ctx.startActivity(view) } catch (_: Exception) { shareFile(ctx, uri, mime) }
}

fun shareFile(ctx: Context, uri: Uri, mime: String) {
    val send = Intent(Intent.ACTION_SEND).apply { type = mime; putExtra(Intent.EXTRA_STREAM, uri); addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION) }
    ctx.startActivity(Intent.createChooser(send, "Share").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
}

fun extensionFor(mime: String): String = when {
    mime.startsWith("image/png") -> "png"; mime.startsWith("image/jpeg") -> "jpg"; mime.startsWith("image/webp") -> "webp"
    mime.startsWith("image/gif") -> "gif"; mime == "application/pdf" -> "pdf"; mime == "text/csv" -> "csv"
    mime.startsWith("video/mp4") -> "mp4"; mime.startsWith("video/webm") -> "webm"; mime.startsWith("audio/") -> "mp3"
    mime.startsWith("text/") -> "txt"; mime == "application/json" -> "json"; else -> "bin"
}
