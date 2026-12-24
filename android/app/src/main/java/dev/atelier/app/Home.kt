package dev.atelier.app

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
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
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AccountTree
import androidx.compose.material.icons.outlined.Apps
import androidx.compose.runtime.collectAsState
import androidx.compose.material.icons.outlined.Dashboard
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.QuestionAnswer
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Badge
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import kotlinx.coroutines.launch
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

enum class Tab(val label: String) { Overview("Overview"), Apps("Apps"), Workflows("Workflows"), Asks("Asks"), Assets("Assets"), Notices("Notifications"), Settings("Settings") }

@OptIn(ExperimentalMaterial3Api::class, androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
fun MainScreen(vm: Vm, ui: UiState, f: Frame) {
    val p = P.c
    var tab by rememberSaveable { mutableStateOf(Tab.Overview) }
    var openFlow by rememberSaveable { mutableStateOf<String?>(null) }
    var openAsk by rememberSaveable { mutableStateOf<String?>(null) }
    var openProject by rememberSaveable { mutableStateOf<String?>(null) }
    var openTicket by rememberSaveable { mutableStateOf<String?>(null) }
    var switcher by remember { mutableStateOf(false) }
    val snack = remember { SnackbarHostState() }
    LaunchedEffect(Unit) { vm.say.collect { snack.currentSnackbarData?.dismiss(); launch { snack.showSnackbar(it) } } }

    val shelf by Shelf.state.collectAsState()
    val wanted by Shelf.open.collectAsState()
    var openStore by rememberSaveable { mutableStateOf<String?>(null) }
    LaunchedEffect(wanted) { wanted?.let { tab = Tab.Apps; openTicket = null; openStore = it; Shelf.open.value = null } }
    val ticket by wantedTicket.collectAsState()
    LaunchedEffect(ticket) { ticket?.let { tab = Tab.Notices; openFlow = null; openAsk = null; openProject = null; openStore = null; openTicket = it; wantedTicket.value = null } }
    val unread = f.notifications.count { !it.read }
    val updates = shelf.apps.count { shelf.hasUpdate(it) }

    val open = f.asks.count { it.status == "open" }
    val needs = f.workflows.count { it.needsYou }

    BackHandler(enabled = openFlow != null || openAsk != null || openProject != null || openStore != null || openTicket != null || tab != Tab.Overview) {
        when {
            openTicket != null -> openTicket = null
            openStore != null -> openStore = null
            openFlow != null -> openFlow = null
            openAsk != null -> openAsk = null
            openProject != null -> openProject = null
            else -> tab = Tab.Overview
        }
    }

    // The keyboard covers the bottom bar and whatever is being typed into, so while it is up the bar goes
    // and the content shrinks to what is left.
    val imeUp = WindowInsets.isImeVisible
    Scaffold(
        containerColor = p.page,
        snackbarHost = { SnackbarHost(snack) },
        bottomBar = {
            if (!imeUp) NavigationBar(containerColor = p.panel, tonalElevation = 0.dp) {
                val icons = mapOf(
                    Tab.Overview to Icons.Outlined.Dashboard, Tab.Workflows to Icons.Outlined.AccountTree,
                    Tab.Asks to Icons.Outlined.QuestionAnswer, Tab.Assets to Icons.Outlined.Image, Tab.Apps to Icons.Outlined.Apps,
                )
                // Five places fit a bottom bar; Notifications, which are not one project's, and Settings are at the top.
                Tab.entries.filter { it != Tab.Settings && it != Tab.Notices }.forEach { t ->
                    val badge = when (t) { Tab.Asks -> open; Tab.Workflows -> needs; Tab.Apps -> updates; else -> 0 }
                    NavigationBarItem(
                        selected = tab == t,
                        onClick = { tab = t; openFlow = null; openAsk = null; openProject = null; openStore = null; openTicket = null },
                        icon = {
                            BadgedBox(badge = { if (badge > 0) Badge(containerColor = p.accent, contentColor = Color.White) { Text("$badge") } }) {
                                Icon(icons.getValue(t), t.label)
                            }
                        },
                        label = { Text(t.label, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, maxLines = 1) },
                        colors = NavigationBarItemDefaults.colors(
                            selectedIconColor = p.accent, selectedTextColor = p.accent, indicatorColor = p.accentSoft,
                            unselectedIconColor = p.dim, unselectedTextColor = p.dim,
                        ),
                    )
                }
            }
        },
    ) { inner ->
        Column(Modifier.fillMaxSize().padding(inner).consumeWindowInsets(inner).imePadding().statusBarsPadding()) {
            val detail = openFlow != null || openAsk != null || (tab == Tab.Settings && openProject != null) || (tab == Tab.Apps && openStore != null) || (tab == Tab.Notices && f.notifications.any { it.ticketId == openTicket })
            if (!detail) {
                Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 12.dp, top = 12.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Serif(tab.label, 24.sp, modifier = Modifier.weight(1f))
                    // Notifications come from every project, so there is none to choose.
                    if (tab != Tab.Notices) Row(
                        Modifier.clip(RoundedCornerShape(12.dp)).background(p.panel).clickable { switcher = true }
                            .padding(horizontal = 12.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp),
                    ) {
                        Dot(p.accent)
                        Body(f.activeProject?.name ?: "", size = 13.sp, weight = FontWeight.SemiBold, maxLines = 1)
                        Icon(Icons.Outlined.KeyboardArrowDown, null, Modifier.size(16.dp), tint = p.dim)
                    }
                    Box(Modifier.padding(start = 6.dp).size(44.dp).clip(RoundedCornerShape(12.dp)).clickable { tab = Tab.Notices; openTicket = null }, contentAlignment = Alignment.Center) {
                        BadgedBox(badge = { if (unread > 0) Badge(containerColor = p.accent, contentColor = Color.White) { Text(if (unread > 9) "9+" else "$unread") } }) {
                            Icon(Icons.Outlined.Notifications, if (unread > 0) "Notifications, $unread unread" else "Notifications", tint = if (tab == Tab.Notices) p.accent else p.dim)
                        }
                    }
                    Box(Modifier.size(44.dp).clip(RoundedCornerShape(12.dp)).clickable { tab = Tab.Settings; openProject = null }, contentAlignment = Alignment.Center) {
                        Icon(Icons.Outlined.Settings, "Settings", tint = if (tab == Tab.Settings) p.accent else p.dim)
                    }
                }
            }
            if (!ui.live) {
                Box(Modifier.fillMaxWidth().background(p.warnSoft).padding(horizontal = 16.dp, vertical = 8.dp)) {
                    Body("Reconnecting", color = p.warn, size = 13.sp, weight = FontWeight.SemiBold)
                }
            }
            Box(Modifier.weight(1f)) {
                when (tab) {
                    Tab.Overview -> OverviewScreen(vm, f, onFlows = { tab = Tab.Workflows }, onAssets = { tab = Tab.Assets }, onAsk = { tab = Tab.Asks; openAsk = it })
                    Tab.Apps -> AppsScreen(vm, openStore) { openStore = it }
                    Tab.Workflows -> WorkflowsScreen(vm, f, openFlow, { openFlow = it })
                    Tab.Asks -> AsksScreen(vm, f, openAsk, { openAsk = it })
                    Tab.Assets -> AssetsScreen(vm, f)
                    Tab.Notices -> NoticesScreen(vm, f, openTicket) { openTicket = it }
                    Tab.Settings -> SettingsScreen(vm, ui, f, openProject) { openProject = it }
                }
            }
        }
    }

    if (switcher) {
        ModalBottomSheet(onDismissRequest = { switcher = false }, containerColor = p.panel) {
            Column(Modifier.padding(horizontal = 16.dp).padding(bottom = 28.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Serif("Switch project", 18.sp)
                f.projects.forEach { pr ->
                    val here = pr.id == f.activeProject?.id
                    AtCard(onClick = { vm.switchProject(pr.id); switcher = false }, border = if (here) p.accent else p.line) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Body(pr.name, weight = FontWeight.SemiBold)
                                Dim("${pr.fullName} · ${pr.contents.workflows} workflows")
                            }
                            Chip(if (pr.role == "admin") "Admin" else "User")
                        }
                    }
                }
            }
        }
    }
}

