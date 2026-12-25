package io.github.nimbleflux.wayli.tracking

import android.content.Context
import androidx.hilt.work.HiltWorker
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import dagger.assisted.Assisted
import dagger.assisted.AssistedInject
import io.github.nimbleflux.wayli.gps.TrackingConfigStore
import io.github.nimbleflux.wayli.gps.TrackingController
import io.github.nimbleflux.wayli.gps.TrackingService
import io.github.nimbleflux.wayli.repo.TrackingDiagnosticsRepository
import java.util.concurrent.TimeUnit

/**
 * The periodic self-heal check. Runs every 15 minutes from the first tracking
 * start onward and repairs every silent death the boot/update receiver
 * misses (see [TrackingResumePolicy]):
 *
 * - the service died without a redelivered sticky start,
 * - a foreground-promotion denial after an update (bounded by the
 *   [TrackingConfigStore.blockedStarts] counter the service increments),
 * - a battery gate that never lifted on its own,
 * - a stationary pause whose geofence never fired.
 *
 * Each run reads prefs and the sticky battery intent only — no location
 * request — so a no-op costs effectively nothing. A wrong decision is
 * conservative by construction: explicit pauses and revoked permissions are
 * honoured, and a resumed stationary session re-pauses within
 * `stationaryPauseMin` if the user truly did not move.
 */
@HiltWorker
class TrackingResumeWorker @AssistedInject constructor(
    @Assisted appContext: Context,
    @Assisted params: WorkerParameters,
    private val controller: TrackingController,
    private val configStore: TrackingConfigStore,
    private val diagnostics: TrackingDiagnosticsRepository,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val config = configStore.get()
        val (level, charging) = batteryState()
        val decision = TrackingResumePolicy.resumeAction(
            TrackingResumePolicy.Input(
                trackingDesired = configStore.trackingDesired,
                hasFineLocation = hasFineLocation(applicationContext),
                serviceRunning = TrackingService.running,
                batteryAllows = BatteryRules.allows(
                    config.batteryStopThreshold, config.onlyWhileCharging, level, charging,
                ),
                capturePausedReason = controller.capturePausedReason,
                stationaryPaused = controller.stationaryPaused,
            ),
        )

        when (decision) {
            TrackingResumePolicy.Action.START_SERVICE -> {
                // After 3 blocked foreground promotions the environment keeps
                // denying background starts; stop trying until the app is
                // opened (a successful start resets the counter).
                if (configStore.blockedStarts < 3) {
                    diagnostics.logEvent(
                        "silent_restart",
                        "tracking service was down — restarted by the resume worker",
                    )
                    TrackingService.start(applicationContext)
                }
            }

            TrackingResumePolicy.Action.RESUME_COLLECTION -> {
                if (controller.capturePausedReason != null) {
                    diagnostics.logEvent("battery_resume", "battery rules pass again — capture resumed")
                } else {
                    diagnostics.logEvent(
                        "stationary_backstop",
                        "stationary pause never resumed — collection restarted (re-pauses if still stationary)",
                    )
                }
                controller.onServiceStarted()
                TrackingService.refreshStatus(applicationContext)
            }

            TrackingResumePolicy.Action.NONE -> Unit
        }
        return Result.success()
    }

    private fun hasFineLocation(context: Context): Boolean =
        androidx.core.content.ContextCompat.checkSelfPermission(
            context, android.Manifest.permission.ACCESS_FINE_LOCATION,
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED

    /** (level %, charging) from the sticky battery intent; (null, true) when unavailable. */
    private fun batteryState(): Pair<Int?, Boolean> = try {
        val intent = applicationContext.registerReceiver(
            null,
            android.content.IntentFilter(android.content.Intent.ACTION_BATTERY_CHANGED),
        )
        val level = intent?.getIntExtra(android.os.BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = intent?.getIntExtra(android.os.BatteryManager.EXTRA_SCALE, -1) ?: -1
        val status = intent?.getIntExtra(android.os.BatteryManager.EXTRA_STATUS, -1) ?: -1
        val charging = status == android.os.BatteryManager.BATTERY_STATUS_FULL ||
            status == android.os.BatteryManager.BATTERY_STATUS_CHARGING
        val pct = if (level >= 0 && scale > 0) level * 100 / scale else null
        pct to charging
    } catch (_: Exception) {
        null to true
    }

    companion object {
        const val PERIODIC_UNIQUE_NAME = "wayli-tracking-resume-periodic"
        private const val ONE_SHOT_UNIQUE_NAME = "wayli-tracking-resume-once"

        /** Arms the periodic check. KEEP policy: re-enqueueing is free. */
        fun schedule(context: Context) {
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                PERIODIC_UNIQUE_NAME,
                ExistingPeriodicWorkPolicy.KEEP,
                PeriodicWorkRequestBuilder<TrackingResumeWorker>(15, TimeUnit.MINUTES)
                    .build(),
            )
        }

        /**
         * One immediate check — used after the blocked-start counter moves or
         * anything else suggests a quick recovery attempt is worth trying.
         */
        fun scheduleOnce(context: Context, delayMinutes: Long = 0) {
            WorkManager.getInstance(context).enqueueUniqueWork(
                ONE_SHOT_UNIQUE_NAME,
                ExistingWorkPolicy.REPLACE,
                OneTimeWorkRequestBuilder<TrackingResumeWorker>()
                    .setInitialDelay(delayMinutes, TimeUnit.MINUTES)
                    .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                    .build(),
            )
        }
    }
}
