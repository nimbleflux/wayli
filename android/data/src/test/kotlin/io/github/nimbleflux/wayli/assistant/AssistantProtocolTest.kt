package io.github.nimbleflux.wayli.assistant

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull

/**
 * Wire-protocol tests for the Wayli Assistant chat codec.
 *
 * Fixtures mirror the verified Fluxbase server protocol
 * (internal/ai/chat_handler*.go): client messages carry a `type` discriminator;
 * server events are flat structs where only the fields relevant to the event
 * are present. The codec must tolerate unknown events, unknown fields, and
 * malformed JSON without throwing.
 */
class AssistantProtocolTest {

    //region client encoding

    @Test
    fun `encodes start chat without conversation id`() {
        val json = AssistantProtocol.encodeClient(AssistantClientMessage.StartChat())
        assertEquals(
            """{"type":"start_chat","chatbot":"wayli-assistant","namespace":"wayli"}""",
            json,
        )
    }

    @Test
    fun `encodes start chat resuming a conversation`() {
        val json = AssistantProtocol.encodeClient(
            AssistantClientMessage.StartChat(conversationId = "conv-1"),
        )
        assertEquals(
            """{"type":"start_chat","chatbot":"wayli-assistant","namespace":"wayli","conversation_id":"conv-1"}""",
            json,
        )
    }

    @Test
    fun `encodes start chat with explicit chatbot and namespace`() {
        val json = AssistantProtocol.encodeClient(
            AssistantClientMessage.StartChat(chatbot = "other", namespace = "ns"),
        )
        assertEquals(
            """{"type":"start_chat","chatbot":"other","namespace":"ns"}""",
            json,
        )
    }

    @Test
    fun `encodes message with page context`() {
        val json = AssistantProtocol.encodeClient(
            AssistantClientMessage.Message(
                conversationId = "conv-1",
                content = "How far did I travel?",
                pageContext = "trips",
            ),
        )
        assertEquals(
            """{"type":"message","conversation_id":"conv-1","content":"How far did I travel?","page_context":"trips"}""",
            json,
        )
    }

    @Test
    fun `encodes message without page context`() {
        val json = AssistantProtocol.encodeClient(
            AssistantClientMessage.Message(conversationId = "conv-1", content = "hi"),
        )
        assertEquals(
            """{"type":"message","conversation_id":"conv-1","content":"hi"}""",
            json,
        )
    }

    @Test
    fun `encodes cancel`() {
        assertEquals(
            """{"type":"cancel"}""",
            AssistantProtocol.encodeClient(AssistantClientMessage.Cancel()),
        )
        assertEquals(
            """{"type":"cancel","conversation_id":"conv-1"}""",
            AssistantProtocol.encodeClient(AssistantClientMessage.Cancel(conversationId = "conv-1")),
        )
    }

    @Test
    fun `encodes confirm approve and decline`() {
        // The server reads approve as a JSON boolean, not a string
        // (internal/ai/chat_handler.go ClientMessage.Approve *bool).
        assertEquals(
            """{"type":"confirm","conversation_id":"conv-1","confirmation_id":"c-1","approve":true}""",
            AssistantProtocol.encodeClient(
                AssistantClientMessage.Confirm(
                    conversationId = "conv-1",
                    confirmationId = "c-1",
                    approve = true,
                ),
            ),
        )
        assertEquals(
            """{"type":"confirm","confirmation_id":"c-2","approve":false}""",
            AssistantProtocol.encodeClient(
                AssistantClientMessage.Confirm(confirmationId = "c-2", approve = false),
            ),
        )
    }

    //endregion

    //region server decoding

    @Test
    fun `decodes chat started`() {
        val event = AssistantProtocol.decodeServer(
            """{"type":"chat_started","conversation_id":"conv-1","chatbot":"wayli-assistant"}""",
        )
        assertEquals(
            AssistantServerEvent.ChatStarted(conversationId = "conv-1", chatbot = "wayli-assistant"),
            event,
        )
    }

    @Test
    fun `decodes progress`() {
        val event = AssistantProtocol.decodeServer(
            """{"type":"progress","conversation_id":"conv-1","step":"thinking","message":"Thinking…"}""",
        )
        assertEquals(
            AssistantServerEvent.Progress(
                conversationId = "conv-1",
                step = "thinking",
                message = "Thinking…",
            ),
            event,
        )
    }

    @Test
    fun `decodes progress with missing optional fields`() {
        val event = AssistantProtocol.decodeServer(
            """{"type":"progress","conversation_id":"conv-1"}""",
        )
        assertEquals(
            AssistantServerEvent.Progress(conversationId = "conv-1", step = null, message = null),
            event,
        )
    }