/* ------------------------------------------------------------- overview */

@Composable
fun OverviewScreen(vm: Vm, f: Frame, onFlows: () -> Unit, onAssets: () -> Unit, onAsk: (String) -> Unit) {
    val p = P.c
    val days = f.runsByDay
    val ok = days.sumOf { it.ok }
    val failed = days.sumOf { it.failed }
    val blocked = f.jobs.count { it.status == "blocked" }
    val open = f.asks.filter { it.status == "open" }
    val parked = f.jobs.filter { it.status == "blocked" }
    val needs = f.workflows.count { it.needsYou }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Tilecard(Modifier.weight(1f), "Workflows", "${f.counts.workflows}", if (needs == 0) "all healthy" else "$needs need you", p.k1, p.k1Ink, onFlows)
            Tilecard(Modifier.weight(1f), "Assets", "${f.counts.assets}", "captured", p.k3, p.k3Ink, onAssets)
        }

        AtCard(padding = 16.dp) {
            Stack(gap = 14.dp) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Section("Runs", Modifier.weight(1f))
                    Legend(p.ok, "succeeded"); Box(Modifier.width(10.dp)); Legend(p.bad, "failed")
                }
                RunsChart(days)
            }
        }

        AtCard(padding = 16.dp) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(20.dp)) {
                Donut(ok, failed, blocked)
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Section("Outcomes")
                    val total = (ok + failed + blocked).coerceAtLeast(1)
                    Legend(p.ok, "Succeeded ${ok * 100 / total}%")
                    Legend(p.bad, "Failed ${failed * 100 / total}%")
                    Legend(p.warn, "Waiting on you ${blocked * 100 / total}%")
                }
            }
        }

        if (open.isNotEmpty() || parked.isNotEmpty()) {
            Stack(gap = 10.dp) {
                open.forEach { a ->
                    AtCard(onClick = { onAsk(a.id) }, border = p.accent) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            Column(Modifier.weight(1f)) {
                                Body(a.title, weight = FontWeight.SemiBold, size = 14.sp, maxLines = 2)
                                Dim("Claude Code is waiting for you")
                            }
                            Chip("Answer", p.accentSoft, p.accent)
                        }
                    }
                }
                parked.forEach { j ->
                    AtCard(border = p.warn) {
                        Stack(gap = 10.dp) {
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                Dot(p.warn)
                                Column {
                                    Body("${j.workflowName} is waiting", weight = FontWeight.SemiBold, size = 14.sp)
                                    Dim(j.blockedReason ?: "It stopped and needs a person.")
                                }
                            }
                            Row2 {
                                Btn("Resume", { vm.resume(j.id) }, Modifier.weight(1f), Kind.Primary)
                                Btn("Cancel", { vm.cancel(j.id) }, Modifier.weight(1f))
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Legend(c: Color, text: String) =
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) { Dot(c, 8.dp); Dim(text, size = 12.sp) }

@Composable
private fun Tilecard(modifier: Modifier, title: String, big: String, sub: String, bg: Color, ink: Color, onClick: () -> Unit) {
    Column(
        modifier.clip(RoundedCornerShape(10.dp)).background(bg).clickable(onClick = onClick).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Body(title, color = ink, size = 13.sp, weight = FontWeight.SemiBold)
        Serif(big, 40.sp, ink, modifier = Modifier.padding(top = 8.dp))
        Body(sub, color = ink.copy(alpha = .78f), size = 12.sp)
        Box(Modifier.padding(top = 10.dp).clip(RoundedCornerShape(99.dp)).background(ink.copy(alpha = .12f)).padding(horizontal = 11.dp, vertical = 5.dp)) {
            Body("Open ›", color = ink, size = 12.sp, weight = FontWeight.Bold)
        }
    }
}

@Composable
private fun RunsChart(days: List<Day>) {
    val p = P.c
    val max = (days.maxOfOrNull { it.ok + it.failed } ?: 0).coerceAtLeast(1)
    Canvas(Modifier.fillMaxWidth().height(90.dp)) {
        if (days.isEmpty()) return@Canvas
        val gap = 4.dp.toPx()
        val w = (size.width - gap * (days.size - 1)) / days.size
        days.forEachIndexed { i, d ->
            val x = i * (w + gap)
            val okH = size.height * d.ok / max
            val badH = size.height * d.failed / max
            drawRect(p.ok, Offset(x, size.height - okH), Size(w, okH))
            drawRect(p.bad, Offset(x, size.height - okH - badH), Size(w, badH))
            if (d.ok + d.failed == 0) drawRect(p.line, Offset(x, size.height - 2.dp.toPx()), Size(w, 2.dp.toPx()))
        }
    }
}

@Composable
private fun Donut(ok: Int, failed: Int, blocked: Int) {
    val p = P.c
    val total = (ok + failed + blocked).toFloat()
    val rate = if (ok + failed == 0) "–" else "${ok * 100 / (ok + failed)}%"
    Box(Modifier.size(96.dp), contentAlignment = Alignment.Center) {
        Canvas(Modifier.fillMaxSize()) {
            val stroke = Stroke(width = 16.dp.toPx(), cap = StrokeCap.Butt)
            val inset = 8.dp.toPx()
            val arc = Size(size.width - inset * 2, size.height - inset * 2)
            if (total == 0f) { drawArc(p.line, 0f, 360f, false, Offset(inset, inset), arc, style = stroke); return@Canvas }
            var start = -90f
            listOf(ok to p.ok, failed to p.bad, blocked to p.warn).forEach { (n, c) ->
                val sweep = 360f * n / total
                if (n > 0) drawArc(c, start, sweep, false, Offset(inset, inset), arc, style = stroke)
                start += sweep
            }
        }
        Serif(rate, 18.sp)
    }
}
