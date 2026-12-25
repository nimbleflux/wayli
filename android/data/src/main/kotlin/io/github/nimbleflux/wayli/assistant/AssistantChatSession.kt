package io.github.nimbleflux.wayli.assistant

import io.github.nimbleflux.fluxbase.realtime.WebSocketTransport
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch

/** Outcome of an on-demand token refresh after an AUTH_REQUIRED error. */
enum class AssistantAuthRefresh {
    /** A fresh token is available; reconnect with it. */
    REFRESHED,

    /** The refresh token was definitively rejected; route to sign-in. */
    DEAD,

    /** Transient failure (network, rate limit); do not kill the session. */
    TRANSIENT,
}

/** Events an [AssistantChatSession] surfaces to the UI. */
sealed interface AssistantChatEvent {
    /** The chat is open; [conversationId] is established (fresh or resumed). */
    data class Opened(val conversationId: String) : AssistantChatEvent

    /** Server-side work in progress (supervisor steps, specialist turns). */
    data class Progress(val step: String?, val message: String?) : AssistantChatEvent

    /** One streamed fragment of the assistant's answer. */
    data class Delta(val delta: String) : AssistantChatEvent

    /** The streamed answer was withdrawn; the next delta starts fresh. */
    data class ContentReset(val conversationId: String?) : AssistantChatEvent

    /** A proposed write awaiting the user's approve/decline (2026.12.4+). */
    data class ConfirmationRequired(
        val confirmationId: String?,
        val toolName: String?,
        val reason: String?,
        /** The call's arguments as the model wrote them (compact JSON), from Fluxbase 2026.12.7. */
        val toolArgsRaw: String? = null,
    ) : AssistantChatEvent

    /**
     * The turn finished. [cached] marks a response-cache hit. [dailyQuota] is
     * null when the chatbot declares no request limit or token budget.
     * [verify] carries the supervisor verifier's verdict on investigative
     * turns; [truncated] is true when the answer hit the model's token limit
     * (both Fluxbase 2026.12.4+).
     */
    data class Done(
        val usage: AssistantUsage?,
        val dailyQuota: AssistantDailyQuota?,
        val cached: Boolean,
        val verify: AssistantVerify? = null,
        val truncated: Boolean = false,
    ) : AssistantChatEvent

    /** Server-side error, classified for the banner. */
    data class Failure(
        val category: AssistantErrorCategory,
        val code: String?,
        val message: String?,
    ) : AssistantChatEvent

    /** Generation was cancelled (by us or the server). */
    object Cancelled : AssistantChatEvent

    /** A reconnect is being attempted. */
    data class Reconnecting(val attempt: Int) : AssistantChatEvent

    /** The connection could not be (re)established after retries. */
    data class ConnectionFailed(val reason: String?) : AssistantChatEvent
}

/**
 * One live `/ai/ws` chat session with the Wayli Assistant.
 *
 * Lifecycle: [open] connects and starts (or resumes) the conversation; the
 * caller consumes [events] until [close]. Verified protocol facts this class
 * is built around:
 *
 * - Auth happens at HTTP upgrade with a fresh token; a signature-valid but
 *   expired token degrades to *anonymous* server-side, so the URL provider
 *   must hand out a current token ([wsUrlProvider]).
 * - `AUTH_REQUIRED` triggers exactly one [refreshAuthToken] call; on success
 *   the session reconnects with the fresh token and resumes the same
 *   conversation.
 * - The server does NOT replay on reconnect: every (re)connect re-sends
 *   `start_chat` with the known [conversationId]. Up to
 *   [RECONNECT_ATTEMPTS] automatic retries, [RECONNECT_DELAY_MS] apart,
 *   mirroring the web client.
 *
 * Reasoning/tool-call events (agent_thought, agent_transition) and query
 * results are decoded by [AssistantProtocol] but not forwarded — the MVP UI
 * shows a progress indicator only; surfacing them is phase 2.
 */
