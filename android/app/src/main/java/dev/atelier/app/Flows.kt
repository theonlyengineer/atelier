package dev.atelier.app

import androidx.compose.foundation.clickable
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private fun dotFor(w: Workflow, p: Palette): Color = when {
    w.status == "disabled" -> p.faint
    w.status == "draft" -> p.accent
    w.health.state == "fragile" -> p.bad
    w.health.state == "degraded" -> p.warn
    else -> p.ok
}

private fun stateFor(w: Workflow): String = when {
    w.status == "draft" -> "Draft. Read it, then activate"
    w.status == "disabled" -> "Off"
    w.health.state == "fragile" -> "Matching on weak selectors"
    w.health.state == "degraded" -> "Working, matching on fallbacks"
    w.runs.lastAt != null -> "Healthy · ran ${ago(w.runs.lastAt)}"
    else -> "Healthy · not run yet"
}

@Composable
fun WorkflowsScreen(vm: Vm, f: Frame, open: String?, onOpen: (String?) -> Unit) {
    val picked = open?.let { n -> f.workflows.firstOrNull { it.name == n } }
    if (picked != null) { WorkflowPage(vm, picked) { onOpen(null) }; return }

    val p = P.c
    var filter by rememberSaveable { mutableStateOf("") }
    val shown = f.workflows.filter { filter.isBlank() || it.name.contains(filter.trim(), ignoreCase = true) }
    val groups = listOf(
        "Needs you" to shown.filter { it.needsYou },
        "Active" to shown.filter { it.status == "active" && !it.needsYou },
        "Off" to shown.filter { it.status == "disabled" },
    ).filter { it.second.isNotEmpty() }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        if (f.workflows.size > 3) Field(filter, { filter = it }, "Filter")
        if (groups.isEmpty()) AtCard { Dim("No workflows here. Record one with the browser extension.") }
        groups.forEach { (title, items) ->
            Stack(gap = 8.dp) {
                if (groups.size > 1) Section(title)
                AtCard(padding = 0.dp) {
                    Column {
                        items.forEachIndexed { i, w ->
                            Row(
                                Modifier.fillMaxWidth().clickable { onOpen(w.name) }.padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                val tone = if (w.status == "draft") p.accent else if (w.needsYou) p.warn else p.ok
                                val soft = if (w.status == "draft") p.accentSoft else if (w.needsYou) p.warnSoft else p.okSoft
                                Tile(w.name.take(1).uppercase(), soft, tone)
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Body(w.name, weight = FontWeight.SemiBold, maxLines = 1)
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Dot(dotFor(w, p), 8.dp); Dim(stateFor(w), maxLines = 1)
                                    }
                                }
                                if (w.status == "draft") Body("Review", color = p.accent, size = 12.sp, weight = FontWeight.Bold)
                            }
                            if (i < items.lastIndex) androidx.compose.material3.HorizontalDivider(color = p.line)
                        }
                    }
                }
            }
        }
        WorkflowTransfer(vm)
    }
}

