package dev.atelier.app

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.Duration
import java.time.Instant

/** Headings and big numbers, in the serif the dashboard uses for them. */
@Composable
fun Serif(text: String, size: TextUnit = 22.sp, color: Color = P.c.ink, weight: FontWeight = FontWeight.Bold, modifier: Modifier = Modifier) =
    Text(text, modifier, color = color, fontSize = size, fontWeight = weight, fontFamily = FontFamily.Serif, lineHeight = size * 1.2f)

@Composable
fun Body(
    text: String, modifier: Modifier = Modifier, color: Color = P.c.ink, size: TextUnit = 15.sp,
    weight: FontWeight = FontWeight.Normal, mono: Boolean = false, align: TextAlign? = null, maxLines: Int = Int.MAX_VALUE,
) = Text(
    text, modifier, color = color, fontSize = size, fontWeight = weight, textAlign = align, maxLines = maxLines,
    overflow = TextOverflow.Ellipsis, fontFamily = if (mono) FontFamily.Monospace else FontFamily.SansSerif, lineHeight = size * 1.4f,
)

@Composable
fun Dim(text: String, modifier: Modifier = Modifier, size: TextUnit = 13.sp, maxLines: Int = Int.MAX_VALUE) =
    Body(text, modifier, P.c.dim, size, maxLines = maxLines)

@Composable
fun Section(text: String, modifier: Modifier = Modifier, color: Color = P.c.dim) =
    Serif(text.uppercase(), 12.sp, color, FontWeight.Bold, modifier)

@Composable
fun AtCard(
    modifier: Modifier = Modifier, onClick: (() -> Unit)? = null, border: Color = P.c.line, fill: Color = P.c.panel,
    padding: Dp = 14.dp, content: @Composable () -> Unit,
) {
    val shape = RoundedCornerShape(10.dp)
    Box(
        modifier.fillMaxWidth().clip(shape).background(fill).border(1.dp, border, shape)
            .let { if (onClick != null) it.clickable(onClick = onClick) else it }.padding(padding),
    ) { content() }
}

enum class Kind { Primary, Outline, Danger }

@Composable
fun Btn(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, kind: Kind = Kind.Outline, enabled: Boolean = true) {
    val p = P.c
    val shape = RoundedCornerShape(9.dp)
    val pad = PaddingValues(horizontal = 16.dp)
    val min = Modifier.heightIn(min = 48.dp)
    when (kind) {
        Kind.Primary -> Button(
            onClick, modifier.then(min), enabled, shape,
            colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = Color.White, disabledContainerColor = p.line, disabledContentColor = p.faint),
            contentPadding = pad,
        ) { Text(text, fontWeight = FontWeight.SemiBold, fontSize = 15.sp) }
        else -> OutlinedButton(
            onClick, modifier.then(min), enabled, shape,
            border = BorderStroke(1.dp, if (kind == Kind.Danger) p.bad else p.line),
            colors = ButtonDefaults.outlinedButtonColors(contentColor = if (kind == Kind.Danger) p.bad else p.ink, disabledContentColor = p.faint),
            contentPadding = pad,
        ) { Text(text, fontWeight = FontWeight.SemiBold, fontSize = 15.sp) }
    }
}

@Composable
fun Pill(text: String, on: Boolean, onClick: () -> Unit) {
    val p = P.c
    Box(
        Modifier.heightIn(min = 44.dp).clip(RoundedCornerShape(22.dp))
            .background(if (on) p.ink else p.panel).border(1.dp, if (on) p.ink else p.line, RoundedCornerShape(22.dp))
            .clickable(onClick = onClick).padding(horizontal = 16.dp),
        contentAlignment = Alignment.Center,
    ) { Body(text, color = if (on) p.page else p.ink, size = 14.sp, weight = FontWeight.SemiBold) }
}

@Composable
fun Chip(text: String, bg: Color = P.c.sunk, fg: Color = P.c.dim) =
    Box(Modifier.clip(RoundedCornerShape(99.dp)).background(bg).padding(horizontal = 9.dp, vertical = 3.dp)) {
        Body(text, color = fg, size = 11.sp, weight = FontWeight.Bold, maxLines = 1)
    }