class AssistantChatSession(
    private val transport: WebSocketTransport,
    private val scope: CoroutineScope,
    /** Builds the WS upgrade URL with a fresh token; null when signed out. */
    private val wsUrlProvider: suspend () -> String?,
    /** One-shot recovery for AUTH_REQUIRED. */
    private val refreshAuthToken: suspend () -> AssistantAuthRefresh,
    /** Definitive dead session — the UI layer routes to sign-in. */
    private val onSessionDead: () -> Unit = {},
) {

    private companion object {
        const val RECONNECT_ATTEMPTS = 3
        const val RECONNECT_DELAY_MS = 1_000L

        // KtorWebSocketTransport completes the handshake asynchronously; wait
        // up to ~3s for isConnected before the first send.
        const val HANDSHAKE_TIMEOUT_MS = 3_000L
        const val HANDSHAKE_POLL_MS = 50L
    }

    private val _events = MutableSharedFlow<AssistantChatEvent>(extraBufferCapacity = 64)

    /** Event stream; collect from the UI layer's scope. */
    val events = _events.asSharedFlow()

    /** The live conversation, once `chat_started` has arrived. */
    var conversationId: String? = null
        private set

    private var collector: Job? = null
    private var closedIntentionally = false
    private var authRetried = false
    private var reconnectAttempts = 0

    /**
     * Bumped on every (re)connect. A collector only acts on its connection's
     * end if it is still the current generation — otherwise tearing down a
     * previous connection (connect() resets it, AUTH re-connect, manual
     * re-connect) would schedule a spurious reconnect.
     */
    private var generation = 0
    private var reconnectPending = false

    /**
     * Connect and start the conversation. [resumeConversationId] resumes an
     * existing conversation (ownership-checked server-side); null starts a
     * fresh one.
     */
    suspend fun open(resumeConversationId: String? = null) {
        closedIntentionally = false
        conversationId = resumeConversationId
        connectAndStart()
    }

    /**
     * Start a fresh conversation on the same connection machinery: the next
     * `start_chat` carries no conversation id. Used by the new-conversation
     * button and by the ownership-mismatch fallback.
     */
    suspend fun startNewConversation() {
        conversationId = null
        authRetried = false
        reconnectAttempts = 0
        reconnectPending = false
        connectAndStart()
    }

    /**
     * Send user content. Requires an open conversation — the UI gates input
     * until [AssistantChatEvent.Opened] has been seen; a send before that is
     * a no-op rather than a protocol violation.
     */
    suspend fun send(content: String, pageContext: String? = null) {
        val conversation = conversationId ?: return
        sendWhenReady(generation, AssistantClientMessage.Message(conversation, content, pageContext))
    }

    /** Cancel the generation in progress. Best-effort: never throws. */
    suspend fun cancel() {
        if (!transport.isConnected) return
        runCatching {
            transport.send(AssistantProtocol.encodeClient(AssistantClientMessage.Cancel(conversationId)))
        }
    }

    /**
     * Answer a confirmation_required event: whether the user approves the
     * proposed write. Without a live connection the answer is dropped — the
     * server times out the question and does not run the write.
     */
    suspend fun confirm(confirmationId: String?, approved: Boolean) {
        if (!transport.isConnected || confirmationId == null) return
        val message = AssistantClientMessage.Confirm(conversationId, confirmationId, approved)
        runCatching { transport.send(AssistantProtocol.encodeClient(message)) }
    }

    /** End the session for good; no reconnects follow. */
    fun close() {
        closedIntentionally = true
        collector?.cancel()
        collector = null
        transport.close()
    }

    //region connection lifecycle

    private suspend fun connectAndStart() {
        val url = wsUrlProvider()
        if (url == null) {
            _events.emit(AssistantChatEvent.ConnectionFailed("Not signed in"))
            return
        }
        generation += 1
        val myGeneration = generation
        val flow = try {
            transport.connect(url)
        } catch (t: Throwable) {
            if (t is CancellationException) throw t
            scheduleReconnect(myGeneration, "connect failed: ${t.message}")
            return
        }
        collector?.cancel()
        collector = scope.launch {
            try {
                flow.collect { text -> handleServerText(text) }
                // Channel completed cleanly: the server closed the socket.
                if (!closedIntentionally) scheduleReconnect(myGeneration, "server closed the connection")
            } catch (t: Throwable) {
                if (t is CancellationException) throw t
                if (!closedIntentionally) {
                    scheduleReconnect(myGeneration, "transport failure: ${t.message}")
                }
            }
        }
        sendWhenReady(myGeneration, AssistantClientMessage.StartChat(conversationId = conversationId))
    }

    /**
     * Wait for the handshake to complete, then send. A failure to connect or
     * send within the handshake window is treated as a transport failure and
     * feeds the reconnect budget.
     */
    private suspend fun sendWhenReady(generation: Int, message: AssistantClientMessage) {
        val text = AssistantProtocol.encodeClient(message)
        var waitedMs = 0L
        while (waitedMs < HANDSHAKE_TIMEOUT_MS) {
            if (transport.isConnected) {
                val result = runCatching { transport.send(text) }
                if (result.isFailure) {
                    scheduleReconnect(generation, "send failed: ${result.exceptionOrNull()?.message}")
                }
                return
            }
            delay(HANDSHAKE_POLL_MS)
            waitedMs += HANDSHAKE_POLL_MS
        }
        scheduleReconnect(generation, "handshake timed out")
    }

    private fun scheduleReconnect(fromGeneration: Int, reason: String?) {
        if (closedIntentionally) return
        if (fromGeneration != generation) return // a newer connection superseded this one
        if (reconnectPending) return
        if (reconnectAttempts >= RECONNECT_ATTEMPTS) {
            reconnectPending = false
            scope.launch {
                _events.emit(AssistantChatEvent.ConnectionFailed(reason))
            }
            return
        }
        reconnectAttempts += 1
        reconnectPending = true
        val attempt = reconnectAttempts
        scope.launch {
            _events.emit(AssistantChatEvent.Reconnecting(attempt))
            delay(RECONNECT_DELAY_MS)
            reconnectPending = false
            if (!closedIntentionally && fromGeneration == generation) connectAndStart()
        }
    }

    //endregion

    //region server event handling

    private suspend fun handleServerText(text: String) {
        when (val event = AssistantProtocol.decodeServer(text)) {
            is AssistantServerEvent.ChatStarted -> {
                conversationId = event.conversationId
                reconnectAttempts = 0
                authRetried = false
                _events.emit(AssistantChatEvent.Opened(event.conversationId))
            }
            is AssistantServerEvent.Progress ->
                _events.emit(AssistantChatEvent.Progress(event.step, event.message))
            is AssistantServerEvent.Content ->
                event.delta?.let { _events.emit(AssistantChatEvent.Delta(it)) }
            is AssistantServerEvent.ContentReset ->
                _events.emit(AssistantChatEvent.ContentReset(event.conversationId))
            is AssistantServerEvent.ConfirmationRequired ->
                _events.emit(
                    AssistantChatEvent.ConfirmationRequired(
                        event.confirmationId, event.toolName, event.reason,
                        toolArgsRaw = event.toolArgsRaw,
                    ),
                )
            is AssistantServerEvent.Done ->
                _events.emit(
                    AssistantChatEvent.Done(
                        event.usage, event.dailyQuota, event.cached,
                        verify = event.verify,
                        truncated = event.truncated,
                    ),
                )
            is AssistantServerEvent.Cancelled ->
                _events.emit(AssistantChatEvent.Cancelled)
            is AssistantServerEvent.ErrorEvent -> handleError(event.code, event.error)
            // Reasoning/tool/query events are decoded but not surfaced in MVP.
            is AssistantServerEvent.QueryResult,
            is AssistantServerEvent.ToolResult,
            is AssistantServerEvent.AgentTransition,
            is AssistantServerEvent.AgentThought,
            is AssistantServerEvent.Unknown,
            is AssistantServerEvent.Malformed,
            -> Unit
        }
    }

    private suspend fun handleError(code: String?, message: String?) {
        if (code == "AUTH_REQUIRED" && !authRetried) {
            authRetried = true
            when (refreshAuthToken()) {
                AssistantAuthRefresh.REFRESHED -> {
                    // One refresh-and-retry: reconnect with the fresh token and
                    // resume the same conversation (start_chat carries the id).
                    connectAndStart()
                }
                AssistantAuthRefresh.DEAD -> {
                    onSessionDead()
                    _events.emit(AssistantChatEvent.ConnectionFailed("Session expired"))
                }
                AssistantAuthRefresh.TRANSIENT ->
                    _events.emit(
                        AssistantChatEvent.Failure(AssistantErrorCategory.NETWORK, code, message),
                    )
            }
            return
        }
        _events.emit(
            AssistantChatEvent.Failure(classifyAssistantError(code), code, message),
        )
    }

    //endregion
}