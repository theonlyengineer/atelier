package dev.atelier.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/**
 * One project's settings: its name, note, people, invites, token and export. This is the admin's page and the only
 * line between the two roles; the server refuses every call here from anyone else, so hiding it is only courtesy.
 */
@Composable
fun ProjectScreen(vm: Vm, ui: UiState, pr: ProjectCard, onBack: () -> Unit) {
    val p = P.c
    val ctx = LocalContext.current
    var members by remember { mutableStateOf<List<Member>?>(null) }
    var inviteTo by remember { mutableStateOf("") }
    var invites by remember { mutableStateOf<List<Invite>>(emptyList()) }
    var reload by remember { mutableIntStateOf(0) }
    var role by remember { mutableStateOf("user") }
    var link by remember { mutableStateOf<String?>(null) }
    var renaming by remember { mutableStateOf(false) }
    var renameTo by remember(pr.id) { mutableStateOf(pr.name) }
    var editNote by remember(pr.id) { mutableStateOf(false) }
    var note by remember(pr.id) { mutableStateOf(pr.note) }
    var removing by remember { mutableStateOf<Member?>(null) }
    var rotate by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    var exporting by remember { mutableStateOf(false) }
    val empty = pr.contents.workflows == 0 && pr.contents.jobs == 0 && pr.contents.assets == 0

    LaunchedEffect(pr.id, reload) {
        vm.run { api ->
            val body = buildJsonObject { put("projectId", pr.id) }
            val m = api.post("members.list", body).jsonObject["members"]?.jsonArray ?: return@run
            members = m.map { json.decodeFromJsonElement(Member.serializer(), it) }
            val i = api.post("invites.list", body).jsonObject["invites"]?.jsonArray ?: return@run
            invites = i.map { json.decodeFromJsonElement(Invite.serializer(), it) }
        }
    }
    val save = rememberSaveFile(vm)

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(18.dp)) {
        TextButton(onBack) { Body("‹ Settings", color = p.ink, weight = FontWeight.SemiBold) }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(Modifier.weight(1f)) { Serif(pr.name, 24.sp) }
            Chip("Admin", p.accentSoft, p.accent)
        }
        Row2 {
            Btn("Rename", { renameTo = pr.name; renaming = true }, Modifier.weight(1f))
            Btn("Export", { exporting = true }, Modifier.weight(1f))
        }

        Stack(gap = 8.dp) {
            Section("Note")
            if (editNote) {
                Field(note, { note = it }, "What this project is for", singleLine = false, minLines = 2, autoFocus = true)
                Row2 {
                    Btn("Save", { vm.setNote(pr.id, note.trim()); editNote = false }, Modifier.weight(1f), Kind.Primary)
                    Btn("Cancel", { note = pr.note; editNote = false }, Modifier.weight(1f))
                }
            } else {
                Body(pr.note.ifBlank { "No note." }, color = if (pr.note.isBlank()) p.faint else p.ink)
                TextButton({ editNote = true }, contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp)) {
                    Body(if (pr.note.isBlank()) "Add a note" else "Edit note", color = p.accent, weight = FontWeight.SemiBold, size = 14.sp)
                }
            }
        }

        Stack(gap = 8.dp) {
            Section("People")
            val list = members
            if (list == null) Dim("Loading")
            else AtCard(padding = 0.dp) {
                Column {
                    list.forEachIndexed { i, m ->
                        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                Tile(m.name.take(1).uppercase().ifEmpty { "?" }, p.sunk, p.dim, 36.dp, 18.dp)
                                Column(Modifier.weight(1f)) {
                                    Body(m.name + if (m.id == ui.frame?.me?.id) " (you)" else "", weight = FontWeight.SemiBold, size = 14.sp, maxLines = 1)
                                    Dim(m.email, size = 12.sp, maxLines = 1)
                                }
                                TextButton({ removing = m }) { Body("Remove", color = p.bad, size = 13.sp) }
                            }
                            Row2 {
                                Pill("Admin", m.role == "admin") { if (m.role != "admin") vm.act("members.setRole", buildJsonObject { put("projectId", pr.id); put("accountId", m.id); put("role", "admin") }, "Role changed") { reload++ } else Unit }
                                Pill("User", m.role == "user") { if (m.role != "user") vm.act("members.setRole", buildJsonObject { put("projectId", pr.id); put("accountId", m.id); put("role", "user") }, "Role changed") { reload++ } else Unit }
                            }
                        }
                        if (i < list.lastIndex) androidx.compose.material3.HorizontalDivider(color = p.line)
                    }
                }
            }
        }

        Stack(gap = 8.dp) {
            Section("Invites")
            Dim("A link, once. It adds whoever opens it with the role you pick, and expires in seven days.", size = 12.sp)
            if (invites.isNotEmpty()) AtCard(padding = 0.dp) {
                Column {
                    invites.forEachIndexed { i, inv ->
                        Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Body(if (inv.role == "admin") "Admin invite" else "User invite", size = 14.sp, weight = FontWeight.SemiBold)
                                Dim("by ${inv.createdBy} · expires ${inv.expiresAt.take(10)}", size = 12.sp)
                            }
                            TextButton({ vm.act("invites.revoke", buildJsonObject { put("projectId", pr.id); put("id", inv.id) }, "Revoked") { reload++ } }) { Body("Revoke", color = p.bad, size = 13.sp) }
                        }
                        if (i < invites.lastIndex) androidx.compose.material3.HorizontalDivider(color = p.line)
                    }
                }
            }
            Row2 {
                Pill("User", role == "user") { role = "user" }
                Pill("Admin", role == "admin") { role = "admin" }
            }
            Field(inviteTo, { inviteTo = it }, "Email", keyboard = androidx.compose.ui.text.input.KeyboardType.Email)
            Btn("Send invite", {
                val to = inviteTo.trim()
                vm.act("invites.create", buildJsonObject { put("projectId", pr.id); put("role", role); put("email", to) }, "Invite sent to $to") { inviteTo = ""; reload++ }
            }, Modifier.fillMaxWidth(), Kind.Primary, inviteTo.isNotBlank())
            Btn("Create invite link", {
                vm.run { api ->
                    val r = api.post("invites.create", buildJsonObject { put("projectId", pr.id); put("role", role) }).jsonObject
                    link = vm.origin() + "/?invite=" + (r["token"]?.jsonPrimitive?.contentOrNull ?: "")
                    reload++
                }
            }, Modifier.fillMaxWidth())
        }

        Stack(gap = 8.dp) {
            Section("Access")
            Btn("Issue a new agent token", { rotate = true }, Modifier.fillMaxWidth())
            Dim("Every connection file carrying the old token stops working. This is the only way to revoke one.", size = 12.sp)
            if (empty && pr.id == ui.frame?.activeProject?.id) Dim("This is the project on screen. Switch to another one to delete it.", size = 12.sp)
            else if (empty) Btn("Delete project", { deleting = true }, Modifier.fillMaxWidth(), Kind.Danger)
            else Dim("A project can be deleted once it holds no workflows, runs or assets.", size = 12.sp)
        }
    }

    if (renaming) AlertDialog(
        onDismissRequest = { renaming = false }, containerColor = p.panel,
        title = { Serif("Rename this project", 18.sp) },
        text = { Field(renameTo, { renameTo = it }, "Name", autoFocus = true, onDone = { if (renameTo.isNotBlank()) { vm.renameProject(pr.id, renameTo.trim()); renaming = false } }) },
        confirmButton = { TextButton({ vm.renameProject(pr.id, renameTo.trim()); renaming = false }, enabled = renameTo.isNotBlank()) { Body("Rename", color = p.accent, weight = FontWeight.Bold) } },
        dismissButton = { TextButton({ renaming = false }) { Body("Cancel", color = p.dim) } },
    )
    removing?.let { m ->
        Confirm("Remove ${m.name}?", "They lose access to this project's workflows, runs and assets straight away. Their account stays, and they can be invited again.", "Remove", { removing = null }) {
            removing = null
            vm.act("members.remove", buildJsonObject { put("projectId", pr.id); put("accountId", m.id) }, "Removed") { reload++ }
        }
    }
    if (rotate) Confirm("Issue a new token?", "Every .mcp.json carrying the old one stops working immediately, and every agent using it loses access until it is given the new file.", "Issue a new token", { rotate = false }) {
        rotate = false; vm.act("projects.rotateToken", buildJsonObject { put("id", pr.id) }, "New token issued")
    }
    if (deleting) Confirm("Delete ${pr.name}?", "It is empty, so nothing is lost. Its token stops working.", "Delete it", { deleting = false }) {
        deleting = false; vm.deleteProject(pr.id) { onBack() }
    }
    link?.let { url ->
        AlertDialog(
            onDismissRequest = { link = null }, containerColor = p.panel,
            title = { Serif("Invite link", 18.sp) },
            text = {
                Stack(gap = 10.dp) {
                    Dim("Shown once. Send it to the person; it is spent the moment they join.", size = 13.sp)
                    AtCard(fill = p.sunk) { Body(url, mono = true, size = 12.sp) }
                    Row2 {
                        Btn("Copy", { copyText(ctx, "Invite link", url); vm.tell("Copied") }, Modifier.weight(1f))
                        Btn("Share", { shareText(ctx, "Atelier invite", url) }, Modifier.weight(1f), Kind.Primary)
                    }
                }
            },
            confirmButton = { TextButton({ link = null }) { Body("Done", color = p.accent, weight = FontWeight.Bold) } },
        )
    }
    if (exporting) ExportProject(vm, pr, { exporting = false }, save)
}