@Composable
fun WorkflowPage(vm: Vm, w: Workflow, onBack: () -> Unit) {
    val p = P.c
    var editing by remember(w.name) { mutableStateOf(false) }
    var draft by remember(w.name) { mutableStateOf(w.description) }
    var confirmDelete by remember { mutableStateOf(false) }
    var removing by remember { mutableStateOf<Step?>(null) }
    var editingStep by remember(w.name) { mutableStateOf<String?>(null) }
    var pausing by remember(w.name) { mutableStateOf(false) }
    var pause by remember(w.name) { mutableStateOf("") }
    val tone = if (w.status == "draft") p.accent else if (w.needsYou) p.warn else p.ok
    val soft = if (w.status == "draft") p.accentSoft else if (w.needsYou) p.warnSoft else p.okSoft

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        TextButton(onBack) { Body("‹ Workflows", color = p.ink, weight = FontWeight.SemiBold) }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            Tile(w.name.take(1).uppercase(), soft, tone, 56.dp, 16.dp)
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Serif(w.name, 22.sp)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) { Dot(dotFor(w, p), 8.dp); Dim(stateFor(w)) }
            }
        }
        Row2 {
            when (w.status) {
                "draft" -> Btn("Activate", { vm.activate(w.name) }, Modifier.weight(1f), Kind.Primary)
                "disabled" -> Btn("Turn on", { vm.setStatus(w.name, "active") }, Modifier.weight(1f), Kind.Primary)
                else -> {
                    Btn("Test run", { vm.testRun(w.name) }, Modifier.weight(1f), Kind.Primary)
                    Btn("Disable", { vm.setStatus(w.name, "disabled") }, Modifier.weight(1f))
                }
            }
            Btn("Delete", { confirmDelete = true }, kind = Kind.Danger)
        }

        if (editing) {
            Stack(gap = 8.dp) {
                Field(draft, { draft = it }, "Description", singleLine = false, minLines = 3, autoFocus = true)
                Dim("Your agent reads this to decide when to use it.")
                Row2 {
                    Btn("Save", { vm.describe(w.name, draft.trim()) { editing = false } }, kind = Kind.Primary)
                    Btn("Cancel", { editing = false; draft = w.description })
                }
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Body(w.description.ifBlank { "Not described yet. A line here is how an agent decides whether this is the right workflow." }, color = if (w.description.isBlank()) p.faint else p.ink)
                TextButton({ editing = true }, contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp)) {
                    Body(if (w.description.isBlank()) "Add a description" else "Edit description", color = p.accent, weight = FontWeight.SemiBold)
                }
            }
        }

        if (w.status == "active" && (w.health.state == "fragile" || w.health.state == "degraded") && w.health.summary.isNotBlank()) {
            AtCard(fill = if (w.health.state == "fragile") p.badSoft else p.warnSoft, border = if (w.health.state == "fragile") p.bad else p.warn) {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Body(if (w.health.state == "fragile") "Fragile" else "Degrading", weight = FontWeight.Bold, color = if (w.health.state == "fragile") p.bad else p.warn, size = 13.sp)
                    Body(w.health.summary, size = 14.sp)
                }
            }
        }

        AtCard {
            Stack(gap = 12.dp) {
                Fact("Runs on", w.origins.joinToString(", ").ifEmpty { "Nothing" })
                Fact("Produces", if (w.produces == "none") "Nothing" else w.produces)
                if (pausing) {
                    Stack(gap = 8.dp) {
                        Dim("Pause between steps (seconds)", size = 12.sp)
                        Field(pause, { pause = it }, "Seconds", keyboard = androidx.compose.ui.text.input.KeyboardType.Decimal, autoFocus = true,
                            onDone = { vm.setStepDelay(w.name, pause.toDoubleOrNull() ?: 1.0) { pausing = false } })
                        Dim("A workflow settles between steps, and a second is the least it takes.", size = 12.sp)
                        Row2 {
                            Btn("Save", { vm.setStepDelay(w.name, pause.toDoubleOrNull() ?: 1.0) { pausing = false } }, Modifier.weight(1f), Kind.Primary)
                            Btn("Cancel", { pausing = false }, Modifier.weight(1f))
                        }
                    }
                } else Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.weight(1f)) { Fact("Pause between steps", "${w.stepDelayMs / 1000.0} s") }
                    TextButton({ pause = "${w.stepDelayMs / 1000.0}"; pausing = true }) { Body("Change", color = p.accent, weight = FontWeight.SemiBold, size = 13.sp) }
                }
                if (w.runs.total > 0) Fact("Runs", "${w.runs.ok} succeeded, ${w.runs.failed} failed")
            }
        }

        Stack(gap = 8.dp) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) { Serif("Steps", 17.sp); Dim("${w.stepList.size}") }
            if (w.stepList.isEmpty()) AtCard { Dim("This workflow has no steps.") }
            else AtCard(padding = 0.dp) {
                Column {
                    val byStep = w.health.steps.associateBy { it.stepId }
                    w.stepList.forEachIndexed { i, s ->
                        val h = byStep[s.id]
                        val bad = h?.state == "fragile"
                        val warn = h?.state == "degraded"
                        val hot = bad || warn
                        val (verb, rest) = sentence(s)
                        Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                                Tile("${i + 1}", if (bad) p.badSoft else if (warn) p.warnSoft else p.sunk, if (bad) p.bad else if (warn) p.warn else p.dim, 26.dp, 13.dp)
                                Column(Modifier.weight(1f)) {
                                    Body(verb, weight = FontWeight.SemiBold, size = 14.sp)
                                    if (rest.isNotBlank()) Dim(rest)
                                }
                                if (w.stepList.size > 1) TextButton({ removing = s }) { Body("Remove", color = p.dim, size = 13.sp) }
                            }
                            if (hot) Body(
                                h!!.detail.split(". ").first().trimEnd('.') + ". Repoint it from the popup.",
                                color = if (bad) p.bad else p.warn, size = 13.sp,
                            )
                            if (s.kind == "type" || s.kind == "select") StepValue(vm, w, s, editingStep == s.id, { editingStep = it })
                        }
                        if (i < w.stepList.lastIndex) androidx.compose.material3.HorizontalDivider(color = p.line)
                    }
                }
            }
        }
    }

    if (confirmDelete) Confirm("Delete \"${w.name}\"?", "Its run history goes too. Assets it already produced stay.", "Delete workflow", { confirmDelete = false }) {
        confirmDelete = false; vm.deleteWorkflow(w.name); onBack()
    }
    removing?.let { s ->
        Confirm("Remove this step?", "Its health goes with it. Re-recording is the only way to get it back.", "Remove step", { removing = null }) {
            removing = null; vm.removeStep(w.name, s.id)
        }
    }
}

