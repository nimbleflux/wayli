package io.github.nimbleflux.wayli.assistant

import io.github.nimbleflux.fluxbase.FluxbaseClient
import io.github.nimbleflux.fluxbase.ai.AIConversationMessage
import io.github.nimbleflux.fluxbase.ai.AIConversationSummary
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Conversation continuity for the assistant: find the user's most recent
 * conversation for the Wayli Assistant and read its history. Any failure
 * resolves to null — the chat then simply opens fresh.
 */
@Singleton
class AssistantConversationRepository @Inject constructor(
    private val client: FluxbaseClient,
) {

    /** The most recent conversation id, or null when there is none. */
    suspend fun latestConversationId(): String? = runCatching {
        val chatbot = client.ai.lookupChatbot(ASSISTANT_CHATBOT_NAME, ASSISTANT_NAMESPACE)
        val chatbotId = chatbot.data?.id ?: return@runCatching null
        // A small page, then pick the newest: list ordering is not assumed.
        val list = client.ai.listConversations(chatbotId = chatbotId, limit = LIST_PAGE)
        latestOf(list.data?.conversations.orEmpty())?.id
    }.getOrNull()

    /** Persisted messages of a conversation, or null on any failure. */
    suspend fun messages(conversationId: String): List<AIConversationMessage>? = runCatching {
        client.ai.getConversation(conversationId).data?.messages
    }.getOrNull()

    private companion object {
        const val LIST_PAGE = 10
    }
}

/**
 * Newest conversation by `updated_at` (ISO-8601 strings sort correctly
 * lexicographically), falling back to `created_at`. Ties keep the first.
 */
internal fun latestOf(conversations: List<AIConversationSummary>): AIConversationSummary? =
    conversations.maxByOrNull { it.updatedAt ?: it.createdAt ?: "" }