@Composable
private fun CheckRow(label: String, detail: String, on: Boolean, enabled: Boolean, set: (Boolean) -> Unit) {
    val p = P.c
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Checkbox(on, { set(it) }, enabled = enabled, colors = CheckboxDefaults.colors(checkedColor = p.accent, uncheckedColor = p.dim, checkmarkColor = androidx.compose.ui.graphics.Color.White))
        Column(Modifier.weight(1f)) { Body(label, size = 14.sp, color = if (enabled) p.ink else p.faint); Dim(detail, size = 12.sp) }
    }
}

/** What leaves with a project is chosen here: the file never holds the token, the profile, or what was typed into a run. */
@Composable
private fun ExportProject(vm: Vm, pr: ProjectCard, onClose: () -> Unit, save: (String, ByteArray) -> Unit) {
    val p = P.c
    var wf by remember { mutableStateOf(pr.contents.workflows > 0) }
    var assets by remember { mutableStateOf(pr.contents.assets > 0) }
    var stats by remember { mutableStateOf(pr.contents.finishedRuns > 0) }
    var values by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() }, containerColor = p.panel,
        title = { Serif("Export ${pr.name}", 18.sp) },
        text = {
            Column {
                CheckRow("Workflows", "${pr.contents.workflows}", wf, pr.contents.workflows > 0) { wf = it; if (!it) { stats = false; values = false } }
                CheckRow("Assets", "${pr.contents.assets} · ${bytesText(pr.contents.assetBytes)}", assets, pr.contents.assets > 0) { assets = it }
                CheckRow("Run history", "${pr.contents.finishedRuns} runs, with their workflows", stats, pr.contents.finishedRuns > 0 && wf) { stats = it }
                CheckRow("Include typed text", "What was typed while recording. API keys end up here.", values, wf) { values = it }
            }
        },
        confirmButton = {
            TextButton({
                busy = true
                vm.run { api ->
                    try {
                        fun q(b: Boolean) = if (b) "1" else "0"
                        val bytes = api.bytes("/project.zip?project=${pr.id}&workflows=${q(wf)}&assets=${q(assets)}&stats=${q(stats)}&values=${q(wf && values)}")
                        save("atelier-${pr.slug.ifEmpty { "project" }}.zip", bytes)
                        onClose()
                    } finally { busy = false }
                }
            }, enabled = !busy && (wf || assets)) { Body(if (busy) "Preparing" else "Export", color = p.accent, weight = FontWeight.Bold) }
        },
        dismissButton = { TextButton(onClose, enabled = !busy) { Body("Cancel", color = p.dim) } },
    )
}

