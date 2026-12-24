package dev.atelier.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

@Composable
fun SettingsScreen(vm: Vm, ui: UiState, f: Frame, openProject: String?, onProject: (String?) -> Unit) {
    val p = P.c
    val managed = openProject?.let { id -> f.projects.firstOrNull { it.id == id && it.role == "admin" } }
    if (managed != null) { ProjectScreen(vm, ui, managed) { onProject(null) }; return }
    var joining by remember { mutableStateOf(false) }
    var inviteLink by remember { mutableStateOf("") }
    var importing by remember { mutableStateOf<Pair<String, ByteArray>?>(null) }
    val pickProject = rememberPickFile(vm) { name, bytes -> importing = name to bytes }
    var making by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }
    var changing by remember { mutableStateOf<String?>(null) }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(18.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Tile((f.me?.name ?: "?").take(1).uppercase(), p.accentSoft, p.accent, 48.dp, 24.dp)
            Column { Body(f.me?.name ?: "", weight = FontWeight.SemiBold); Dim(f.me?.email ?: "") }
        }

        Stack(gap = 8.dp) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Section("Projects", Modifier.weight(1f))
                TextButton({ pickProject() }) { Body("Import", color = p.accent, weight = FontWeight.SemiBold, size = 13.sp) }
                TextButton({ making = true }) { Body("New project", color = p.accent, weight = FontWeight.SemiBold, size = 13.sp) }
            }
            f.projects.forEach { pr ->
                val here = pr.id == f.activeProject?.id
                AtCard(onClick = { vm.switchProject(pr.id) }, border = if (here) p.accent else p.line) {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Body(pr.name, Modifier.weight(1f), weight = FontWeight.SemiBold, maxLines = 1)
                            if (here) Chip("On screen", p.accentSoft, p.accent)
                            Chip(if (pr.role == "admin") "Admin" else "User")
                        }
                        Dim(pr.fullName, size = 12.sp)
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Dim("${pr.contents.workflows} workflows · ${pr.contents.assets} assets · ${pr.contents.jobs} runs", Modifier.weight(1f), size = 12.sp)
                            if (pr.role == "admin") TextButton({ onProject(pr.id) }) { Body("Manage", color = p.accent, size = 13.sp, weight = FontWeight.SemiBold) }
                        }
                    }
                }
            }
        }

        Btn("Join a project with an invite link", { inviteLink = ""; joining = true }, Modifier.fillMaxWidth())

        ConnectCard(vm, ui, f)

        Stack(gap = 8.dp) {
            Section("Appearance")
            AtCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Body("Light theme", Modifier.weight(1f), weight = FontWeight.SemiBold)
                    Switch(!ui.dark, { vm.setDark(!it) }, colors = SwitchDefaults.colors(checkedTrackColor = p.ok, checkedThumbColor = Color.White))
                }
            }
        }

        Stack(gap = 8.dp) {
            Section("Account")
            if (f.me?.verified == false) Btn("Send the confirmation email", { vm.act("auth.sendVerification", buildJsonObject { }, "Sent to ${f.me.email}") }, Modifier.fillMaxWidth(), Kind.Primary)
            Row2 {
                Btn("Change password", { changing = "password" }, Modifier.weight(1f))
                Btn("Change email", { changing = "email" }, Modifier.weight(1f))
            }
        }

        Btn("Sign out", { vm.signOut() }, Modifier.fillMaxWidth(), Kind.Danger)
        Dim("Atelier for Android ${BuildConfig.VERSION_NAME}", size = 12.sp)
    }

    if (joining) AlertDialog(
        onDismissRequest = { joining = false }, containerColor = p.panel,
        title = { Serif("Join a project", 18.sp) },
        text = { Field(inviteLink, { inviteLink = it }, "Invite link", keyboard = androidx.compose.ui.text.input.KeyboardType.Uri, autoFocus = true, onDone = { if (inviteLink.isNotBlank()) vm.joinWithLink(inviteLink) { joining = false } }) },
        confirmButton = { TextButton({ vm.joinWithLink(inviteLink) { joining = false } }, enabled = inviteLink.isNotBlank()) { Body("Join", color = p.accent, weight = FontWeight.Bold) } },
        dismissButton = { TextButton({ joining = false }) { Body("Cancel", color = p.dim) } },
    )
    changing?.let { ChangeAccount(vm, it) { changing = null } }
    importing?.let { ImportProject(vm, it) { importing = null } }
    if (making) AlertDialog(
        onDismissRequest = { making = false }, containerColor = p.panel,
        title = { Serif("New project", 18.sp) },
        text = { Field(name, { name = it }, "Project name", autoFocus = true, onDone = { if (name.isNotBlank()) { vm.createProject(name.trim()); making = false; name = "" } }) },
        confirmButton = { TextButton({ vm.createProject(name.trim()); making = false; name = "" }, enabled = name.isNotBlank()) { Body("Create", color = p.accent, weight = FontWeight.Bold) } },
        dismissButton = { TextButton({ making = false }) { Body("Cancel", color = p.dim) } },
    )
}

/** A new password, or a new address, which changes only once the link sent to it is opened. */
@Composable
private fun ChangeAccount(vm: Vm, what: String, close: () -> Unit) {
    val p = P.c
    val email = what == "email"
    var now by remember { mutableStateOf("") }
    var next by remember { mutableStateOf("") }
    var error by remember { mutableStateOf("") }
    val ready = now.isNotEmpty() && next.isNotBlank()
    // Closed only when the daemon said yes, so a wrong password leaves what was typed.
    val go = {
        if (email) vm.actIn("auth.changeEmail", buildJsonObject { put("email", next.trim()); put("password", now) }, "Open the link sent to ${next.trim()}", { error = it }) { close() }
        else vm.actIn("auth.changePassword", buildJsonObject { put("current", now); put("password", next) }, "Password changed", { error = it }) { close() }
    }
    AlertDialog(
        onDismissRequest = close, containerColor = p.panel,
        title = { Serif(if (email) "Change email" else "Change password", 18.sp) },
        text = {
            Stack(gap = 10.dp) {
                Field(now, { now = it }, if (email) "Password" else "Current password", password = true, autoFocus = true)
                if (email) Field(next, { next = it }, "New email", keyboard = androidx.compose.ui.text.input.KeyboardType.Email, onDone = { if (ready) go() })
                else Field(next, { next = it }, "New password", password = true, onDone = { if (ready) go() })
                if (error.isNotEmpty()) Body(error, color = p.bad, size = 13.sp)
            }
        },
        confirmButton = { TextButton({ go() }, enabled = ready) { Body(if (email) "Send the link" else "Change", color = p.accent, weight = FontWeight.Bold) } },
        dismissButton = { TextButton(close) { Body("Cancel", color = p.dim) } },
    )
}
