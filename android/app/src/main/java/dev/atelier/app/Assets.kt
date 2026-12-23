package dev.atelier.app

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

private fun tintFor(kind: String, p: Palette): Pair<Color, Color> = when (kind) {
    "CSV" -> p.okSoft to p.ok
    "PDF" -> p.badSoft to p.bad
    "VIDEO", "AUDIO" -> p.warnSoft to p.warn
    "IMAGE" -> p.sunk to p.dim
    else -> p.sunk to p.dim
}

@Composable
fun AssetsScreen(vm: Vm, f: Frame) {
    val p = P.c
    var type by rememberSaveable { mutableStateOf("all") }
    var tag by rememberSaveable { mutableStateOf("") }
    var viewing by rememberSaveable { mutableStateOf<String?>(null) }
    var managing by remember { mutableStateOf(false) }
    val tags = f.tags.map { it.name }.sortedBy { it.lowercase() }
    val shown = f.assets.filter { a ->
        (type == "all" || (type == "img" && a.kind == "IMAGE") || (type == "doc" && a.kind in listOf("PDF", "CSV", "TEXT")) || (type == "vid" && a.kind in listOf("VIDEO", "AUDIO"))) &&
            (tag.isEmpty() || tag in a.tags)
    }

    LazyVerticalGrid(
        GridCells.Fixed(2), Modifier.fillMaxSize().padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(span = { GridItemSpan(2) }) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(listOf("all" to "All", "img" to "Images", "doc" to "Documents", "vid" to "Video")) { (k, l) -> Pill(l, type == k) { type = k } }
                }
                if (tags.isNotEmpty()) LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(tags) { t -> Pill("#$t", tag == t) { tag = if (tag == t) "" else t } }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.weight(1f)) { Dim("${shown.size} ${if (shown.size == 1) "asset" else "assets"}") }
                    if (tags.isNotEmpty()) TextButton({ managing = true }) { Body("Manage tags", color = p.accent, size = 13.sp, weight = FontWeight.SemiBold) }
                }
            }
        }
        if (shown.isEmpty()) item(span = { GridItemSpan(2) }) { AtCard { Dim("Nothing matches. Clear a filter, or run a workflow that produces something.") } }
        items(shown, key = { it.id }) { a ->
            val (bg, ink) = tintFor(a.kind, p)
            Column(Modifier.clip(RoundedCornerShape(10.dp)).background(p.panel).clickable { viewing = a.id }) {
                Box(Modifier.fillMaxWidth().aspectRatio(1.25f).background(bg), contentAlignment = Alignment.Center) {
                    if (a.kind == "IMAGE") Thumb(vm, a.id, 480, Modifier.fillMaxSize(), ContentScale.Crop)
                    else Body(a.kind, color = ink, size = 13.sp, weight = FontWeight.Bold)
                }
                Column(Modifier.padding(10.dp, 8.dp, 10.dp, 10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Body(a.description ?: a.prompt ?: a.workflowName ?: "Asset", size = 13.sp, weight = FontWeight.SemiBold, maxLines = 2)
                    Dim("${bytesText(a.bytes)} · ${ago(a.createdAt)}", size = 12.sp)
                }
            }
        }
        item(span = { GridItemSpan(2) }) { Box(Modifier.height(12.dp)) }
    }

    if (managing) TagManager(vm, tags) { managing = false }
    f.assets.firstOrNull { it.id == viewing }?.let { AssetViewer(vm, it, tags) { viewing = null } }
}

@Composable
fun Thumb(vm: Vm, id: String, side: Int, modifier: Modifier, scale: ContentScale) {
    val bmp by produceState<ImageBitmap?>(null, id, side) { value = vm.thumb(id, side)?.asImageBitmap() }
    val b = bmp
    if (b != null) Image(b, null, modifier, contentScale = scale)
}

