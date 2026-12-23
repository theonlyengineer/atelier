package dev.atelier.app

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** Sign in, make an account, or join by invite: full pages, as on the web, not a layer over anything. */
@Composable
fun GateScreen(vm: Vm, ui: UiState, gate: Gate) {
    var name by rememberSaveable { mutableStateOf("") }
    var email by rememberSaveable { mutableStateOf("") }
    var pass by rememberSaveable { mutableStateOf("") }
    var link by rememberSaveable { mutableStateOf("") }
    var mailed by rememberSaveable { mutableStateOf(false) }
    var local by rememberSaveable { mutableStateOf("") }
    val shown = local.ifEmpty { ui.error }
    // These were opened from the sign-in page, so Back returns to it rather than leaving the app.
    BackHandler(gate == Gate.Signup || gate == Gate.Invite || gate == Gate.Forgot) { vm.showGate(Gate.Login) }

    Column(
        Modifier.fillMaxSize().statusBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Spacer(Modifier.height(24.dp))
        Brand()
        AtCard(padding = 20.dp) {
            Stack(gap = 14.dp) {
                when (gate) {
                    Gate.Login -> {
                        Serif("Sign in", 20.sp)
                        if (ui.inviteProject.isNotEmpty()) Dim("Sign in, then you will join ${ui.inviteProject}.", size = 14.sp)
                        Field(email, { email = it; local = "" }, "Email", keyboard = KeyboardType.Email)
                        Field(pass, { pass = it; local = "" }, "Password", password = true, onDone = { if (!ui.busy && email.isNotBlank() && pass.isNotEmpty()) vm.login(email.trim(), pass) })
                        if (shown.isNotEmpty()) Body(shown, color = P.c.bad, size = 13.sp)
                        Btn("Sign in", { vm.login(email.trim(), pass) }, Modifier.fillMaxWidth(), Kind.Primary, !ui.busy && email.isNotBlank() && pass.isNotEmpty())
                        Btn("Continue with Google", { vm.google() }, Modifier.fillMaxWidth(), enabled = !ui.busy)
                        TextButton({ mailed = false; vm.showGate(Gate.Forgot); local = "" }) { Body("Forgot your password?", color = P.c.accent, size = 14.sp) }
                        // Holding an invite, the way to a new account is the invite's own page, one step back.
                        if (ui.inviteProject.isEmpty()) Btn("Create an account", { vm.showGate(Gate.Signup); local = "" }, Modifier.fillMaxWidth())
                        Btn("I have an invite link", { vm.showGate(Gate.Invite); local = "" }, Modifier.fillMaxWidth())
                    }
                    Gate.Signup -> {
                        val ready = !ui.busy && name.isNotBlank() && email.isNotBlank() && pass.isNotEmpty()
                        val go = { vm.signup(name.trim(), email.trim(), pass) }
                        Serif("Create an account", 20.sp)
                        Field(name, { name = it }, "Your name")
                        Field(email, { email = it }, "Email", keyboard = KeyboardType.Email)
                        Field(pass, { pass = it }, "Password", password = true, onDone = { if (ready) go() })
                        if (shown.isNotEmpty()) Body(shown, color = P.c.bad, size = 13.sp)
                        Btn("Create account", go, Modifier.fillMaxWidth(), Kind.Primary, ready)
                        Btn("Continue with Google", { vm.google() }, Modifier.fillMaxWidth(), enabled = !ui.busy)
                        Btn("I already have an account", { vm.showGate(Gate.Login) }, Modifier.fillMaxWidth())
                    }
                    Gate.Forgot -> {
                        val ready = !ui.busy && email.isNotBlank()
                        val go = { vm.forgot(email.trim()) { mailed = true } }
                        if (mailed) {
                            Serif("Check your email", 20.sp)
                            Dim("If ${email.trim()} has an account, a link is on its way. It works for an hour.", size = 14.sp)
                        } else {
                            Serif("Reset your password", 20.sp)
                            Field(email, { email = it }, "Email", keyboard = KeyboardType.Email, onDone = { if (ready) go() })
                            if (shown.isNotEmpty()) Body(shown, color = P.c.bad, size = 13.sp)
                            Btn("Email me a link", go, Modifier.fillMaxWidth(), Kind.Primary, ready)
                        }
                        Btn("Back to sign in", { vm.showGate(Gate.Login) }, Modifier.fillMaxWidth())
                    }
                    Gate.Setup -> {
                        Serif("Create your account", 20.sp)
                        Dim("This is the first account on this Atelier. It becomes admin of every project already here.", size = 14.sp)
                        Field(name, { name = it }, "Your name")
                        Field(email, { email = it }, "Email", keyboard = KeyboardType.Email)
                        Field(pass, { pass = it }, "Password", password = true)
                        if (shown.isNotEmpty()) Body(shown, color = P.c.bad, size = 13.sp)
                        Btn("Create account", { vm.setup(name.trim(), email.trim(), pass) }, Modifier.fillMaxWidth(), Kind.Primary, !ui.busy && name.isNotBlank() && email.isNotBlank() && pass.isNotEmpty())
                    }
                    Gate.Invite -> {
                        if (ui.inviteProject.isEmpty()) {
                            Serif("Join with an invite", 20.sp)
                            Dim("Paste the link an admin sent you.", size = 14.sp)
                            Field(link, { link = it }, "Invite link", keyboard = KeyboardType.Uri)
                            if (shown.isNotEmpty()) Body(shown, color = P.c.bad, size = 13.sp)
                            Btn("Continue", { vm.lookUpInvite(link) }, Modifier.fillMaxWidth(), Kind.Primary, !ui.busy && link.isNotBlank())
                        } else {
                            Serif("Join ${ui.inviteProject}", 20.sp)
                            Dim("You are invited as ${if (ui.inviteRole == "admin") "an admin" else "a user"}. Make an account to join.", size = 14.sp)
                            Field(name, { name = it }, "Your name")
                            Field(email, { email = it }, "Email", keyboard = KeyboardType.Email)
                            Field(pass, { pass = it }, "Password", password = true)
                            if (shown.isNotEmpty()) Body(shown, color = P.c.bad, size = 13.sp)
                            Btn("Create account and join", { vm.join(name.trim(), email.trim(), pass) }, Modifier.fillMaxWidth(), Kind.Primary, !ui.busy && name.isNotBlank() && email.isNotBlank() && pass.isNotEmpty())
                        }
                        if (ui.inviteProject.isNotEmpty()) Btn("I already have an account", { vm.signInToJoin() }, Modifier.fillMaxWidth())
                        Btn("Back to sign in", { vm.showGate(Gate.Login) }, Modifier.fillMaxWidth())
                    }
                }
            }
        }
    }
}