/** A project file coming in: read it, say what is in it, then ask. It always becomes a new project, never over an old one. */
@Composable
fun ImportProject(vm: Vm, file: Pair<String, ByteArray>, onClose: () -> Unit) {
    val p = P.c
    var info by remember { mutableStateOf<JsonObject?>(null) }
    var name by remember { mutableStateOf("") }
    var wf by remember { mutableStateOf(true) }
    var assets by remember { mutableStateOf(true) }
    var stats by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(file) {
        vm.run { api ->
            val r = try { api.upload("/project-import?mode=inspect", file.second) } catch (e: Exception) { vm.tell("Could not read that file: ${e.message}"); onClose(); return@run }
            val pack = r["pack"]?.jsonObject ?: return@run
            info = pack
            name = pack["suggestedName"]?.jsonPrimitive?.contentOrNull ?: ""
        }
    }
    val pack = info
    val counts = pack?.get("counts")?.jsonObject
    val inc = pack?.get("includes")?.jsonObject
    fun n(k: String) = counts?.get(k)?.jsonPrimitive?.int ?: 0
    fun has(k: String) = inc?.get(k)?.jsonPrimitive?.boolean ?: false
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() }, containerColor = p.panel,
        title = { Serif("Import project", 18.sp) },
        text = {
            if (pack == null) Dim("Reading ${file.first}")
            else Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Dim("${file.first} · ${bytesText(file.second.size.toLong())}", size = 12.sp)
                Field(name, { name = it }, "Project name")
                CheckRow("Workflows", if (has("workflows") && n("workflows") > 0) "${n("workflows")}" else "Not in this file", wf, has("workflows") && n("workflows") > 0) { wf = it; if (!it) stats = false }
                CheckRow("Assets", if (has("assets") && n("assets") > 0) "${n("assets")}" else "Not in this file", assets, has("assets") && n("assets") > 0) { assets = it }
                CheckRow("Run history", if (has("stats") && n("runs") > 0) "${n("runs")} runs" else "Not in this file", stats, has("stats") && n("runs") > 0 && wf) { stats = it }
                if (wf) Dim("Workflows arrive as drafts" + (if (pack["includesRecordedValues"]?.jsonPrimitive?.boolean == true) ", with the text typed while recording." else ", without the text typed while recording."), size = 12.sp)
                pack["notes"]?.jsonArray?.forEach { Dim(it.jsonPrimitive.content, size = 12.sp) }
            }
        },
        confirmButton = {
            TextButton({
                busy = true
                vm.run { api ->
                    try {
                        fun q(b: Boolean) = if (b) "1" else "0"
                        val enc = java.net.URLEncoder.encode(name.trim(), "UTF-8")
                        val r = api.upload("/project-import?mode=import&workflows=${q(wf)}&assets=${q(assets)}&stats=${q(stats && wf)}&name=$enc", file.second)
                        vm.tell("Imported ${r["project"]?.jsonObject?.get("name")?.jsonPrimitive?.contentOrNull ?: "the project"}. Switch to it from the project menu.")
                        onClose()
                    } finally { busy = false }
                }
            }, enabled = pack != null && !busy && name.isNotBlank() && (wf || assets)) { Body(if (busy) "Importing" else "Import", color = p.accent, weight = FontWeight.Bold) }
        },
        dismissButton = { TextButton(onClose, enabled = !busy) { Body("Cancel", color = p.dim) } },
    )
}

