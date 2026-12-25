package io.github.nimbleflux.wayli.tracking

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import io.github.nimbleflux.wayli.gps.TrackingConfigStore
import io.github.nimbleflux.wayli.gps.TrackingActionReceiver
import io.github.nimbleflux.wayli.gps.TrackingService

/**
 * Restarts tracking after a reboot or an app update. The reboot path keeps
 * its "Start on boot" opt-in (some devices reboot routinely); a package
 * replacement is something the user chose, so tracking resumes whenever
 * their tracking intent is on — with the opt-in off (the default) an update
 * used to end tracking until the next app open.
 *
 * Both paths require the location permissions a background start depends on:
 * a revoked permission would make the foreground promotion throw
 * SecurityException, and START_STICKY would restart straight into the same
 * crash loop. When tracking isn't being restarted, the persistent status
 * notification (tracking toggle) is re-posted instead.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED && action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        val store = TrackingConfigStore(context)
        val restart = BootRestartPolicy.shouldRestart(
            action = action,
            startOnBoot = store.get().startOnBoot,
            trackingDesired = store.trackingDesired,
            hasFineLocation = hasPermission(context, android.Manifest.permission.ACCESS_FINE_LOCATION),
            hasBackgroundLocation = hasPermission(context, android.Manifest.permission.ACCESS_BACKGROUND_LOCATION),
        )
        if (restart) {
            TrackingService.start(context)
        } else {
            TrackingActionReceiver.syncNotifications(context)
        }
    }

    private fun hasPermission(context: Context, permission: String): Boolean =
        ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED
}