/** A person who belongs to no project sees only a way to make one. */
@Composable
fun NoProjectScreen(vm: Vm, me: Me?) {
    // No bar for messages here, so what happened is said in the card.
    var said by androidx.compose.runtime.remember { mutableStateOf("") }
    androidx.compose.runtime.LaunchedEffect(Unit) { vm.say.collect { said = it } }
    var name by rememberSaveable { mutableStateOf("") }
    var link by rememberSaveable { mutableStateOf("") }
    Column(Modifier.fillMaxSize().statusBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Spacer(Modifier.height(24.dp))
        Brand()
        AtCard(padding = 20.dp) {
            Stack(gap = 14.dp) {
                if (me?.verified == false) {
                    // The next frame after the link is opened brings the ordinary screen.
                    Serif("Confirm your email", 20.sp)
                    Dim("We sent a link to ${me.email}. Open it to continue.", size = 14.sp)
                    Btn("Send it again", { vm.act("auth.sendVerification", kotlinx.serialization.json.buildJsonObject { }, "Sent") }, Modifier.fillMaxWidth(), Kind.Primary)
                } else {
                    Serif("You are not in a project", 20.sp)
                    Dim("Make one, or paste the invite link an admin sent you.", size = 14.sp)
                    Field(name, { name = it }, "Project name")
                    Btn("Create project", { vm.createProject(name.trim()) }, Modifier.fillMaxWidth(), Kind.Primary, name.isNotBlank())
                }
                Field(link, { link = it }, "Invite link", keyboard = KeyboardType.Uri)
                Btn("Join", { vm.joinWithLink(link) { link = "" } }, Modifier.fillMaxWidth(), enabled = link.isNotBlank())
                if (said.isNotEmpty()) Dim(said, size = 14.sp)
                Btn("Sign out", { vm.signOut() }, Modifier.fillMaxWidth())
            }
        }
    }
}
