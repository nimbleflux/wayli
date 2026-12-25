package io.github.nimbleflux.wayli.tracking

import android.content.Intent

/**
 * Pure decision layer for every way tracking restarts itself without the
 * user noticing. Unit-testable without Android; the receivers, services and
 * workers that consume it only translate the decision into a call.
 */
object BootRestartPolicy {

    /**
     * Whether the boot/update receiver should start the tracking service.
     *
     * A package replacement kills the process just like a reboot does, but
     * it is not the user's intent changing — while "Start on boot" remains
     * an opt-in for reboots (some devices reboot routinely), an update is
     * something the user chose, so tracking resumes whenever their tracking
     * intent is on. Both paths need the location permissions a background
     * start depends on: without background location the foreground
     * promotion would be denied and the service would stop itself again.
     */
    fun shouldRestart(
        action: String,
        startOnBoot: Boolean,
        trackingDesired: Boolean,
        hasFineLocation: Boolean,
        hasBackgroundLocation: Boolean,
    ): Boolean = when (action) {
        Intent.ACTION_BOOT_COMPLETED ->
            startOnBoot && trackingDesired && hasFineLocation && hasBackgroundLocation
        Intent.ACTION_MY_PACKAGE_REPLACED ->
            trackingDesired && hasFineLocation && hasBackgroundLocation
        else -> false
    }
}

/**
 * The periodic self-heal check. Covers every silent death the [BootRestartPolicy]
 * paths miss: a foreground-promotion denial right after an update, a service the
 * system killed without redelivering its sticky start, a battery gate that never
 * lifted, and a stationary pause whose geofence never fired.
 */
object TrackingResumePolicy {

    enum class Action {
        /** The service is dead but should run — start it. */
        START_SERVICE,

        /** The service runs but capture is paused — restart collection. */
        RESUME_COLLECTION,

        /** Nothing to do. */
        NONE,
    }

    data class Input(
        val trackingDesired: Boolean,
        val hasFineLocation: Boolean,
        val serviceRunning: Boolean,
        val batteryAllows: Boolean,
        val capturePausedReason: String?,
        val stationaryPaused: Boolean,
    )

    fun resumeAction(input: Input): Action {
        if (!input.trackingDesired || !input.hasFineLocation) return Action.NONE
        if (!input.serviceRunning) {
            // Dead for a reason the user set (paused) must not self-start;
            // anything else is a silent death worth healing. The battery gate
            // keeps the service alive, so a gate never blocks this start.
            return if (input.batteryAllows) Action.START_SERVICE else Action.NONE
        }
        if (!input.batteryAllows) return Action.NONE
        return if (input.capturePausedReason != null || input.stationaryPaused) {
            Action.RESUME_COLLECTION
        } else {
            Action.NONE
        }
    }
}

/**
 * The battery rules of the capture pipeline, extracted so the resume worker
 * asks the same question the capture loop asked when it stopped.
 */
object BatteryRules {

    /** True when the current battery state allows recording. */
    fun allows(
        batteryStopThreshold: Int,
        onlyWhileCharging: Boolean,
        level: Int?,
        charging: Boolean,
    ): Boolean {
        if (onlyWhileCharging && !charging) return false
        if (level != null && level <= batteryStopThreshold) return false
        return true
    }
}