@Composable
fun Dot(color: Color, size: Dp = 9.dp) = Box(Modifier.size(size).clip(CircleShape).background(color))

@Composable
fun Tile(letter: String, bg: Color, ink: Color, size: Dp = 44.dp, radius: Dp = 13.dp) =
    Box(Modifier.size(size).clip(RoundedCornerShape(radius)).background(bg), contentAlignment = Alignment.Center) {
        Serif(letter, (size.value * .45f).sp, ink)
    }

@Composable
fun Field(
    value: String, onChange: (String) -> Unit, label: String, modifier: Modifier = Modifier, password: Boolean = false,
    keyboard: KeyboardType = KeyboardType.Text, singleLine: Boolean = true, minLines: Int = 1,
    // What the keyboard's own action key does. Left out, it closes the keyboard: a form's button can sit
    // below the fold with the keyboard up, so the key has to be able to finish the job.
    onDone: (() -> Unit)? = null,
    // For a field that appears because somebody asked to type into it.
    autoFocus: Boolean = false,
) {
    val p = P.c
    val focus = androidx.compose.runtime.remember { androidx.compose.ui.focus.FocusRequester() }
    if (autoFocus) androidx.compose.runtime.LaunchedEffect(Unit) { focus.requestFocus() }
    val kb = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
    // The cursor goes after what is already there: a field opened to change a value is not opened to type in front of it.
    var tf by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(androidx.compose.ui.text.input.TextFieldValue(value, androidx.compose.ui.text.TextRange(value.length))) }
    if (tf.text != value) tf = tf.copy(text = value, selection = androidx.compose.ui.text.TextRange(value.length))
    OutlinedTextField(
        tf, { tf = it; if (it.text != value) onChange(it.text) }, modifier.fillMaxWidth().then(if (autoFocus) Modifier.focusRequester(focus) else Modifier), label = { Text(label) }, singleLine = singleLine, minLines = minLines,
        visualTransformation = if (password) PasswordVisualTransformation() else VisualTransformation.None,
        keyboardOptions = KeyboardOptions(keyboardType = if (password) KeyboardType.Password else keyboard, imeAction = if (singleLine) androidx.compose.ui.text.input.ImeAction.Done else androidx.compose.ui.text.input.ImeAction.Default),
        keyboardActions = androidx.compose.foundation.text.KeyboardActions(onDone = { kb?.hide(); onDone?.invoke() }),
        shape = RoundedCornerShape(9.dp),
        colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = p.accent, unfocusedBorderColor = p.line, focusedLabelColor = p.accent, unfocusedLabelColor = p.dim,
            focusedTextColor = p.ink, unfocusedTextColor = p.ink, cursorColor = p.accent,
            focusedContainerColor = p.sunk, unfocusedContainerColor = p.sunk,
        ),
    )
}

@Composable
fun Row2(modifier: Modifier = Modifier, content: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit) =
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically, content = content)

@Composable
fun Stack(modifier: Modifier = Modifier, gap: Dp = 12.dp, content: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit) =
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(gap), content = content)

/** "3 minutes ago", from the daemon's ISO timestamps. A value that cannot be read is shown as nothing. */
fun ago(iso: String?): String {
    if (iso.isNullOrEmpty()) return ""
    return try {
        val d = Duration.between(Instant.parse(iso), Instant.now())
        when {
            d.seconds < 60 -> "just now"
            d.toMinutes() < 60 -> "${d.toMinutes()} min ago"
            d.toHours() < 24 -> "${d.toHours()} h ago"
            else -> "${d.toDays()} d ago"
        }
    } catch (_: Exception) { "" }
}

fun secondsLeft(iso: String): Long = try { Duration.between(Instant.now(), Instant.parse(iso)).seconds } catch (_: Exception) { Long.MAX_VALUE }

fun clock(s: Long): String = "${s / 60}:${(s % 60).toString().padStart(2, '0')}"

fun bytesText(n: Long): String = when {
    n < 1024 -> "$n B"
    n < 1024 * 1024 -> "${n / 1024} KB"
    else -> "%.1f MB".format(n / 1048576.0)
}
