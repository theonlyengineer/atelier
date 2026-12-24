package dev.atelier.app

import android.content.Context

/** What survives the app being closed: this phone's session and the theme. */
class Store(context: Context) {
    private val prefs = context.getSharedPreferences("atelier", Context.MODE_PRIVATE)

    init {
        // A session belongs to the server that issued it and is never sent to another. Earlier versions could
        // be pointed at one, and kept its address here: what they knew goes with it.
        if (prefs.getString("backend", null) != BuildConfig.BACKEND) {
            prefs.edit().remove("session").remove("announced").remove("told").putString("backend", BuildConfig.BACKEND).commit()
        }
    }

    var session: String
        get() = prefs.getString("session", "") ?: ""
        set(v) { prefs.edit().putString("session", v).apply() }

    /** What proves a Google sign-in was started here. Kept, because the app can be closed while the browser is open. */
    var verifier: String
        get() = prefs.getString("verifier", "") ?: ""
        set(v) { prefs.edit().putString("verifier", v).commit() }

    var dark: Boolean
        get() = prefs.getBoolean("dark", true)
        set(v) { prefs.edit().putBoolean("dark", v).apply() }

    /** What the daemon knows this phone as. Made once and kept. */
    val deviceId: String
        get() = prefs.getString("deviceId", null) ?: java.util.UUID.randomUUID().toString().also { prefs.edit().putString("deviceId", it).apply() }

    /** Versions already announced, so each is announced once. Null until the first list has been seen. */
    var announced: Set<String>?
        get() = prefs.getStringSet("announced", null)
        set(v) { prefs.edit().putStringSet("announced", v).apply() }

    /** Unread messages from agents already shown, so each is shown once and taken down when it is read. */
    var told: Set<String>
        get() = prefs.getStringSet("told", null) ?: emptySet()
        set(v) { prefs.edit().putStringSet("told", v).apply() }
}
