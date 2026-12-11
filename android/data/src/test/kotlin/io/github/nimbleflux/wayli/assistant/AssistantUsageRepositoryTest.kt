package io.github.nimbleflux.wayli.assistant

import io.github.nimbleflux.fluxbase.ai.AIQuota
import io.github.nimbleflux.fluxbase.ai.AIUsageSnapshot
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class AssistantUsageRepositoryTest {

    @Test
    fun `maps a full usage snapshot`() {
        val mapped = mapUsage(
            AIUsageSnapshot(
                requests = AIQuota(used = 12, limit = 200),
                tokens = AIQuota(used = 4_321, limit = 100_000),
                resetsAt = "2026-12-12T00:00:00Z",
            ),
        )
        assertEquals(AssistantQuota(12, 200), mapped.requests)
        assertEquals(AssistantQuota(4_321, 100_000), mapped.tokens)
        assertEquals("2026-12-12T00:00:00Z", mapped.resetsAt)
    }

    @Test
    fun `preserves the zero-means-unlimited convention`() {
        val mapped = mapUsage(
            AIUsageSnapshot(
                requests = AIQuota(used = 5, limit = 0),
                tokens = AIQuota(used = 0, limit = 0),
                resetsAt = null,
            ),
        )
        assertEquals(0, mapped.requests?.limit)
        assertEquals(0, mapped.tokens?.limit)
        assertNull(mapped.resetsAt)
    }

    @Test
    fun `maps missing halves to null`() {
        val mapped = mapUsage(AIUsageSnapshot())
        assertNull(mapped.requests)
        assertNull(mapped.tokens)
        assertNull(mapped.resetsAt)
    }
}