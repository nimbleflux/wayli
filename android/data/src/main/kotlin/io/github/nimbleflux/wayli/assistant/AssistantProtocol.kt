package io.github.nimbleflux.wayli.assistant

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject

/**
 * Codec for the Fluxbase chat WebSocket protocol (`/ai/ws`).
 *
 * The fluxbase-kotlin SDK ships the AI REST surface but deliberately does not
 * cover streaming chat, directing streaming clients at the raw protocol; this
 * module is that client-side protocol layer for the Wayli Assistant.
 *
 * Wire facts (verified against the Fluxbase server, internal/ai/chat_handler.go):
 * - Client messages carry a `type` discriminator: start_chat / message / cancel.
 * - Server events are flat structs: every event may carry `conversation_id`
 *   plus only the fields relevant to its `type` (chat_started, progress,
 *   content, query_result, tool_result, agent_transition, agent_thought,
 *   done, error, cancelled).
 * - `done.daily_quota` is omitted entirely when the chatbot declares neither
 *   a daily request limit nor a token budget.
 *
 * The codec is deliberately forgiving: unknown event types, unknown fields,
 * and malformed JSON decode into dedicated variants instead of throwing.
 */

const val ASSISTANT_CHATBOT_NAME = "wayli-assistant"
const val ASSISTANT_NAMESPACE = "wayli"

//region client messages

/** Client → server messages for the chat WebSocket protocol. */
sealed interface AssistantClientMessage {
    /** Begin (or resume) a conversation. [conversationId] resumes an existing one. */
    data class StartChat(
        val chatbot: String = ASSISTANT_CHATBOT_NAME,
        val namespace: String = ASSISTANT_NAMESPACE,
        val conversationId: String? = null,
    ) : AssistantClientMessage

    /** Send user content for the active conversation. */
    data class Message(
        val conversationId: String,
        val content: String,
        val pageContext: String? = null,
    ) : AssistantClientMessage

    /** Cancel the generation in progress. */
    data class Cancel(val conversationId: String? = null) : AssistantClientMessage

    /** Answer a confirmation_required event (2026.12.4+). */
    data class Confirm(
        val conversationId: String? = null,
        val confirmationId: String,
        val approve: Boolean,
    ) : AssistantClientMessage
}

//endregion

//region server events

/** The supervisor verifier's verdict on one turn (2026.12.4+). */
data class AssistantVerify(
    val languageOk: Boolean?,
    val groundingOk: Boolean?,
    val repaired: Boolean?,
    val issues: List<String>?,
)


/** Token usage reported with a completed turn. */
data class AssistantUsage(
    val promptTokens: Int?,
    val completionTokens: Int?,
    val totalTokens: Int?,
    val cachedTokens: Int?,
)

/** One side of the daily quota snapshot (requests or tokens). */
data class AssistantQuota(val used: Int?, val limit: Int?)

/**
 * Daily quota snapshot, refreshed on every `done`. Nullable members tolerate
 * a partial snapshot from the server.
 */
data class AssistantDailyQuota(
    val requests: AssistantQuota?,
    val tokens: AssistantQuota?,
    val resetsAt: String?,
)

/** Supervisor routing change between specialist agents. */
data class AssistantAgentTransition(
    val from: String?,
    val to: String?,
    val route: String?,
    val reason: String?,
    val pageContext: String?,
)

/** The supervisor's plan shape carried by a `plan` agent thought. */
data class AssistantAgentPlan(
    val userLanguage: String?,
    val route: List<String>?,
    val subQuestions: List<String>?,
    val requiresSynthesis: Boolean?,
    val isInvestigative: Boolean?,
    val minToolCalls: Int?,
)

/** A reasoning/tool-step fragment reported mid-turn. */
data class AssistantAgentThought(
    val agent: String?,
    val kind: String?,
    val delta: String?,
    val toolName: String?,
    val toolArgs: String?,
    val plan: AssistantAgentPlan?,
)

/** Server → client events for the chat WebSocket protocol. */
sealed interface AssistantServerEvent {
    data class ChatStarted(val conversationId: String, val chatbot: String?) : AssistantServerEvent

    data class Progress(val conversationId: String?, val step: String?, val message: String?) : AssistantServerEvent

    data class Content(val conversationId: String?, val delta: String?) : AssistantServerEvent

    /** The streamed answer was withdrawn; the next content starts a clean buffer. */
    data class ContentReset(val conversationId: String?) : AssistantServerEvent

    /** A write the action agent wants to run, awaiting the user's answer. */
    data class ConfirmationRequired(
        val conversationId: String?,
        val confirmationId: String?,
        val toolName: String?,
        val reason: String?,
        val toolArgsRaw: String?,
    ) : AssistantServerEvent

    data class QueryResult(
        val conversationId: String?,
        val query: String?,
        val summary: String?,
        val rowCount: Int?,
        val dataRaw: String?,
    ) : AssistantServerEvent

