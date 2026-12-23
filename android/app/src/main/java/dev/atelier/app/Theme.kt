package dev.atelier.app

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

/**
 * The web dashboard's palette, value for value: a warm near-black rather than a blue-grey, one coral
 * accent, and a green and an amber that hold their contrast against it. Type follows too: serif for
 * headings and big numbers, the system sans for everything else, monospace for tokens.
 */
data class Palette(
    val page: Color, val panel: Color, val sunk: Color, val ink: Color, val dim: Color, val faint: Color, val line: Color,
    val accent: Color, val accentSoft: Color, val ok: Color, val okSoft: Color, val warn: Color, val warnSoft: Color,
    val bad: Color, val badSoft: Color, val k1: Color, val k1Ink: Color, val k3: Color, val k3Ink: Color,
)

private val paper = Color(0xFFF7F2EA)
val DarkPalette = Palette(
    page = Color(0xFF14120F), panel = Color(0xFF1C1916), sunk = Color(0xFF211D19), ink = paper,
    dim = paper.copy(alpha = .72f), faint = paper.copy(alpha = .46f), line = paper.copy(alpha = .16f),
    accent = Color(0xFFFF6552), accentSoft = Color(0xFF3B1B16), ok = Color(0xFF6BC992), okSoft = Color(0xFF17301F),
    warn = Color(0xFFE0A64C), warnSoft = Color(0xFF332616), bad = Color(0xFFFF6552), badSoft = Color(0xFF3B1B16),
    k1 = Color(0xFF211D19), k1Ink = paper, k3 = Color(0xFF2E2822), k3Ink = paper,
)
val LightPalette = Palette(
    page = Color(0xFFFFFBF5), panel = Color.White, sunk = Color(0xFFF8F4EC), ink = Color.Black,
    dim = Color.Black.copy(alpha = .68f), faint = Color.Black.copy(alpha = .46f), line = Color.Black.copy(alpha = .14f),
    accent = Color(0xFFFE402E), accentSoft = Color(0xFFFFEBE7), ok = Color(0xFF256E45), okSoft = Color(0xFFE6F1E9),
    warn = Color(0xFF9A6410), warnSoft = Color(0xFFFBF0DE), bad = Color(0xFFFE402E), badSoft = Color(0xFFFFEBE7),
    k1 = Color(0xFFF8F4EC), k1Ink = Color(0xFF1A1A1A), k3 = Color(0xFF111111), k3Ink = Color(0xFFFFFBF5),
)

val LocalPalette = staticCompositionLocalOf { DarkPalette }

object P {
    val c: Palette @Composable get() = LocalPalette.current
}

@Composable
fun AtelierTheme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val p = if (dark) DarkPalette else LightPalette
    val scheme = (if (dark) darkColorScheme() else lightColorScheme()).copy(
        primary = p.accent, onPrimary = Color.White, background = p.page, onBackground = p.ink,
        surface = p.panel, onSurface = p.ink, surfaceVariant = p.sunk, onSurfaceVariant = p.dim,
        outline = p.line, error = p.bad,
    )
    CompositionLocalProvider(LocalPalette provides p) {
        MaterialTheme(colorScheme = scheme, content = content)
    }
}
