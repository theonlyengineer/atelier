package dev.atelier.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
fun Brand() = Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
    Tile("A", P.c.accent, Color.White, 34.dp, 9.dp)
    Serif("Atelier", 22.sp)
}

/** The server did not answer when the app opened. The address is not the person's to change, so all there is to do is try again. */
@Composable
fun UnreachableScreen(vm: Vm, ui: UiState) {
    Column(Modifier.fillMaxSize().statusBarsPadding().padding(24.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Spacer(Modifier.height(24.dp))
        Brand()
        AtCard(padding = 20.dp) {
            Stack(gap = 14.dp) {
                Serif("Not connected", 20.sp)
                Dim(ui.error, size = 14.sp)
                Btn("Retry", { vm.boot() }, Modifier.fillMaxWidth(), Kind.Primary)
            }
        }
    }
}

@Composable
fun Booting() = Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
    CircularProgressIndicator(color = P.c.accent)
}