    data class ToolResult(
        val conversationId: String?,
        val message: String?,
        val dataRaw: String?,
        val error: String?,
    ) : AssistantServerEvent

    data class AgentTransition(
        val conversationId: String?,
        val agent: String?,
        val transition: AssistantAgentTransition?,
        val pageContext: String?,
    ) : AssistantServerEvent

    data class AgentThought(
        val conversationId: String?,
        val thought: AssistantAgentThought?,
        val pageContext: String?,
    ) : AssistantServerEvent

    data class Done(
        val conversationId: String?,
        val usage: AssistantUsage?,
        val cached: Boolean,
        val dailyQuota: AssistantDailyQuota?,
        val matchedIntentRulesRaw: String?,
        val pageContext: String?,
        /** Verifier verdict on investigative turns (null when not checked). */
        val verify: AssistantVerify? = null,
        /** True when the answer hit the model's token limit. */
        val truncated: Boolean = false,
    ) : AssistantServerEvent


    data class ErrorEvent(val conversationId: String?, val code: String?, val error: String?) : AssistantServerEvent

    data class Cancelled(val conversationId: String?) : AssistantServerEvent

    /** A well-formed event with a `type` this client does not know. */
    data class Unknown(val type: String?, val raw: String) : AssistantServerEvent

    /** Input that could not be parsed as a JSON object. */
    data class Malformed(val raw: String) : AssistantServerEvent
}

//endregion

//region error classification

/** Banner categories for assistant error codes. */
enum class AssistantErrorCategory { RATE_LIMITED, QUOTA, CONFIG, NETWORK }

/**
 * Maps a protocol error code to its banner category.
 *
 * TURN_LIMIT caps turns within a conversation; like the daily limits it is
 * surfaced as QUOTA — a "network, retry" banner would invite pointless
 * retries. AUTH_REQUIRED is intercepted by the chat client (token refresh +
 * retry) before classification; if it leaks through, NETWORK is the safe
 * bucket. Unknown codes likewise fall back to NETWORK.
 */
fun classifyAssistantError(code: String?): AssistantErrorCategory = when (code) {
    "RATE_LIMITED" -> AssistantErrorCategory.RATE_LIMITED
    "DAILY_LIMIT", "TOKEN_BUDGET", "TURN_LIMIT" -> AssistantErrorCategory.QUOTA
    "PROVIDER_ERROR", "CHATBOT_NOT_FOUND", "CHATBOT_ERROR" -> AssistantErrorCategory.CONFIG
    else -> AssistantErrorCategory.NETWORK
}

//endregion

//region codec

object AssistantProtocol {

    fun encodeClient(message: AssistantClientMessage): String = buildString {
        append('{')
        when (message) {
            is AssistantClientMessage.StartChat -> {
                appendField("type", "start_chat")
                appendField("chatbot", message.chatbot)
                appendField("namespace", message.namespace)
                message.conversationId?.let { appendField("conversation_id", it) }
            }
            is AssistantClientMessage.Message -> {
                appendField("type", "message")
                appendField("conversation_id", message.conversationId)
                appendField("content", message.content)
                message.pageContext?.let { appendField("page_context", it) }
            }
            is AssistantClientMessage.Cancel -> {
                appendField("type", "cancel")
                message.conversationId?.let { appendField("conversation_id", it) }
            }
            is AssistantClientMessage.Confirm -> {
                appendField("type", "confirm")
                message.conversationId?.let { appendField("conversation_id", it) }
                appendField("confirmation_id", message.confirmationId)
                // The server reads a JSON boolean, not a string; raw append
                // because appendField only writes strings.
                if (length > 1) append(',')
                append("\"approve\":")
                append(if (message.approve) "true" else "false")
            }
        }
        append('}')
    }

    private val json = Json { ignoreUnknownKeys = true }

