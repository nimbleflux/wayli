package io.github.nimbleflux.wayli.feature.assistant

import io.github.nimbleflux.fluxbase.ai.AIConversationMessage
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class AssistantHistoryTest {

    @Test
    fun `maps user and assistant turns in order`() {
        val mapped = mapPersistedMessages(
            listOf(
                AIConversationMessage(role = "user", content = "How far did I travel?"),
                AIConversationMessage(role = "assistant", content = "About 120 km."),
            ),
        )
        assertEquals(
            listOf(
                AssistantUiMessage(0, AssistantUiMessage.Role.USER, "How far did I travel?"),
                AssistantUiMessage(1, AssistantUiMessage.Role.ASSISTANT, "About 120 km."),
            ),
            mapped,
        )
    }

    @Test
    fun `skips non-chat roles and blank content`() {
        val mapped = mapPersistedMessages(
            listOf(
                AIConversationMessage(role = "system", content = "You are Wayli…"),
                AIConversationMessage(role = "user", content = "   "),
                AIConversationMessage(role = "assistant", content = ""),
                AIConversationMessage(role = "user", content = "Real question"),
            ),
        )
        assertEquals(1, mapped.size)
        assertEquals("Real question", mapped.single().text)
    }

    @Test
    fun `empty history maps to empty list`() {
        assertTrue(mapPersistedMessages(emptyList()).isEmpty())
    }

    @Test
    fun `ids are sequential from zero`() {
        val mapped = mapPersistedMessages(
            listOf(
                AIConversationMessage(role = "user", content = "a"),
                AIConversationMessage(role = "assistant", content = "b"),
                AIConversationMessage(role = "user", content = "c"),
            ),
        )
        assertEquals(listOf(0, 1, 2), mapped.map { it.id })
    }
}