/**
 * How an agent or a browser gets to this project. A member's, not an admin's: copying the connection file is
 * something every person in a project may do. The file is built by the daemon from the address this app uses.
 */
@Composable
fun ConnectCard(vm: Vm, ui: UiState, f: Frame) {
    val p = P.c
    val ctx = LocalContext.current
    var busy by remember { mutableStateOf(false) }
    fun fetch(path: String, then: (String) -> Unit) {
        busy = true
        vm.run { api -> try { then(api.text(path)) } finally { busy = false } }
    }
    Stack(gap = 8.dp) {
        Section("Connect")
        AtCard {
            Stack(gap = 10.dp) {
                Body("Claude Code and other agents", weight = FontWeight.SemiBold)
                Dim("The connection file carries your own token, so what an agent asks reaches you.", size = 12.sp)
                Row2 {
                    Btn("Copy .mcp.json", { fetch("/mcp.json") { copyText(ctx, ".mcp.json", it); vm.tell("Copied. Keep it out of git.") } }, Modifier.weight(1f), enabled = !busy)
                    Btn("Share", { fetch("/mcp.json") { shareText(ctx, ".mcp.json", it) } }, Modifier.weight(1f), enabled = !busy)
                }
                Row2 {
                    Btn("Copy hook settings", { fetch("/claude-hook.json") { copyText(ctx, "claude-hook.json", it); vm.tell("Copied") } }, Modifier.weight(1f), enabled = !busy)
                }
            }
        }
        AtCard {
            Stack(gap = 10.dp) {
                Body("Browser extension", weight = FontWeight.SemiBold)
                val bundled = f.extension.version
                val b = f.browsers
                when {
                    bundled.isEmpty() -> Dim("This daemon has no extension to hand out.", size = 12.sp)
                    b.isEmpty() -> Dim("Not connected. No browser yet: download it, then on the computer open chrome://extensions and Load unpacked.", size = 12.sp)
                    else -> {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) { Dot(p.ok, 8.dp); Body("Connected", size = 13.sp, weight = FontWeight.SemiBold, color = p.ok) }
                        Dim(b.joinToString { (it.label ?: "a browser") + (it.version?.let { v -> " (v$v)" } ?: "") } + ".", size = 12.sp)
                        if (b.any { it.version != bundled }) Body("Out of date: v$bundled is available. Download it, replace the folder, reload it.", color = p.warn, size = 12.sp)
                        val tabs = f.exploring?.tabs ?: 0
                        if (b.any { it.explore }) Dim("Exploring is on" + (if (tabs > 0) ", $tabs ${if (tabs == 1) "tab" else "tabs"} open." else "."), size = 12.sp)
                        else Dim("Exploring is off. Allow it in the extension popup to let an agent browse.", size = 12.sp)
                    }
                }
                Row2 {
                    Btn("Download", {
                        ctx.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(vm.origin() + "/extension.zip")).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
                    }, Modifier.weight(1f), enabled = bundled.isNotEmpty())
                    Btn("Copy chrome://extensions", { copyText(ctx, "address", "chrome://extensions"); vm.tell("Copied") }, Modifier.weight(1f))
                }
            }
        }
    }
}

