package io.github.nimbleflux.wayli.designsystem.map

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * The auto-framing rule. A viewport-loaded map's points change because the
 * camera moved, so re-framing them fed back into the camera: zoom in, the
 * viewport loads, the fit pads the view, and the map was back out again.
 */
class AutoFrameTest {

    @Test
    fun `a map with an explicit centre is never auto-framed`() {
        assertFalse(autoFrameDue(explicitCenter = true, pointsFollowCamera = false, framed = false))
        assertFalse(autoFrameDue(explicitCenter = true, pointsFollowCamera = true, framed = false))
        assertFalse(autoFrameDue(explicitCenter = true, pointsFollowCamera = true, framed = true))
    }

    @Test
    fun `a static map frames on every data change, as before`() {
        assertTrue(autoFrameDue(explicitCenter = false, pointsFollowCamera = false, framed = false))
        assertTrue(autoFrameDue(explicitCenter = false, pointsFollowCamera = false, framed = true))
    }

    @Test
    fun `a viewport-loaded map frames only its first geometry`() {
        assertTrue(autoFrameDue(explicitCenter = false, pointsFollowCamera = true, framed = false))
        assertFalse(autoFrameDue(explicitCenter = false, pointsFollowCamera = true, framed = true))
    }
}