@Composable
fun AssetViewer(vm: Vm, a: Asset, known: List<String>, onClose: () -> Unit) {
    val p = P.c
    val ctx = androidx.compose.ui.platform.LocalContext.current
    var newTag by remember { mutableStateOf("") }
    var desc by remember(a.id) { mutableStateOf(a.description ?: "") }
    var confirm by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    // Text and CSV are shown as text, fetched when the viewer opens and capped: a log is not meant to be read whole on a phone.
    val preview by produceState<String?>(null, a.id) {
        if (a.kind == "TEXT" || a.kind == "CSV") value = try { vm.assetText(a.id, 64 * 1024) } catch (e: Exception) { "Could not load it: ${e.message}" }
    }
    Dialog(onClose, DialogProperties(usePlatformDefaultWidth = false)) {
        Column(Modifier.fillMaxSize().background(p.page).statusBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Serif(a.kind, 14.sp, p.dim, modifier = Modifier.weight(1f))
                TextButton(onClose) { Body("Close", color = p.ink, weight = FontWeight.SemiBold) }
            }
            if (a.kind == "IMAGE") {
                Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(p.sunk)) {
                    Thumb(vm, a.id, 1600, Modifier.fillMaxWidth(), ContentScale.FillWidth)
                }
            } else if (a.kind == "TEXT" || a.kind == "CSV") {
                AtCard(fill = p.sunk) { Body(preview ?: "Loading", mono = true, size = 12.sp) }
            } else {
                AtCard { Dim("${a.kind} · ${a.mime}. Open it in an app that can show it, or share it.") }
            }
            Row2 {
                Btn(if (busy) "Preparing" else "Open", { busy = true; vm.run { api -> try { val u = cacheFile(ctx, fileName(a), api.bytes("/asset/${a.id}")); openFile(ctx, u, a.mime) } finally { busy = false } } }, Modifier.weight(1f), enabled = !busy)
                Btn("Share", { busy = true; vm.run { api -> try { val u = cacheFile(ctx, fileName(a), api.bytes("/asset/${a.id}")); shareFile(ctx, u, a.mime) } finally { busy = false } } }, Modifier.weight(1f), enabled = !busy)
            }
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Dim("${a.workflowName ?: "No workflow"} · ${bytesText(a.bytes)} · ${ago(a.createdAt)}")
                if (!a.prompt.isNullOrBlank()) Dim("Prompt: ${a.prompt}", size = 12.sp)
            }
            Section("Description")
            Field(desc, { desc = it }, "What this is", singleLine = false, minLines = 2)
            Btn("Save description", { vm.describeAsset(a.id, desc.trim()) }, Modifier.fillMaxWidth(), enabled = desc.trim() != (a.description ?: ""))
            Section("Tags")
            if (a.tags.isEmpty()) Dim("No tags yet.")
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(a.tags) { t -> Pill("#$t  \u00d7", false) { vm.tag(listOf(a.id), remove = t) } }
            }
            val suggest = known.filter { it !in a.tags }.take(6)
            if (suggest.isNotEmpty()) LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(suggest) { t -> Pill("+ $t", false) { vm.tag(listOf(a.id), add = t) } }
            }
            Row2 {
                Box(Modifier.weight(1f)) { Field(newTag, { newTag = it }, "Add a tag", onDone = { if (newTag.isNotBlank()) { vm.tag(listOf(a.id), add = newTag.trim().lowercase()); newTag = "" } }) }
                Btn("Add", { vm.tag(listOf(a.id), add = newTag.trim().lowercase()); newTag = "" }, kind = Kind.Primary, enabled = newTag.isNotBlank())
            }
            Btn("Delete asset", { confirm = true }, Modifier.fillMaxWidth(), Kind.Danger)
        }
    }
    if (confirm) Confirm("Delete this asset?", "It is removed from the project for good.", "Delete asset", { confirm = false }) {
        confirm = false; vm.deleteAssets(listOf(a.id)); onClose()
    }
}

/** Tags live in the project's list until somebody deletes them, whether or not an asset wears one. */
@Composable
fun TagManager(vm: Vm, tags: List<String>, onClose: () -> Unit) {
    val p = P.c
    var removing by remember { mutableStateOf<String?>(null) }
    androidx.compose.material3.AlertDialog(
        onDismissRequest = onClose, containerColor = p.panel,
        title = { Serif("Tags", 18.sp) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                if (tags.isEmpty()) Dim("No tags yet. Add one from an asset.")
                tags.forEach { t ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Body("#$t", Modifier.weight(1f), size = 15.sp)
                        TextButton({ removing = t }) { Body("Delete", color = p.bad, size = 13.sp, weight = FontWeight.SemiBold) }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClose) { Body("Done", color = p.accent, weight = FontWeight.Bold) } },
    )
    removing?.let { t ->
        Confirm("Delete #$t?", "It comes off every asset that has it. The assets stay.", "Delete tag", { removing = null }) { vm.deleteTag(t); removing = null }
    }
}

/** A name a person can recognise in a chooser: what it is, then enough of the id to tell two apart. */
private fun fileName(a: Asset): String =
    "${(a.description ?: a.workflowName ?: "asset").take(40)}-${a.id.take(6)}.${extensionFor(a.mime)}"