@Composable
private fun Fact(label: String, value: String) = Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
    Dim(label, size = 12.sp); Body(value, size = 14.sp)
}

@Composable
fun Confirm(title: String, body: String, action: String, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    val p = P.c
    AlertDialog(
        onDismissRequest = onDismiss, containerColor = p.panel,
        title = { Serif(title, 18.sp) }, text = { Dim(body, size = 14.sp) },
        confirmButton = { TextButton(onConfirm) { Body(action, color = p.bad, weight = FontWeight.Bold) } },
        dismissButton = { TextButton(onDismiss) { Body("Cancel", color = p.dim) } },
    )
}

private val verbs = mapOf(
    "navigate" to "Open", "click" to "Click", "type" to "Type into", "select" to "Choose in", "check" to "Tick",
    "uncheck" to "Untick", "upload" to "Upload to", "key" to "Press", "scroll" to "Scroll to", "wait" to "Wait for",
    "capture" to "Capture", "manual" to "Hand over",
)

/** The step as a person would say it: what it does, then what it acts on. Mirrors the dashboard's wording. */
private fun sentence(s: Step): Pair<String, String> {
    var verb = verbs[s.kind] ?: s.kind
    val target = s.target ?: if (s.kind == "navigate") "the page" else ""
    if (s.kind == "type" && s.valueMode == "static" && s.sampleValue == "") verb = "Clear"
    if (s.kind == "wait") verb = if (s.note.indexOf("to go") > 0) "Wait until it goes away" else "Wait until it appears"
    val tail = if (s.kind == "capture") when {
        s.capture?.from == "placeholder" -> "its placeholder"
        s.capture?.`as` == "text" -> "its text"
        else -> "image or file"
    } else ""
    val line = listOf(verb, target).filter { it.isNotBlank() }.joinToString(" ")
    val rest = if (tail.isNotEmpty()) "($tail)" else ""
    // A step recorded before targets were named has only its note.
    return if (target.isBlank() && s.kind != "navigate" && s.note.isNotBlank()) s.note to rest else line to rest
}

/** What a type or select step types, and who decides it. Saved here, never re-performed: nobody checked a step nobody did. */
@Composable
private fun StepValue(vm: Vm, w: Workflow, s: Step, editing: Boolean, setEditing: (String?) -> Unit) {
    val p = P.c
    var mode by remember(s.id, editing) { mutableStateOf(s.valueMode ?: "static") }
    var sample by remember(s.id, editing) { mutableStateOf(s.sampleValue ?: "") }
    var input by remember(s.id, editing) { mutableStateOf(s.inputName ?: "") }
    if (!editing) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (s.valueMode == "dynamic") {
                Row(Modifier.clip(RoundedCornerShape(8.dp)).background(p.sunk).padding(horizontal = 10.dp, vertical = 8.dp)) {
                    Body("{{${s.inputName ?: ""}}} is filled in by the agent", mono = true, size = 13.sp)
                }
                if (!s.sampleValue.isNullOrEmpty()) Dim("Test runs type: ${s.sampleValue}", size = 12.sp)
            } else {
                Row(Modifier.clip(RoundedCornerShape(8.dp)).background(p.sunk).padding(horizontal = 10.dp, vertical = 8.dp)) {
                    when (s.sampleValue) {
                        null -> Dim("No value yet", size = 13.sp)
                        "" -> Dim("Empties the field", size = 13.sp)
                        else -> Body(s.sampleValue, size = 13.sp)
                    }
                }
            }
            TextButton({ setEditing(s.id) }, contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp)) {
                Body("Edit value", color = p.accent, weight = FontWeight.SemiBold, size = 13.sp)
            }
        }
        return
    }
    Stack(gap = 8.dp) {
        Row2 {
            Pill("Always this", mode == "static") { mode = "static" }
            Pill("The agent supplies it", mode == "dynamic") { mode = "dynamic" }
        }
        Field(sample, { sample = it }, if (mode == "dynamic") "What a test run types" else "Text to type", singleLine = false, minLines = 2, autoFocus = true)
        if (mode == "dynamic") Field(input, { input = it }, "The agent passes it as")
        else Dim("Never shown to the agent, and not one of the inputs.", size = 12.sp)
        Row2 {
            Btn("Save", { vm.setStepValue(w.name, s.id, mode, sample, input) { setEditing(null) } }, Modifier.weight(1f), Kind.Primary)
            Btn("Cancel", { setEditing(null) }, Modifier.weight(1f))
        }
    }
}
