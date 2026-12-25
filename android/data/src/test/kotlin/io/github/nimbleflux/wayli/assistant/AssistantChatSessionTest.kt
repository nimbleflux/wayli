package io.github.nimbleflux.wayli.assistant

import io.github.nimbleflux.fluxbase.realtime.WebSocketTransport
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/**
 * Behaviour tests for the chat session against a fake transport: the connect
 * sequence, the AUTH_REQUIRED refresh-and-retry, the reconnect budget with
 * conversation resume (the server does not replay), cancellation, and the
 * event mapping. No MockK — the transport SPI is the seam.
 */
class AssistantChatSessionTest {

    private class FakeTransport : WebSocketTransport {
        val sent = mutableListOf<String>()
        val connectedUrls = mutableListOf<String>()
        private var channel: Channel<String>? = null

        override var isConnected: Boolean = false
            private set

        override fun connect(url: String): Flow<String> {
            // Mirrors KtorWebSocketTransport: connecting resets any prior connection.
            channel?.close()
            val ch = Channel<String>(Channel.UNLIMITED)
            channel = ch
            isConnected = true
            connectedUrls += url
            return ch.receiveAsFlow()
        }

        override suspend fun send(text: String) {
            check(isConnected) { "send while disconnected" }
            sent += text
        }

        override fun close() {
            isConnected = false
            channel?.close()
            channel = null
        }

        fun serverSend(text: String) {
            channel?.trySend(text)
        }

        fun serverClose() {
            channel?.close()
            isConnected = false
        }
    }

    private class Harness(
        val transport: FakeTransport = FakeTransport(),
        var url: String? = "wss://instance.example.com/ai/ws?token=t",
        var authRefresh: AssistantAuthRefresh = AssistantAuthRefresh.REFRESHED,
    ) {
        var refreshCalls = 0
        var sessionDeadCalls = 0

        fun session(scope: kotlinx.coroutines.CoroutineScope) = AssistantChatSession(
            transport = transport,
            scope = scope,
            wsUrlProvider = { url },
            refreshAuthToken = {
                refreshCalls += 1
                authRefresh
            },
            onSessionDead = { sessionDeadCalls += 1 },
        )
    }

    private fun kotlinx.coroutines.test.TestScope.collectEvents(
        session: AssistantChatSession,
        sink: MutableList<AssistantChatEvent>,
    ) {
        // backgroundScope: the collector suspends forever on the event stream
        // and must not block test completion.
        backgroundScope.launch(start = CoroutineStart.UNDISPATCHED) {
            session.events.collect { sink += it }
        }
    }

    @Test
    fun `open connects and starts a fresh chat`() = runTest {
        val h = Harness()
        val session = h.session(backgroundScope)
        val events = mutableListOf<AssistantChatEvent>()
        collectEvents(session, events)

        session.open()
        runCurrent()

        assertEquals(listOf("wss://instance.example.com/ai/ws?token=t"), h.transport.connectedUrls)
        assertEquals(
            """{"type":"start_chat","chatbot":"wayli-assistant","namespace":"wayli"}""",
            h.transport.sent.single(),
        )
        assertTrue(events.isEmpty()) // chat_started has not arrived yet
    }

    @Test
    fun `open without a session fails cleanly`() = runTest {
        val h = Harness(url = null)
        val session = h.session(backgroundScope)
        val events = mutableListOf<AssistantChatEvent>()
        collectEvents(session, events)

        session.open()
        runCurrent()

        assertEquals(1, events.size)
        assertTrue(events.single() is AssistantChatEvent.ConnectionFailed)
        assertTrue(h.transport.connectedUrls.isEmpty())
    }

    @Test
    fun `chat started emits Opened and enables sending`() = runTest {
        val h = Harness()
        val session = h.session(backgroundScope)
        val events = mutableListOf<AssistantChatEvent>()
        collectEvents(session, events)
        session.open()
        runCurrent()

        h.transport.serverSend("""{"type":"chat_started","conversation_id":"conv-9","chatbot":"wayli-assistant"}""")
        runCurrent()

        assertEquals("conv-9", session.conversationId)
        assertEquals(listOf<AssistantChatEvent>(AssistantChatEvent.Opened("conv-9")), events)
    }

    @Test
    fun `send before opened is a no-op`() = runTest {
        val h = Harness()
        val session = h.session(backgroundScope)
        session.open()
        runCurrent()

        session.send("too early")
        runCurrent()

        // Only the start_chat handshake message; no message frame.
        assertEquals(1, h.transport.sent.size)
    }

