package io.github.nimbleflux.wayli.assistant

import io.github.nimbleflux.fluxbase.ai.AIConversationSummary
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class AssistantConversationRepositoryTest {

    @Test
    fun `picks the most recently updated conversation`() {
        val newest = latestOf(
            listOf(
                AIConversationSummary(id = "old", updatedAt = "2026-12-01T10:00:00Z"),
                AIConversationSummary(id = "newest", updatedAt = "2026-12-11T08:30:00Z"),
                AIConversationSummary(id = "mid", updatedAt = "2026-12-05T12:00:00Z"),
            ),
        )
        assertEquals("newest", newest?.id)
    }

    @Test
    fun `falls back to created when updated is missing`() {
        val picked = latestOf(
            listOf(
                AIConversationSummary(id = "a", createdAt = "2026-11-01T00:00:00Z"),
                AIConversationSummary(id = "b", createdAt = "2026-12-10T00:00:00Z"),
            ),
        )
        assertEquals("b", picked?.id)
    }

    @Test
    fun `empty list is null`() {
        assertNull(latestOf(emptyList()))
    }

    @Test
    fun `conversation without timestamps never wins`() {
        val picked = latestOf(
            listOf(
                AIConversationSummary(id = "untimed"),
                AIConversationSummary(id = "timed", updatedAt = "2020-01-01T00:00:00Z"),
            ),
        )
        assertEquals("timed", picked?.id)
    }
}