    @Test
    fun `decodes content delta`() {
        val event = AssistantProtocol.decodeServer(
            """{"type":"content","conversation_id":"conv-1","delta":"Hello "}""",
        )
        assertEquals(AssistantServerEvent.Content(conversationId = "conv-1", delta = "Hello "), event)
    }

    @Test
    fun `decodes content reset`() {
        val event = AssistantProtocol.decodeServer(
            """{"type":"content_reset","conversation_id":"conv-1"}""",
        )
        assertEquals(AssistantServerEvent.ContentReset(conversationId = "conv-1"), event)
    }

    @Test
    fun `decodes confirmation required`() {
        // The server nests the question under `confirmation`
        // (internal/ai/chat_handler.go ServerMessage.Confirmation).
        val event = AssistantProtocol.decodeServer(
            """{"type":"confirmation_required","conversation_id":"conv-1","confirmation":{"confirmation_id":"c-1","agent":"action","tool_name":"invoke_rpc","tool_args":{"procedure":"update-trip","args":{"mode":"train"}},"reason":"Updates the trip's transport mode"}}""",
        )
        assertEquals(
            AssistantServerEvent.ConfirmationRequired(
                conversationId = "conv-1",
                confirmationId = "c-1",
                toolName = "invoke_rpc",
                reason = "Updates the trip's transport mode",
                toolArgsRaw = """{"procedure":"update-trip","args":{"mode":"train"}}""",
            ),
            event,
        )
    }

    @Test
    fun `decodes confirmation required without a confirmation object`() {
        // Tolerant: a bare frame must not throw — the session drops it when
        // the confirmation id is absent.
        val event = AssistantProtocol.decodeServer(
            """{"type":"confirmation_required","conversation_id":"conv-1"}""",
        )
        assertEquals(
            AssistantServerEvent.ConfirmationRequired(
                conversationId = "conv-1",
                confirmationId = null,
                toolName = null,
                reason = null,
                toolArgsRaw = null,
            ),
            event,
        )
    }

    @Test
    fun `decodes query result`() {
        val event = AssistantProtocol.decodeServer(
            """{"type":"query_result","conversation_id":"conv-1","query":"SELECT 1","summary":"One row","row_count":1,"data":[{"n":1}]}""",
        )
        assertEquals(
            AssistantServerEvent.QueryResult(
                conversationId = "conv-1",
                query = "SELECT 1",
                summary = "One row",
                rowCount = 1,
                dataRaw = """[{"n":1}]""",
            ),
            event,
        )
    }

    @Test
    fun `decodes tool result with data`() {
        val event = AssistantProtocol.decodeServer(
            """{"type":"tool_result","conversation_id":"conv-1","message":"execute_sql","data":[{"tool":"execute_sql","result":"ok"}]}""",
        )
        assertEquals(
            AssistantServerEvent.ToolResult(
                conversationId = "conv-1",
                message = "execute_sql",
                dataRaw = """[{"tool":"execute_sql","result":"ok"}]""",
                error = null,
            ),
            event,
        )
    }

    @Test
    fun `decodes tool result with error`() {
        val event = AssistantProtocol.decodeServer(
            """{"type":"tool_result","conversation_id":"conv-1","message":"execute_sql","error":"boom"}""",
        )
        assertEquals(
            AssistantServerEvent.ToolResult(
                conversationId = "conv-1",
                message = "execute_sql",
                dataRaw = null,
                error = "boom",
            ),
            event,
        )
    }

    @Test
    fun `decodes agent transition`() {
        val event = AssistantProtocol.decodeServer(
            """{"type":"agent_transition","conversation_id":"conv-1","agent":"supervisor","agent_transition":{"from":"supervisor","to":"sql","route":"statistics","reason":"data question","page_context":"statistics"},"page_context":"statistics"}""",
        )
        assertEquals(
            AssistantServerEvent.AgentTransition(
                conversationId = "conv-1",
                agent = "supervisor",
                transition = AssistantAgentTransition(
                    from = "supervisor",
                    to = "sql",
                    route = "statistics",
                    reason = "data question",
                    pageContext = "statistics",
                ),
                pageContext = "statistics",
            ),
            event,
        )
    }

    @Test
    fun `decodes agent thought tool call`() {
        val event = AssistantProtocol.decodeServer(
            """{"type":"agent_thought","conversation_id":"conv-1","agent_thought":{"agent":"sql","kind":"tool_call","tool_name":"execute_sql","tool_args":"{\"q\":\"SELECT 1\"}"},"page_context":"statistics"}""",
        )
        assertEquals(
            AssistantServerEvent.AgentThought(
                conversationId = "conv-1",
                thought = AssistantAgentThought(
                    agent = "sql",
                    kind = "tool_call",
                    delta = null,
                    toolName = "execute_sql",
                    toolArgs = """{"q":"SELECT 1"}""",
                    plan = null,
                ),
                pageContext = "statistics",
            ),
            event,
        )
    }