/** Workflows leave as a file and come back as drafts, never over a workflow somebody relies on. */
@Composable
fun WorkflowTransfer(vm: Vm) {
    val p = P.c
    var asking by remember { mutableStateOf(false) }
    var values by remember { mutableStateOf(false) }
    var report by remember { mutableStateOf<String?>(null) }
    val save = rememberSaveFile(vm)
    val pick = rememberPickFile(vm) { name, bytes -> vm.importWorkflows(name, bytes) { report = it } }
    Row2 {
        Btn("Export", { asking = true }, Modifier.weight(1f))
        Btn("Import", pick, Modifier.weight(1f))
    }
    if (asking) AlertDialog(
        onDismissRequest = { asking = false }, containerColor = p.panel,
        title = { Serif("Export workflows", 18.sp) },
        text = { CheckRow("Include typed text", "What was typed while recording. An API key typed into a settings field is in there.", values, true) { values = it } },
        confirmButton = {
            TextButton({
                asking = false
                vm.run { api ->
                    val r = api.post("workflows.export", buildJsonObject { put("includeValues", values) }).jsonObject
                    val bundle = r["bundle"] ?: return@run
                    val day = java.time.LocalDate.now().toString()
                    save("atelier-workflows-$day${if (values) "-with-values" else ""}.json", bundle.toString().toByteArray())
                }
            }) { Body("Export", color = p.accent, weight = FontWeight.Bold) }
        },
        dismissButton = { TextButton({ asking = false }) { Body("Cancel", color = p.dim) } },
    )
    report?.let { AlertDialog(onDismissRequest = { report = null }, containerColor = p.panel, title = { Serif("Imported", 18.sp) }, text = { Dim(it, size = 14.sp) }, confirmButton = { TextButton({ report = null }) { Body("OK", color = p.accent, weight = FontWeight.Bold) } }) }
}
