package dev.atelier.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put

/** The ticket somebody asked to see, by tapping a notification. */
val wantedTicket = MutableStateFlow<String?>(null)

/** What agents said about tickets this person filed, in any of their projects. One opens the conversation on its ticket. */
@Composable
fun NoticesScreen(vm: Vm, f: Frame, open: String?, onOpen: (String?) -> Unit) {
    val p = P.c
    val about = open?.let { id -> f.notifications.firstOrNull { it.ticketId == id } }
    if (about != null) { TicketTalk(vm, f, about) { onOpen(null) }; return }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (f.notifications.isEmpty()) AtCard { Dim("No notifications. When an agent has a question or news about a ticket you filed, it shows up here.", size = 14.sp) }
        if (f.notifications.any { !it.read }) {
            TextButton({ vm.act("notifications.seen") }, Modifier.align(Alignment.End)) { Body("Mark all as read", color = p.accent, size = 13.sp, weight = FontWeight.SemiBold) }
        }
        f.notifications.forEach { n ->
            AtCard(onClick = { onOpen(n.ticketId) }, border = if (n.read) p.line else p.accent) {
                Stack(gap = 5.dp) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                        if (!n.read) Dot(p.accent, 8.dp)
                        Body(n.title, Modifier.weight(1f), weight = if (n.read) FontWeight.Medium else FontWeight.Bold, maxLines = 1)
                        Dim(ago(n.createdAt), size = 12.sp)
                    }
                    Body(n.message, size = 14.sp, maxLines = 4)
                    Dim("${n.ref} · ${n.project}", size = 12.sp, maxLines = 1)
                }
            }
        }
    }
}

/** What was filed, what has been said about it since, and a place to answer. */
@Composable
private fun TicketTalk(vm: Vm, f: Frame, about: Notice, onBack: () -> Unit) {
    val p = P.c
    var ticket by remember(about.ticketId) { mutableStateOf<Ticket?>(null) }
    var text by rememberSaveable(about.ticketId) { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var again by remember { mutableIntStateOf(0) }
    val said = f.notifications.filter { it.ticketId == about.ticketId }
    val scroll = rememberScrollState()

    // Read again whenever something more was said, and what was said is read once it is on screen.
    LaunchedEffect(about.ticketId, said.size, again) {
        vm.run { api ->
            ticket = json.decodeFromJsonElement<Ticket>(api.post("tickets.get", buildJsonObject { put("projectId", about.projectId); put("id", about.ticketId) }))
            if (said.any { !it.read }) api.post("notifications.seen", buildJsonObject { put("ticketId", about.ticketId) })
        }
    }
    LaunchedEffect(ticket?.events?.size, scroll.maxValue) { if (ticket != null) scroll.animateScrollTo(scroll.maxValue) }

    // By the ticket's own id: a number alone would be looked up in whatever project is on screen.
    fun send() {
        if (text.isBlank() || sending) return
        sending = true
        vm.actIn("tickets.comment", buildJsonObject { put("projectId", about.projectId); put("id", about.ticketId); put("body", text.trim()) }, "", { vm.tell(it); sending = false }) {
            text = ""; sending = false; again++
        }
    }

    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp).padding(bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        TextButton(onBack) { Body("‹ Notifications", color = p.ink, weight = FontWeight.SemiBold) }
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Serif(ticket?.title ?: about.title, 22.sp)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ticket?.let { Chip(it.status) }
                Dim("${about.ref} · ${about.project}", maxLines = 1)
            }
            val t = ticket
            if (t == null) Said(about.by, about.createdAt, about.message, agent = true)
            else {
                // The title of one with none written is its first line, so it is not said twice.
                if (t.description.isNotBlank() && t.description.trim() != t.title) Said(t.reporter, t.createdAt, t.description, agent = false)
                t.events.forEach { e ->
                    if (e.to != null) Dim("${e.by} moved it to ${e.to} · ${ago(e.at)}", size = 12.sp)
                    if (e.body.isNotBlank()) Said(e.by, e.at, e.body, agent = e.byKind == "agent")
                }
            }
        }
        if (ticket?.canComment == true) {
            Field(text, { text = it }, "Reply", onDone = { send() })
            Btn("Send", { send() }, Modifier.fillMaxWidth(), Kind.Primary, text.isNotBlank() && !sending)
        }
    }
}

@Composable
private fun Said(by: String, at: String, text: String, agent: Boolean) {
    val p = P.c
    AtCard(Modifier.fillMaxWidth(), fill = if (agent) p.accentSoft else p.panel) {
        Stack(gap = 5.dp) {
            Row {
                Body(by, Modifier.weight(1f), size = 13.sp, weight = FontWeight.SemiBold, maxLines = 1)
                Dim(ago(at), size = 12.sp)
            }
            SelectionContainer { Body(text, size = 14.sp) }
        }
    }
}
