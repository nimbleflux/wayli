package io.github.nimbleflux.wayli.nav

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * The assistant dock-entry gate: shown only when the instance has AI enabled, the
 * user is past the auth/setup flow, and demo mode is off. (A failed enablement
 * read resolves to `aiEnabled = false` in the repository, so "read error →
 * hidden" flows through the disabled case.)
 */
class AssistantGateTest {

    @Test
    fun `shown when enabled, signed in, and not demo`() {
        assertTrue(assistantGateOpen(demoMode = false, onAuthRoute = false, aiEnabled = true))
    }

    @Test
    fun `hidden when AI disabled`() {
        assertFalse(assistantGateOpen(demoMode = false, onAuthRoute = false, aiEnabled = false))
    }

    @Test
    fun `hidden on auth and setup routes`() {
        assertFalse(assistantGateOpen(demoMode = false, onAuthRoute = true, aiEnabled = true))
    }

    @Test
    fun `hidden in demo mode`() {
        assertFalse(assistantGateOpen(demoMode = true, onAuthRoute = false, aiEnabled = true))
    }
}