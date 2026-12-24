package dev.atelier.app

import kotlinx.serialization.Serializable

/* The shapes the daemon streams on /events. Only what the app draws is declared; the rest is ignored. */

@Serializable data class Me(val id: String = "", val email: String = "", val name: String = "", val verified: Boolean = true)

@Serializable data class ProjectRef(val id: String = "", val name: String = "", val note: String = "")

@Serializable data class Contents(val workflows: Int = 0, val jobs: Int = 0, val assets: Int = 0, val drafts: Int = 0, val assetBytes: Long = 0, val finishedRuns: Int = 0)

@Serializable data class ProjectCard(
    val id: String = "", val name: String = "", val slug: String = "", val owner: String = "", val note: String = "", val role: String = "user",
    val contents: Contents = Contents(),
) {
    /** Owner and name, which is what tells two projects called the same apart. */
    val fullName get() = if (owner.isBlank()) slug else "$owner/$slug"
}

@Serializable data class Ask(
    val id: String = "", val projectId: String = "", val project: String = "", val kind: String = "question",
    val title: String = "", val detail: String = "", val options: List<String> = emptyList(),
    val status: String = "open", val answer: String? = null, val createdAt: String = "", val expiresAt: String = "",
)

/** What an agent told this person about a ticket they filed. */
@Serializable data class Notice(
    val id: String = "", val projectId: String = "", val project: String = "", val ticketId: String = "", val ref: String = "",
    val title: String = "", val message: String = "", val by: String = "", val createdAt: String = "", val read: Boolean = false,
)

@Serializable data class TicketEvent(val by: String = "", val byKind: String = "", val body: String = "", val to: String? = null, val at: String = "")

@Serializable data class Ticket(
    val ref: String = "", val title: String = "", val description: String = "", val status: String = "", val reporter: String = "",
    val createdAt: String = "", val canComment: Boolean = false, val events: List<TicketEvent> = emptyList(),
)

@Serializable data class Job(
    val id: String = "", val workflowName: String = "", val status: String = "", val stepIndex: Int = 0,
    val stepCount: Int = 0, val blockedReason: String? = null, val error: String? = null, val isTest: Boolean = false,
    val createdAt: String = "",
)

@Serializable data class Capture(val `as`: String? = null, val from: String? = null)

@Serializable data class Step(
    val id: String = "", val kind: String = "", val note: String = "", val target: String? = null,
    val valueMode: String? = null, val sampleValue: String? = null, val inputName: String? = null,
    val capture: Capture? = null, val matchedOn: String? = null,
)

@Serializable data class StepHealth(val stepId: String = "", val state: String = "ok", val detail: String = "")

@Serializable data class Health(val state: String = "ok", val summary: String = "", val steps: List<StepHealth> = emptyList())

@Serializable data class Member(val id: String = "", val email: String = "", val name: String = "", val role: String = "user")

@Serializable data class Invite(val id: String = "", val role: String = "user", val expiresAt: String = "", val createdBy: String = "")

@Serializable data class Runs(val total: Int = 0, val ok: Int = 0, val failed: Int = 0, val lastAt: String? = null)

@Serializable data class Workflow(
    val name: String = "", val description: String = "", val status: String = "draft", val produces: String = "none",
    val origins: List<String> = emptyList(), val steps: Int = 0, val stepDelayMs: Long = 1000,
    val stepList: List<Step> = emptyList(), val health: Health = Health(), val runs: Runs = Runs(),
)

@Serializable data class Asset(
    val id: String = "", val mime: String = "", val bytes: Long = 0, val workflowName: String? = null,
    val prompt: String? = null, val description: String? = null, val tags: List<String> = emptyList(),
    val createdAt: String = "",
)

@Serializable data class Tag(val name: String = "", val count: Int = 0)

@Serializable data class Day(val day: String = "", val ok: Int = 0, val failed: Int = 0)

@Serializable data class Counts(val workflows: Int = 0, val disabled: Int = 0, val drafts: Int = 0, val assets: Int = 0, val jobs: Int = 0)

@Serializable data class Extension(val version: String = "")

@Serializable data class Browser(val label: String? = null, val version: String? = null, val explore: Boolean = false)

@Serializable data class Exploring(val tabs: Int = 0)

@Serializable data class Frame(
    val version: String = "", val noProject: Boolean = false, val me: Me? = null, val role: String? = null,
    val asks: List<Ask> = emptyList(), val notifications: List<Notice> = emptyList(), val accounts: Boolean = false, val projects: List<ProjectCard> = emptyList(),
    val activeProject: ProjectRef? = null, val jobs: List<Job> = emptyList(), val recent: List<Job> = emptyList(),
    val workflows: List<Workflow> = emptyList(), val assets: List<Asset> = emptyList(),
    val tags: List<Tag> = emptyList(), val runsByDay: List<Day> = emptyList(), val counts: Counts = Counts(), val extension: Extension = Extension(), val browsers: List<Browser> = emptyList(), val exploring: Exploring? = null,
)

/** A workflow is shown as "needs you" when a person has to act: a draft, or one matching on weaker selectors. */
val Workflow.needsYou: Boolean get() = status == "draft" || (status == "active" && (health.state == "degraded" || health.state == "fragile"))

val Asset.kind: String
    get() = when {
        mime.startsWith("image/") -> "IMAGE"
        mime.startsWith("video/") -> "VIDEO"
        mime.startsWith("audio/") -> "AUDIO"
        mime == "application/pdf" -> "PDF"
        mime.contains("csv") -> "CSV"
        mime.startsWith("text/") || mime.contains("json") -> "TEXT"
        else -> "FILE"
    }