    @Test
    fun `decodes agent thought reasoning with plan`() {
        val event = AssistantProtocol.decodeServer(
            """{"type":"agent_thought","conversation_id":"conv-1","agent_thought":{"agent":"supervisor","kind":"plan","delta":"route: sql","plan":{"user_language":"en","route":["sql"],"sub_questions":["q1"],"requires_synthesis":true,"is_investigative":false,"min_tool_calls":1}}}""",
        )
        assertEquals(
            AssistantServerEvent.AgentThought(
                conversationId = "conv-1",
                thought = AssistantAgentThought(
                    agent = "supervisor",
                    kind = "plan",
                    delta = "route: sql",
                    toolName = null,
                    toolArgs = null,
                    plan = AssistantAgentPlan(
                        userLanguage = "en",
                        route = listOf("sql"),
                        subQuestions = listOf("q1"),
                        requiresSynthesis = true,
                        isInvestigative = false,
                        minToolCalls = 1,
                    ),
                ),
                pageContext = null,
            ),
            event,
        )
    }

    @Test
    fun `decodes done with usage and daily quota`() {
        val event = AssistantProtocol.decodeServer(
            """{"type":"done","conversation_id":"conv-1","usage":{"prompt_tokens":100,"completion_tokens":50,"total_tokens":150,"cached_tokens":0},"matched_intent_rules":["rule-a"],"daily_quota":{"requests":{"used":3,"limit":200},"tokens":{"used":1000,"limit":100000},"resets_at":"2026-12-12T00:00:00Z"}}""",
        )
        assertEquals(
            AssistantServerEvent.Done(
                conversationId = "conv-1",
                usage = AssistantUsage(
                    promptTokens = 100,
                    completionTokens = 50,
                    totalTokens = 150,
                    cachedTokens = 0,
                ),
                cached = false,
                dailyQuota = AssistantDailyQuota(
                    requests = AssistantQuota(used = 3, limit = 200),
                    tokens = AssistantQuota(used = 1000, limit = 100000),
                    resetsAt = "2026-12-12T00:00:00Z",
                ),
                matchedIntentRulesRaw = """["rule-a"]""",
                pageContext = null,
            ),
            event,
        )
    }

    @Test
    fun `decodes done from supervisor path with page context`() {
        val event = AssistantProtocol.decodeServer(
            """{"type":"done","conversation_id":"conv-1","usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15},"daily_quota":{"requests":{"used":1,"limit":200},"tokens":{"used":20,"limit":100000}},"page_context":"trips"}""",
        )
        assertEquals(
            AssistantServerEvent.Done(
                conversationId = "conv-1",
                usage = AssistantUsage(promptTokens = 10, completionTokens = 5, totalTokens = 15, cachedTokens = null),
                cached = false,
                dailyQuota = AssistantDailyQuota(
                    requests = AssistantQuota(used = 1, limit = 200),
                    tokens = AssistantQuota(used = 20, limit = 100000),
                    resetsAt = null,
                ),
                matchedIntentRulesRaw = null,
                pageContext = "trips",
            ),
            event,
        )
    }

    @Test
    fun `decodes cached done without daily quota`() {
        // The server omits daily_quota entirely when the chatbot declares no
        // request limit or token budget.
        val event = AssistantProtocol.decodeServer(
            """{"type":"done","conversation_id":"conv-1","usage":{"prompt_tokens":1,"completion_tokens":2,"total_tokens":3},"cached":true}""",
        )
        assertEquals(
            AssistantServerEvent.Done(
                conversationId = "conv-1",
                usage = AssistantUsage(promptTokens = 1, completionTokens = 2, totalTokens = 3, cachedTokens = null),
                cached = true,
                dailyQuota = null,
                matchedIntentRulesRaw = null,
                pageContext = null,
            ),
            event,
        )
    }

    @Test
    fun `decodes done without usage`() {
        val event = AssistantProtocol.decodeServer(
            """{"type":"done","conversation_id":"conv-1"}""",
        )
        assertEquals(
            AssistantServerEvent.Done(
                conversationId = "conv-1",
                usage = null,
                cached = false,
                dailyQuota = null,
                matchedIntentRulesRaw = null,
                pageContext = null,
            ),
            event,
        )
    }

    @Test
    fun `decodes done with verifier verdict and truncation`() {
        val event = AssistantProtocol.decodeServer(
            """{"type":"done","conversation_id":"conv-1","truncated":true,"verify":{"language_ok":true,"grounding_ok":false,"issues":["stated 120 km but data shows 95 km"],"repaired":true}}""",
        )
        assertEquals(
            AssistantServerEvent.Done(
                conversationId = "conv-1",
                usage = null,
                cached = false,
                dailyQuota = null,
                matchedIntentRulesRaw = null,
                pageContext = null,
                verify = AssistantVerify(
                    languageOk = true,
                    groundingOk = false,
                    repaired = true,
                    issues = listOf("stated 120 km but data shows 95 km"),
                ),
                truncated = true,
            ),
            event,
        )
    }

