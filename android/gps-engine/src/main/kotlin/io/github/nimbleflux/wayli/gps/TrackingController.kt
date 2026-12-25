package io.github.nimbleflux.wayli.gps

/**
 * Owns the location-capture pipeline while the foreground service runs:
 * collect [CapturedPoint]s from a [LocationProvider], apply battery rules
 * from [TrackingConfig], queue points locally, and schedule the upload
 * worker.
 *
 * Implemented in the `:app` module (where Room + WorkManager live) and
 * injected into [TrackingService]; the service itself is only the
 * foreground-notification shell that keeps the process alive.
 */
interface TrackingController {
    /**
     * Why capture is paused while the service still runs: "battery" after the
     * battery gate stopped updates, or null when capture is live. The resume
     * worker reads this to restart the right thing.
     */
    val capturePausedReason: String?

    /** True between a stationary pause and its resume (geofence or backstop). */
    val stationaryPaused: Boolean

    /** Begin collecting points. Idempotent — safe to call on every service start. */
    fun onServiceStarted()

    /** Stop collecting. Called from the service's onDestroy. */
    fun onServiceStopped()

    /** Force an upload attempt now (ignores the network backoff schedule). */
    fun syncNow()

    /**
     * Re-read [TrackingConfigStore] and rebuild the location pipeline when
     * collecting. Settings persist immediately, but the capture pipeline
     * snapshots the config at start — without this, accuracy/battery/locator
     * changes while tracking would silently do nothing until the service
     * happened to restart. No-op when not collecting (a stationary-pause
     * resume re-reads the config anyway).
     */
    fun onConfigChanged()

    /**
     * Capture one fresh GPS fix and queue it for upload (bypasses battery
     * gating — the request is explicit). Fails when no fix could be obtained.
     */
    suspend fun submitManualLocation(): Result<CapturedPoint>
}
