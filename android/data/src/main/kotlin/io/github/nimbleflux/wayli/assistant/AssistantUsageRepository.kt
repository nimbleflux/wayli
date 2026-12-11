package io.github.nimbleflux.wayli.assistant

import io.github.nimbleflux.fluxbase.FluxbaseClient
import io.github.nimbleflux.fluxbase.ai.AIUsageSnapshot
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Seeds the assistant's daily-quota strip from the platform's usage REST
 * endpoint (the same source the web drawer uses): resolve the chatbot by
 * name, then read the per-user daily snapshot. Returns null on any failure —
 * the strip simply stays hidden; per-turn updates arrive on the WebSocket
 * `done` events instead.
 */
@Singleton
class AssistantUsageRepository @Inject constructor(
    private val client: FluxbaseClient,
) {

    suspend fun fetchDailyQuota(): AssistantDailyQuota? = runCatching {
        val chatbot = client.ai.lookupChatbot(ASSISTANT_CHATBOT_NAME, ASSISTANT_NAMESPACE)
        val chatbotId = chatbot.data?.id ?: return@runCatching null
        val usage = client.ai.getUsage(chatbotId)
        usage.data?.let { mapUsage(it) }
    }.getOrNull()
}

/**
 * Maps the REST usage snapshot onto the same quota model the WebSocket
 * `done` payload carries. A limit of 0 means unlimited (the platform's
 * convention) and is preserved as-is — the UI decides how to render it.
 */
internal fun mapUsage(snapshot: AIUsageSnapshot): AssistantDailyQuota = AssistantDailyQuota(
    requests = snapshot.requests?.let { AssistantQuota(it.used.toInt(), it.limit.toInt()) },
    tokens = snapshot.tokens?.let { AssistantQuota(it.used.toInt(), it.limit.toInt()) },
    resetsAt = snapshot.resetsAt,
)