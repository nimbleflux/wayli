package io.github.nimbleflux.wayli.feature.assistant

import io.github.nimbleflux.fluxbase.ai.AIConversationMessage

/**
 * Persisted conversation messages → chat bubbles. Only user and assistant
 * turns render; anything else (system/tool scaffolding the platform stores)
 * is skipped, and blank content never produces an empty bubble. Ids are
 * sequential from 0 so the live stream continues numbering after the
 * history.
 */
internal fun mapPersistedMessages(
    messages: List<AIConversationMessage>,
): List<AssistantUiMessage> = messages
    .filter { (it.role == "user" || it.role == "assistant") && it.content.isNotBlank() }
    .mapIndexed { index, message ->
        AssistantUiMessage(
            id = index,
            role = if (message.role == "user") {
                AssistantUiMessage.Role.USER
            } else {
                AssistantUiMessage.Role.ASSISTANT
            },
            text = message.content,
        )
    }