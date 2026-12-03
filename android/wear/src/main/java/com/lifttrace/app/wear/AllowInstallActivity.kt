package com.lifttrace.app.wear

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.ui.res.stringResource
import androidx.wear.compose.material3.AlertDialog
import androidx.wear.compose.material3.AlertDialogDefaults
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.Text

/**
 * Asks once for what updating itself needs: Install unknown apps. Android's
 * own screen for it has a Settings button that, on a Pixel Watch, opens the
 * top of Settings, where nothing says where the switch is. This one says what
 * to tap and opens the app's own page with it (LiftTrace > Advanced). Back
 * from there allowed, the app opens and the update installs at once
 * (WatchUpdate.check: just allowed).
 */
class AllowInstallActivity : ComponentActivity() {
    private var tag = ""
    private var wentToSettings = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        tag = intent?.getStringExtra(EXTRA_TAG).orEmpty()
        wentToSettings = savedInstanceState?.getBoolean(KEY_WENT) ?: false
        setContent {
            MaterialTheme {
                AlertDialog(
                    visible = true,
                    onDismissRequest = { notNow() },
                    title = { Text(stringResource(R.string.allow_updates_title)) },
                    text = { Text(stringResource(R.string.allow_updates_text)) },
                    confirmButton = { AlertDialogDefaults.ConfirmButton(onClick = { openSettings() }) },
                    dismissButton = { AlertDialogDefaults.DismissButton(onClick = { notNow() }) },
                )
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean(KEY_WENT, wentToSettings)
    }

    override fun onResume() {
        super.onResume()
        if (!wentToSettings) return
        // Back from Settings. Allowed: the app opens, and opening it installs
        // the update now. Not allowed: it asks again later.
        if (WatchUpdate.silentPossible(this)) {
            startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        finish()
    }

    private fun openSettings() {
        // The time it went to allow it: back within a few minutes, allowed,
        // counts as a yes (WatchUpdate.check).
        WatchUpdate.declined(this, tag)
        wentToSettings = true
        val pkg = Uri.parse("package:$packageName")
        val shown = runCatching { startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, pkg)) }.isSuccess ||
            runCatching { startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg)) }.isSuccess
        if (!shown) finish()
    }

    private fun notNow() {
        WatchUpdate.declined(this, tag)
        finish()
    }

    companion object {
        const val EXTRA_TAG = "tag"
        private const val KEY_WENT = "went_to_settings"
    }
}