    @Test
    fun `done defaults verify and truncated when absent`() {
        val event = AssistantProtocol.decodeServer(
            """{"type":"done","conversation_id":"conv-1"}""",
        ) as AssistantServerEvent.Done
        assertNull(event.verify)
        assertFalse(event.truncated)
    }

    @Test
    fun `decodes error`() {
        val event = AssistantProtocol.decodeServer(
            """{"type":"error","conversation_id":"conv-1","code":"DAILY_LIMIT","error":"Daily limit reached"}""",
        )
        assertEquals(
            AssistantServerEvent.ErrorEvent(
                conversationId = "conv-1",
                code = "DAILY_LIMIT",
                error = "Daily limit reached",
            ),
            event,
        )
    }

    @Test
    fun `decodes cancelled`() {
        val event = AssistantProtocol.decodeServer(
            """{"type":"cancelled","conversation_id":"conv-1"}""",
        )
        assertEquals(AssistantServerEvent.Cancelled(conversationId = "conv-1"), event)
    }

    @Test
    fun `decodes unknown event type tolerantly`() {
        val raw = """{"type":"some_future_event","conversation_id":"conv-1","extra":true}"""
        assertEquals(AssistantServerEvent.Unknown(type = "some_future_event", raw = raw), AssistantProtocol.decodeServer(raw))
    }

    @Test
    fun `decodes event without type as unknown`() {
        val raw = """{"conversation_id":"conv-1"}"""
        assertEquals(AssistantServerEvent.Unknown(type = null, raw = raw), AssistantProtocol.decodeServer(raw))
    }

    @Test
    fun `decodes malformed json as malformed`() {
        val raw = "not json{{"
        assertEquals(AssistantServerEvent.Malformed(raw = raw), AssistantProtocol.decodeServer(raw))
    }

    @Test
    fun `decodes event with unknown extra fields`() {
        // Future server fields must not break decoding of known events.
        val event = AssistantProtocol.decodeServer(
            """{"type":"content","conversation_id":"conv-1","delta":"hi","future_field":{"a":1}}""",
        )
        assertEquals(AssistantServerEvent.Content(conversationId = "conv-1", delta = "hi"), event)
    }

    //endregion

    //region error classification

    @Test
    fun `classifies rate limited`() {
        assertEquals(AssistantErrorCategory.RATE_LIMITED, classifyAssistantError("RATE_LIMITED"))
    }

    @Test
    fun `classifies quota codes`() {
        assertEquals(AssistantErrorCategory.QUOTA, classifyAssistantError("DAILY_LIMIT"))
        assertEquals(AssistantErrorCategory.QUOTA, classifyAssistantError("TOKEN_BUDGET"))
        // TURN_LIMIT caps turns within a conversation; it is a limit, not a
        // network failure — surfacing it as "network, retry" would be wrong.
        assertEquals(AssistantErrorCategory.QUOTA, classifyAssistantError("TURN_LIMIT"))
    }

    @Test
    fun `classifies config codes`() {
        assertEquals(AssistantErrorCategory.CONFIG, classifyAssistantError("PROVIDER_ERROR"))
        assertEquals(AssistantErrorCategory.CONFIG, classifyAssistantError("CHATBOT_NOT_FOUND"))
        assertEquals(AssistantErrorCategory.CONFIG, classifyAssistantError("CHATBOT_ERROR"))
    }

    @Test
    fun `classifies everything else as network`() {
        // AUTH_REQUIRED is intercepted by the client (refresh + retry) before
        // it ever reaches a banner; if it leaks through, network is the safe
        // bucket.
        assertEquals(AssistantErrorCategory.NETWORK, classifyAssistantError("AUTH_REQUIRED"))
        assertEquals(AssistantErrorCategory.NETWORK, classifyAssistantError("STREAM_ERROR"))
        assertEquals(AssistantErrorCategory.NETWORK, classifyAssistantError("SOMETHING_NEW"))
        assertEquals(AssistantErrorCategory.NETWORK, classifyAssistantError(null))
    }

    @Test
    fun `quota model defaults when server sends partial quota`() {
        // Defensive: a quota object missing `limit` decodes to nulls rather
        // than failing the whole event.
        val event = AssistantProtocol.decodeServer(
            """{"type":"done","conversation_id":"c","daily_quota":{"requests":{"used":2}}}""",
        ) as AssistantServerEvent.Done
        assertNull(event.dailyQuota?.tokens)
        assertEquals(2, event.dailyQuota?.requests?.used)
    }

    //endregion
}