    @Test
    fun `streams deltas and completes the turn with quota`() = runTest {
        val h = Harness()
        val session = h.session(backgroundScope)
        val events = mutableListOf<AssistantChatEvent>()
        collectEvents(session, events)
        session.open()
        runCurrent()
        h.transport.serverSend("""{"type":"chat_started","conversation_id":"conv-1"}""")
        runCurrent()

        session.send("How far did I travel?", pageContext = "trips")
        runCurrent()
        assertEquals(
            """{"type":"message","conversation_id":"conv-1","content":"How far did I travel?","page_context":"trips"}""",
            h.transport.sent.last(),
        )

        h.transport.serverSend("""{"type":"progress","conversation_id":"conv-1","step":"thinking","message":"Thinking…"}""")
        h.transport.serverSend("""{"type":"content","conversation_id":"conv-1","delta":"You traveled "}""")
        h.transport.serverSend("""{"type":"content","conversation_id":"conv-1","delta":"120 km."}""")
        h.transport.serverSend(
            """{"type":"done","conversation_id":"conv-1","usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15},"daily_quota":{"requests":{"used":2,"limit":200},"tokens":{"used":500,"limit":100000},"resets_at":"2026-12-12T00:00:00Z"}}""",
        )
        runCurrent()

        assertEquals(
            listOf<AssistantChatEvent>(
                AssistantChatEvent.Opened("conv-1"),
                AssistantChatEvent.Progress("thinking", "Thinking…"),
                AssistantChatEvent.Delta("You traveled "),
                AssistantChatEvent.Delta("120 km."),
                AssistantChatEvent.Done(
                    usage = AssistantUsage(10, 5, 15, null),
                    dailyQuota = AssistantDailyQuota(
                        AssistantQuota(2, 200),
                        AssistantQuota(500, 100000),
                        "2026-12-12T00:00:00Z",
                    ),
                    cached = false,
                ),
            ),
            events,
        )
    }

    @Test
    fun `cancel sends a cancel frame`() = runTest {
        val h = Harness()
        val session = h.session(backgroundScope)
        session.open()
        runCurrent()
        h.transport.serverSend("""{"type":"chat_started","conversation_id":"conv-1"}""")
        runCurrent()

        session.cancel()
        runCurrent()

        assertEquals("""{"type":"cancel","conversation_id":"conv-1"}""", h.transport.sent.last())
    }

    @Test
    fun `confirm sends an approve frame with the conversation id`() = runTest {
        val h = Harness()
        val session = h.session(backgroundScope)
        session.open()
        runCurrent()
        h.transport.serverSend("""{"type":"chat_started","conversation_id":"conv-1"}""")
        runCurrent()

        session.confirm(confirmationId = "c-1", approved = true)
        runCurrent()

        assertEquals(
            """{"type":"confirm","conversation_id":"conv-1","confirmation_id":"c-1","approve":true}""",
            h.transport.sent.last(),
        )
    }

    @Test
    fun `confirm decline sends approve false`() = runTest {
        val h = Harness()
        val session = h.session(backgroundScope)
        session.open()
        runCurrent()
        h.transport.serverSend("""{"type":"chat_started","conversation_id":"conv-1"}""")
        runCurrent()

        session.confirm(confirmationId = "c-1", approved = false)
        runCurrent()

        assertEquals(
            """{"type":"confirm","conversation_id":"conv-1","confirmation_id":"c-1","approve":false}""",
            h.transport.sent.last(),
        )
    }

    @Test
    fun `confirm without a connection or id is dropped`() = runTest {
        val h = Harness()
        val session = h.session(backgroundScope)
        // Not opened yet: no socket.
        session.confirm(confirmationId = "c-1", approved = true)

        session.open()
        runCurrent()
        h.transport.serverSend("""{"type":"chat_started","conversation_id":"conv-1"}""")
        runCurrent()
        // A null id (tolerant decode of a bare frame) must not produce a frame.
        session.confirm(confirmationId = null, approved = true)
        runCurrent()

        assertEquals(1, h.transport.sent.size) // only start_chat
    }