    fun decodeServer(text: String): AssistantServerEvent {
        val root = try {
            json.parseToJsonElement(text).jsonObject
        } catch (_: Exception) {
            return AssistantServerEvent.Malformed(raw = text)
        }
        val type = root.str("type")
        return when (type) {
            "chat_started" -> AssistantServerEvent.ChatStarted(
                conversationId = root.str("conversation_id").orEmpty(),
                chatbot = root.str("chatbot"),
            )
            "progress" -> AssistantServerEvent.Progress(
                conversationId = root.str("conversation_id"),
                step = root.str("step"),
                message = root.str("message"),
            )
            "content" -> AssistantServerEvent.Content(
                conversationId = root.str("conversation_id"),
                delta = root.str("delta"),
            )
            "content_reset" -> AssistantServerEvent.ContentReset(
                conversationId = root.str("conversation_id"),
            )
            "confirmation_required" -> {
                val confirmation = root.obj("confirmation")
                AssistantServerEvent.ConfirmationRequired(
                    conversationId = root.str("conversation_id"),
                    confirmationId = confirmation?.str("confirmation_id"),
                    toolName = confirmation?.str("tool_name"),
                    reason = confirmation?.str("reason"),
                    toolArgsRaw = confirmation?.raw("tool_args"),
                )
            }
            "query_result" -> AssistantServerEvent.QueryResult(
                conversationId = root.str("conversation_id"),
                query = root.str("query"),
                summary = root.str("summary"),
                rowCount = root.int("row_count"),
                dataRaw = root.raw("data"),
            )
            "tool_result" -> AssistantServerEvent.ToolResult(
                conversationId = root.str("conversation_id"),
                message = root.str("message"),
                dataRaw = root.raw("data"),
                error = root.str("error"),
            )
            "agent_transition" -> AssistantServerEvent.AgentTransition(
                conversationId = root.str("conversation_id"),
                agent = root.str("agent"),
                transition = root.obj("agent_transition")?.let { t ->
                    AssistantAgentTransition(
                        from = t.str("from"),
                        to = t.str("to"),
                        route = t.str("route"),
                        reason = t.str("reason"),
                        pageContext = t.str("page_context"),
                    )
                },
                pageContext = root.str("page_context"),
            )
            "agent_thought" -> AssistantServerEvent.AgentThought(
                conversationId = root.str("conversation_id"),
                thought = root.obj("agent_thought")?.let { t ->
                    AssistantAgentThought(
                        agent = t.str("agent"),
                        kind = t.str("kind"),
                        delta = t.str("delta"),
                        toolName = t.str("tool_name"),
                        toolArgs = t.str("tool_args"),
                        plan = t.obj("plan")?.let { p ->
                            AssistantAgentPlan(
                                userLanguage = p.str("user_language"),
                                route = p.strList("route"),
                                subQuestions = p.strList("sub_questions"),
                                requiresSynthesis = p.boolean("requires_synthesis"),
                                isInvestigative = p.boolean("is_investigative"),
                                minToolCalls = p.int("min_tool_calls"),
                            )
                        },
                    )
                },
                pageContext = root.str("page_context"),
            )
            "done" -> AssistantServerEvent.Done(
                conversationId = root.str("conversation_id"),
                usage = root.obj("usage")?.let { u ->
                    AssistantUsage(
                        promptTokens = u.int("prompt_tokens"),
                        completionTokens = u.int("completion_tokens"),
                        totalTokens = u.int("total_tokens"),
                        cachedTokens = u.int("cached_tokens"),
                    )
                },
                cached = root.boolean("cached") ?: false,
                dailyQuota = root.obj("daily_quota")?.let { q ->
                    AssistantDailyQuota(
                        requests = q.obj("requests")?.let { r ->
                            AssistantQuota(used = r.int("used"), limit = r.int("limit"))
                        },
                        tokens = q.obj("tokens")?.let { t ->
                            AssistantQuota(used = t.int("used"), limit = t.int("limit"))
                        },
                        resetsAt = q.str("resets_at"),
                    )
                },
                matchedIntentRulesRaw = root.raw("matched_intent_rules"),
                pageContext = root.str("page_context"),
                verify = root.obj("verify")?.let { v ->
                    AssistantVerify(
                        languageOk = v.boolean("language_ok"),
                        groundingOk = v.boolean("grounding_ok"),
                        repaired = v.boolean("repaired"),
                        issues = (v["issues"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull },
                    )
                },
                truncated = root.boolean("truncated") ?: false,
            )
            "error" -> AssistantServerEvent.ErrorEvent(
                conversationId = root.str("conversation_id"),
                code = root.str("code"),
                error = root.str("error"),
            )
            "cancelled" -> AssistantServerEvent.Cancelled(
                conversationId = root.str("conversation_id"),
            )
            else -> AssistantServerEvent.Unknown(type = type, raw = text)
        }
    }

    //endregion
}

//region json helpers

private fun StringBuilder.appendField(name: String, value: String) {
    if (length > 1) append(',')
    append(kotlinx.serialization.json.JsonPrimitive(name).toString())
    append(':')
    append(kotlinx.serialization.json.JsonPrimitive(value).toString())
}

private fun JsonObject.str(key: String): String? =
    (this[key] as? JsonPrimitive)?.contentOrNull

private fun JsonObject.int(key: String): Int? =
    (this[key] as? JsonPrimitive)?.intOrNull

private fun JsonObject.boolean(key: String): Boolean? =
    (this[key] as? JsonPrimitive)?.booleanOrNull

private fun JsonObject.obj(key: String): JsonObject? =
    this[key] as? JsonObject

/** Compact JSON text of an element, or null when absent. */
private fun JsonObject.raw(key: String): String? =
    this[key]?.takeIf { it !is kotlinx.serialization.json.JsonNull }?.toString()

private fun JsonObject.strList(key: String): List<String>? {
    val array = this[key] as? kotlinx.serialization.json.JsonArray ?: return null
    return array.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
}

//endregion