package dev.atelier.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

/**
 * What agents are asking this person. A permission prompt carries the tool call it wants to make; allowing
 * it lets that one call run. If nobody answers in time the daemon hands it back to the terminal, so a
 * prompt past its time is shown as over rather than offered.
 */
@Composable
fun AsksScreen(vm: Vm, f: Frame, open: String?, onOpen: (String?) -> Unit) {
    val p = P.c
    val picked = open?.let { id -> f.asks.firstOrNull { it.id == id } }
    var now by remember { mutableLongStateOf(0L) }
    LaunchedEffect(Unit) { while (true) { now = System.currentTimeMillis(); delay(1000) } }

    if (picked != null) { AskPage(vm, picked, now) { onOpen(null) }; return }

    val live = f.asks.filter { it.status == "open" && secondsLeft(it.expiresAt) > 0 }
    val done = f.asks.filter { it !in live }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        if (live.isEmpty()) AtCard { Dim("Nothing is waiting for you. Agents show up here when they need an answer.", size = 14.sp) }
        if (live.isNotEmpty()) {
            Section("Waiting for you · ${live.size}", color = p.accent)
            live.forEach { a ->
                AtCard(onClick = { onOpen(a.id) }) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Tile(if (a.kind == "permission") "!" else "?", p.accentSoft, p.accent, 38.dp, 11.dp)
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Body(a.title, weight = FontWeight.SemiBold, maxLines = 2)
                            Dim("${a.project} · Claude Code", maxLines = 1)
                        }
                        if (a.kind == "permission") Body(clock(secondsLeft(a.expiresAt).coerceAtLeast(0)), color = p.accent, size = 12.sp, weight = FontWeight.Bold, mono = true)
                    }
                }
            }
        }
        if (done.isNotEmpty()) {
            Section("Earlier")
            AtCard(padding = 0.dp) {
                Column {
                    done.take(30).forEachIndexed { i, a ->
                        Row(
                            Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Column(Modifier.weight(1f)) { Body(a.title, size = 14.sp, weight = FontWeight.SemiBold, maxLines = 1); Dim(a.project) }
                            val (text, color) = outcome(a)
                            Body(text, color = color, size = 12.sp, weight = FontWeight.Bold)
                        }
                        if (i < minOf(done.size, 30) - 1) androidx.compose.material3.HorizontalDivider(color = p.line)
                    }
                }
            }
        }
    }
}

@Composable
private fun outcome(a: Ask): Pair<String, androidx.compose.ui.graphics.Color> {
    val p = P.c
    return when {
        a.status == "answered" && a.answer == "allow" -> "Allowed" to p.ok
        a.status == "answered" && a.answer == "deny" -> "Denied" to p.bad
        a.status == "answered" -> (a.answer ?: "Answered") to p.ok
        else -> "Timed out" to p.dim
    }
}

@Composable
fun AskPage(vm: Vm, a: Ask, now: Long, onBack: () -> Unit) {
    val p = P.c
    var text by remember(a.id) { mutableStateOf("") }
    val left = secondsLeft(a.expiresAt)
    val over = a.status == "open" && left <= 0 && a.kind == "permission"
    val open = a.status == "open" && !over

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        TextButton(onBack) { Body("‹ Asks", color = p.ink, weight = FontWeight.SemiBold) }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Chip(if (a.kind == "permission") "Permission" else "Question", p.accentSoft, p.accent)
            Dim("${a.project} · Claude Code")
        }
        Serif(a.title, 24.sp)
        if (a.detail.isNotBlank()) AtCard(fill = p.sunk) { Body(a.detail, mono = true, size = 13.sp) }

        if (open) {
            if (a.kind == "permission") {
                Dim("Falls back to the terminal in ${clock(left.coerceAtLeast(0))}")
                Row2 {
                    Btn("Deny", { vm.answer(a.id, "deny"); onBack() }, Modifier.weight(1f), Kind.Danger)
                    Btn("Allow", { vm.answer(a.id, "allow"); onBack() }, Modifier.weight(1f), Kind.Primary)
                }
                Dim("Allow lets this one call run. If nobody answers in time, Claude Code asks in the terminal instead.", size = 12.sp)
            } else {
                a.options.forEach { o -> Btn(o, { vm.answer(a.id, o); onBack() }, Modifier.fillMaxWidth()) }
                Field(text, { text = it }, "Or type your own answer", onDone = { if (text.isNotBlank()) { vm.answer(a.id, text.trim()); onBack() } })
                Btn("Send", { vm.answer(a.id, text.trim()); onBack() }, Modifier.fillMaxWidth(), Kind.Primary, text.isNotBlank())
            }
        } else if (over || a.status == "expired") {
            AtCard { Column { Body("Timed out", weight = FontWeight.SemiBold); Dim("Nobody answered in time, so Claude Code is asking in the terminal. There is nothing to approve here any more.") } }
        } else {
            AtCard(fill = p.okSoft, border = p.ok) {
                Column {
                    Body(if (a.answer == "deny") "You denied this" else if (a.answer == "allow") "You allowed this" else "You answered", color = p.ok, weight = FontWeight.SemiBold)
                    Body(if (a.answer == "allow") "The call ran." else if (a.answer == "deny") "The call did not run." else a.answer ?: "")
                }
            }
        }
    }
}