    @Test
    fun `auth required triggers exactly one refresh and a resume reconnect`() = runTest {
        val h = Harness()
        val session = h.session(backgroundScope)
        val events = mutableListOf<AssistantChatEvent>()
        collectEvents(session, events)
        session.open()
        runCurrent()
        h.transport.serverSend("""{"type":"chat_started","conversation_id":"conv-5"}""")
        runCurrent()
        h.url = "wss://instance.example.com/ai/ws?token=fresh"

        h.transport.serverSend("""{"type":"error","conversation_id":"conv-5","code":"AUTH_REQUIRED","error":"auth"}""")
        runCurrent()

        assertEquals(1, h.refreshCalls)
        // Reconnected with the fresh token and resumed the same conversation.
        assertEquals(
            listOf(
                "wss://instance.example.com/ai/ws?token=t",
                "wss://instance.example.com/ai/ws?token=fresh",
            ),
            h.transport.connectedUrls,
        )
        assertEquals(
            """{"type":"start_chat","chatbot":"wayli-assistant","namespace":"wayli","conversation_id":"conv-5"}""",
            h.transport.sent.last(),
        )
        // No spurious reconnect was scheduled by the superseded connection.
        advanceTimeBy(5_000)
        runCurrent()
        assertEquals(2, h.transport.connectedUrls.size)
        assertEquals(1, h.refreshCalls)
    }

    @Test
    fun `auth required with dead session fires the expiry hook`() = runTest {
        val h = Harness(authRefresh = AssistantAuthRefresh.DEAD)
        val session = h.session(backgroundScope)
        val events = mutableListOf<AssistantChatEvent>()
        collectEvents(session, events)
        session.open()
        runCurrent()
        h.transport.serverSend("""{"type":"chat_started","conversation_id":"conv-5"}""")
        runCurrent()

        h.transport.serverSend("""{"type":"error","conversation_id":"conv-5","code":"AUTH_REQUIRED","error":"auth"}""")
        runCurrent()

        assertEquals(1, h.sessionDeadCalls)
        assertTrue(events.any { it is AssistantChatEvent.ConnectionFailed })
        // The dead connection did not schedule a reconnect.
        advanceTimeBy(5_000)
        runCurrent()
        assertEquals(1, h.transport.connectedUrls.size)
    }

    @Test
    fun `server close reconnects with the same conversation and resets the budget on success`() = runTest {
        val h = Harness()
        val session = h.session(backgroundScope)
        val events = mutableListOf<AssistantChatEvent>()
        collectEvents(session, events)
        session.open()
        runCurrent()
        h.transport.serverSend("""{"type":"chat_started","conversation_id":"conv-7"}""")
        runCurrent()

        h.transport.serverClose()
        runCurrent()
        assertTrue(events.any { it is AssistantChatEvent.Reconnecting && it.attempt == 1 })

        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(2, h.transport.connectedUrls.size)
        assertEquals(
            """{"type":"start_chat","chatbot":"wayli-assistant","namespace":"wayli","conversation_id":"conv-7"}""",
            h.transport.sent.last(),
        )

        // Success resets the reconnect budget: two more drops still reconnect.
        h.transport.serverSend("""{"type":"chat_started","conversation_id":"conv-7"}""")
        runCurrent()
        h.transport.serverClose()
        runCurrent()
        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(3, h.transport.connectedUrls.size)
    }

    @Test
    fun `gives up after three reconnect attempts`() = runTest {
        val h = Harness()
        val session = h.session(backgroundScope)
        val events = mutableListOf<AssistantChatEvent>()
        collectEvents(session, events)
        session.open()
        runCurrent()
        h.transport.serverSend("""{"type":"chat_started","conversation_id":"conv-1"}""")
        runCurrent()

        repeat(4) {
            h.transport.serverClose()
            runCurrent()
            advanceTimeBy(1_000)
            runCurrent()
        }

        assertTrue(
            events.filterIsInstance<AssistantChatEvent.ConnectionFailed>().isNotEmpty(),
            "expected a terminal ConnectionFailed, got $events",
        )
        // Initial connect + 3 retries.
        assertEquals(4, h.transport.connectedUrls.size)
    }

    @Test
    fun `classified failures reach the event stream`() = runTest {
        val h = Harness()
        val session = h.session(backgroundScope)
        val events = mutableListOf<AssistantChatEvent>()
        collectEvents(session, events)
        session.open()
        runCurrent()
        h.transport.serverSend("""{"type":"chat_started","conversation_id":"conv-1"}""")
        runCurrent()

        h.transport.serverSend("""{"type":"error","conversation_id":"conv-1","code":"DAILY_LIMIT","error":"Daily limit reached"}""")
        h.transport.serverSend("""{"type":"error","conversation_id":"conv-1","code":"PROVIDER_ERROR","error":"AI provider not available"}""")
        h.transport.serverSend("""{"type":"error","conversation_id":"conv-1","code":"STREAM_ERROR","error":"stream broke"}""")
        runCurrent()

        val failures = events.filterIsInstance<AssistantChatEvent.Failure>()
        assertEquals(3, failures.size)
        assertEquals(AssistantErrorCategory.QUOTA, failures[0].category)
        assertEquals(AssistantErrorCategory.CONFIG, failures[1].category)
        assertEquals(AssistantErrorCategory.NETWORK, failures[2].category)
    }

