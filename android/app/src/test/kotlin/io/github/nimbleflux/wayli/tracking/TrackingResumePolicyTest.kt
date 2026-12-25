package io.github.nimbleflux.wayli.tracking

import android.content.Intent
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * The self-heal decisions: which silent deaths restart tracking and which
 * stays must be honoured. A wrong START here fights an explicit pause; a
 * wrong NONE here is a gap in the recording the user believes is happening.
 */
class BootRestartAndResumePolicyTest {

    // ── BootRestartPolicy ────────────────────────────────────────────────

    @Test
    fun `package replacement restarts without the start-on-boot opt-in`() {
        // The regression this policy exists for: an app update killed the
        // service and, with Start on boot off (the default), tracking stayed
        // down until the user happened to open the app.
        assertTrue(
            BootRestartPolicy.shouldRestart(
                action = Intent.ACTION_MY_PACKAGE_REPLACED,
                startOnBoot = false,
                trackingDesired = true,
                hasFineLocation = true,
                hasBackgroundLocation = true,
            ),
        )
    }

    @Test
    fun `boot restart keeps the start-on-boot opt-in`() {
        assertFalse(
            BootRestartPolicy.shouldRestart(
                action = Intent.ACTION_BOOT_COMPLETED,
                startOnBoot = false,
                trackingDesired = true,
                hasFineLocation = true,
                hasBackgroundLocation = true,
            ),
        )
        assertTrue(
            BootRestartPolicy.shouldRestart(
                action = Intent.ACTION_BOOT_COMPLETED,
                startOnBoot = true,
                trackingDesired = true,
                hasFineLocation = true,
                hasBackgroundLocation = true,
            ),
        )
    }

    @Test
    fun `an explicit pause is honoured on both paths`() {
        for (action in listOf(Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED)) {
            assertFalse(
                BootRestartPolicy.shouldRestart(action, startOnBoot = true, trackingDesired = false, hasFineLocation = true, hasBackgroundLocation = true),
                "$action must not restart a paused session",
            )
        }
    }

    @Test
    fun `missing location permissions block both paths`() {
        assertFalse(
            BootRestartPolicy.shouldRestart(Intent.ACTION_MY_PACKAGE_REPLACED, startOnBoot = false, trackingDesired = true, hasFineLocation = true, hasBackgroundLocation = false),
            "without background location the foreground promotion is denied",
        )
        assertFalse(
            BootRestartPolicy.shouldRestart(Intent.ACTION_MY_PACKAGE_REPLACED, startOnBoot = false, trackingDesired = true, hasFineLocation = false, hasBackgroundLocation = true),
        )
    }

    @Test
    fun `other actions never restart`() {
        assertFalse(
            BootRestartPolicy.shouldRestart(Intent.ACTION_TIME_CHANGED, startOnBoot = true, trackingDesired = true, hasFineLocation = true, hasBackgroundLocation = true),
        )
    }

    // ── TrackingResumePolicy ─────────────────────────────────────────────

    private fun input(
        trackingDesired: Boolean = true,
        hasFineLocation: Boolean = true,
        serviceRunning: Boolean = false,
        batteryAllows: Boolean = true,
        capturePausedReason: String? = null,
        stationaryPaused: Boolean = false,
    ) = TrackingResumePolicy.Input(
        trackingDesired, hasFineLocation, serviceRunning,
        batteryAllows, capturePausedReason, stationaryPaused,
    )

    @Test
    fun `a silently dead session starts again`() {
        assertEquals(
            TrackingResumePolicy.Action.START_SERVICE,
            TrackingResumePolicy.resumeAction(input(serviceRunning = false)),
        )
    }

    @Test
    fun `an explicit pause does not self-start`() {
        assertEquals(
            TrackingResumePolicy.Action.NONE,
            TrackingResumePolicy.resumeAction(input(trackingDesired = false)),
        )
    }

    @Test
    fun `a revoked permission does not self-start`() {
        assertEquals(
            TrackingResumePolicy.Action.NONE,
            TrackingResumePolicy.resumeAction(input(hasFineLocation = false)),
        )
    }

    @Test
    fun `a battery gate resumes when the battery allows again`() {
        assertEquals(
            TrackingResumePolicy.Action.NONE,
            TrackingResumePolicy.resumeAction(
                input(serviceRunning = true, capturePausedReason = "battery", batteryAllows = false),
            ),
        )
        assertEquals(
            TrackingResumePolicy.Action.RESUME_COLLECTION,
            TrackingResumePolicy.resumeAction(
                input(serviceRunning = true, capturePausedReason = "battery", batteryAllows = true),
            ),
        )
    }

    @Test
    fun `a stuck stationary pause is resumed by the backstop`() {
        assertEquals(
            TrackingResumePolicy.Action.RESUME_COLLECTION,
            TrackingResumePolicy.resumeAction(
                input(serviceRunning = true, stationaryPaused = true),
            ),
        )
    }

    @Test
    fun `an actively collecting session is left alone`() {
        assertEquals(
            TrackingResumePolicy.Action.NONE,
            TrackingResumePolicy.resumeAction(input(serviceRunning = true)),
        )
    }

    // ── BatteryRules ─────────────────────────────────────────────────────

    @Test
    fun `battery rules mirror the capture gate`() {
        assertTrue(BatteryRules.allows(batteryStopThreshold = 15, onlyWhileCharging = false, level = 16, charging = false))
        assertFalse(BatteryRules.allows(batteryStopThreshold = 15, onlyWhileCharging = false, level = 15, charging = false))
        assertFalse(BatteryRules.allows(batteryStopThreshold = 15, onlyWhileCharging = true, level = 80, charging = false))
        assertTrue(BatteryRules.allows(batteryStopThreshold = 15, onlyWhileCharging = true, level = 80, charging = true))
        assertTrue(BatteryRules.allows(batteryStopThreshold = 15, onlyWhileCharging = false, level = null, charging = false), "unavailable level never blocks")
    }
}