    @Test
    fun `open with a resume id carries it in start chat`() = runTest {
        val h = Harness()
        val session = h.session(backgroundScope)
        session.open(resumeConversationId = "conv-42")
        runCurrent()

        assertEquals(
            """{"type":"start_chat","chatbot":"wayli-assistant","namespace":"wayli","conversation_id":"conv-42"}""",
            h.transport.sent.single(),
        )
        assertEquals("conv-42", session.conversationId)
    }

    @Test
    fun `start new conversation reconnects without a conversation id`() = runTest {
        val h = Harness()
        val session = h.session(backgroundScope)
        session.open()
        runCurrent()
        h.transport.serverSend("""{"type":"chat_started","conversation_id":"conv-1"}""")
        runCurrent()

        session.startNewConversation()
        runCurrent()

        assertEquals(2, h.transport.connectedUrls.size)
        assertEquals(
            """{"type":"start_chat","chatbot":"wayli-assistant","namespace":"wayli"}""",
            h.transport.sent.last(),
        )
        assertNull(session.conversationId)
    }

    @Test
    fun `close ends the session without reconnecting`() = runTest {
        val h = Harness()
        val session = h.session(backgroundScope)
        session.open()
        runCurrent()
        h.transport.serverSend("""{"type":"chat_started","conversation_id":"conv-1"}""")
        runCurrent()

        session.close()
        h.transport.serverClose()
        runCurrent()
        advanceTimeBy(5_000)
        runCurrent()

        assertEquals(1, h.transport.connectedUrls.size)
        assertFalse(h.transport.isConnected)
    }

    @Test
    fun `unknown and malformed server messages are ignored`() = runTest {
        val h = Harness()
        val session = h.session(backgroundScope)
        val events = mutableListOf<AssistantChatEvent>()
        collectEvents(session, events)
        session.open()
        runCurrent()
        h.transport.serverSend("""{"type":"chat_started","conversation_id":"conv-1"}""")
        runCurrent()
        events.clear()

        h.transport.serverSend("""{"type":"some_future_event","conversation_id":"conv-1"}""")
        h.transport.serverSend("not json{{")
        runCurrent()

        assertTrue(events.isEmpty())
        assertEquals("conv-1", session.conversationId) // unchanged by the ignored frames
    }

    @Test
    fun `content reset and confirmation required are forwarded`() = runTest {
        val h = Harness()
        val session = h.session(backgroundScope)
        val events = mutableListOf<AssistantChatEvent>()
        collectEvents(session, events)
        session.open()
        runCurrent()
        h.transport.serverSend("""{"type":"chat_started","conversation_id":"conv-1"}""")
        runCurrent()
        events.clear()

        h.transport.serverSend(
            """{"type":"confirmation_required","conversation_id":"conv-1","confirmation":{"confirmation_id":"c-9","tool_name":"invoke_rpc","reason":"Updates the trip","tool_args":{"name":"create-trip","params":{"title":"Paris"}}}}""",
        )
        h.transport.serverSend("""{"type":"content_reset","conversation_id":"conv-1"}""")
        runCurrent()

        assertEquals(
            listOf<AssistantChatEvent>(
                AssistantChatEvent.ConfirmationRequired(
                    confirmationId = "c-9",
                    toolName = "invoke_rpc",
                    reason = "Updates the trip",
                    // The card reads the proposal from these (Fluxbase 2026.12.7 sends them).
                    toolArgsRaw = """{"name":"create-trip","params":{"title":"Paris"}}""",
                ),
                AssistantChatEvent.ContentReset("conv-1"),
            ),
            events,
        )
    }

    @Test
    fun `done carries the verifier verdict and truncation`() = runTest {
        val h = Harness()
        val session = h.session(backgroundScope)
        val events = mutableListOf<AssistantChatEvent>()
        collectEvents(session, events)
        session.open()
        runCurrent()
        h.transport.serverSend("""{"type":"chat_started","conversation_id":"conv-1"}""")
        runCurrent()
        events.clear()

        h.transport.serverSend(
            """{"type":"done","conversation_id":"conv-1","truncated":true,"verify":{"language_ok":true,"grounding_ok":false,"repaired":true}}""",
        )
        runCurrent()

        val done = events.single() as AssistantChatEvent.Done
        assertTrue(done.truncated)
        assertEquals(
            AssistantVerify(languageOk = true, groundingOk = false, repaired = true, issues = null),
            done.verify,
        )
    }
}