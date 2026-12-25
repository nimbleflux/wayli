package io.github.nimbleflux.wayli.feature.assistant

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.github.nimbleflux.fluxbase.FluxbaseClient
import io.github.nimbleflux.fluxbase.realtime.KtorWebSocketTransport
import io.github.nimbleflux.wayli.assistant.AssistantAuthRefresh
import io.github.nimbleflux.wayli.assistant.AssistantChatEvent
import io.github.nimbleflux.wayli.assistant.AssistantChatSession
import io.github.nimbleflux.wayli.assistant.AssistantConversationRepository
import io.github.nimbleflux.wayli.assistant.AssistantDailyQuota
import io.github.nimbleflux.wayli.assistant.AssistantErrorCategory
import io.github.nimbleflux.wayli.assistant.AssistantUsageRepository
import io.github.nimbleflux.wayli.assistant.AssistantVerify
import io.github.nimbleflux.wayli.session.InstanceManager
import io.github.nimbleflux.wayli.session.SessionExpiryBus
import io.github.nimbleflux.wayli.session.isSessionDeadError
import java.net.URLEncoder
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** Connection state of the assistant chat. */
enum class AssistantChatStatus { CONNECTING, OPEN, RECONNECTING, FAILED }

/** One chat message as rendered by [AssistantScreen]. */
data class AssistantUiMessage(
    val id: Int,
    val role: Role,
    val text: String,
    val streaming: Boolean = false,
    /** True when the answer hit the model's token limit (2026.12.4+). */
    val truncated: Boolean = false,
    /** Verifier verdict on investigative turns; null when not checked. */
    val verify: AssistantVerify? = null,
) {
    enum class Role { USER, ASSISTANT }
}

/** A surfaced chat error (banner), categorised like the protocol errors. */
data class AssistantChatError(
    val category: AssistantErrorCategory,
    val code: String? = null,
    val message: String,
) {
    /** Retry re-sends the last user message — only for transient failures. */
    val isRetryable: Boolean
        get() = category == AssistantErrorCategory.RATE_LIMITED ||
            category == AssistantErrorCategory.NETWORK
}

/**
 * Drives one assistant chat session: maps [AssistantChatEvent]s onto UI
 * state and owns the WebSocket session lifecycle (opened with the screen,
 * closed with it).
 *
 * Token handling follows the verified protocol quirk: a signature-valid but
 * expired token degrades to *anonymous* server-side, so the connect URL is
 * always built from a fresh token (proactive refresh when close to expiry),
 * and AUTH_REQUIRED triggers exactly one refresh-and-reconnect. A dead
 * refresh token fires [SessionExpiryBus] — the nav host routes to sign-in;
 * the chat screen never builds its own recovery.
 */
@HiltViewModel
class AssistantChatViewModel @Inject constructor(
    private val client: FluxbaseClient,
    private val instanceManager: InstanceManager,
    private val usageRepository: AssistantUsageRepository,
    private val conversationRepository: AssistantConversationRepository,
) : ViewModel() {

    private companion object {
        /** Refresh this far ahead of expiry so the connect never degrades. */
        const val FRESH_TOKEN_MARGIN_MS = 60_000L
    }

    private val session = AssistantChatSession(
        transport = KtorWebSocketTransport(),
        scope = viewModelScope,
        wsUrlProvider = { buildWsUrl(freshToken()) },
        refreshAuthToken = { refreshAuthToken() },
        onSessionDead = { SessionExpiryBus.fire() },
    )

    private var nextMessageId = 0

    private val _messages = MutableStateFlow<List<AssistantUiMessage>>(emptyList())
    val messages: StateFlow<List<AssistantUiMessage>> = _messages.asStateFlow()

    private val _status = MutableStateFlow(AssistantChatStatus.CONNECTING)
    val status: StateFlow<AssistantChatStatus> = _status.asStateFlow()

    /** Human-readable current step while the server works ("Thinking…"). */
    private val _progressStep = MutableStateFlow<String?>(null)
    val progressStep: StateFlow<String?> = _progressStep.asStateFlow()

    /** True while an assistant turn is in flight (drives the stop button). */
    private val _isTurnActive = MutableStateFlow(false)
    val isTurnActive: StateFlow<Boolean> = _isTurnActive.asStateFlow()

    private val _error = MutableStateFlow<AssistantChatError?>(null)
    val error: StateFlow<AssistantChatError?> = _error.asStateFlow()

    /**
     * Daily quota for the strip: seeded from the usage REST endpoint on
     * open, then refreshed from each turn's `done` payload. Null until the
     * first successful read (the strip stays hidden).
     */
    private val _dailyQuota = MutableStateFlow<AssistantDailyQuota?>(null)
    val dailyQuota: StateFlow<AssistantDailyQuota?> = _dailyQuota.asStateFlow()

    /**
     * A proposed write awaiting the user's approve/decline (Fluxbase
     * 2026.12.4+, chatbot @fluxbase:confirm-actions). Cleared when the turn
     * ends so a stale question can never be answered late.
     */
    private val _pendingConfirmation = MutableStateFlow<AssistantChatEvent.ConfirmationRequired?>(null)
    val pendingConfirmation: StateFlow<AssistantChatEvent.ConfirmationRequired?> =
        _pendingConfirmation.asStateFlow()

    /** Answer the pending confirmation; the server runs the write only on approve. */
    fun confirm(approved: Boolean) {
        val request = _pendingConfirmation.value ?: return
        viewModelScope.launch {
            session.confirm(request.confirmationId, approved)
            _pendingConfirmation.value = null
        }
    }

    /** The last user message, for the retry affordance. */
    private var lastSentContent: String? = null

    /** The conversation resumed on open, when one existed (FORBIDDEN fallback). */
    private var resumedConversationId: String? = null

    init {
        viewModelScope.launch {
            session.events.collect { handleEvent(it) }
        }
        viewModelScope.launch {
            // Continuity: resume the most recent conversation when there is
            // one. History loads before the socket so the bubbles are in
            // place by the time the chat opens.
            val latest = conversationRepository.latestConversationId()
            if (latest != null) {
                resumedConversationId = latest
                conversationRepository.messages(latest)?.let { persisted ->
                    val mapped = mapPersistedMessages(persisted)
                    _messages.value = mapped
                    nextMessageId = mapped.size
                }
            }
            session.open(resumeConversationId = latest)
        }
        viewModelScope.launch { _dailyQuota.value = usageRepository.fetchDailyQuota() }
    }

    /** Start over: drop the current conversation, history included. */
    fun newConversation() {
        resumedConversationId = null
        lastSentContent = null
        _messages.value = emptyList()
        nextMessageId = 0
        _error.value = null
        _progressStep.value = null
        _isTurnActive.value = false
        _status.value = AssistantChatStatus.CONNECTING
        viewModelScope.launch { session.startNewConversation() }
    }

    fun send(content: String) {
        val text = content.trim()
        if (text.isEmpty()) return
        _error.value = null
        lastSentContent = text
        _messages.update { it + AssistantUiMessage(nextMessageId++, AssistantUiMessage.Role.USER, text) }
        _isTurnActive.value = true
        viewModelScope.launch { session.send(text, pageContext = AssistantContextBus.current.value) }
    }

    /** Re-send the last user message (banner retry). No duplicate bubble. */
    fun retryLast() {
        val content = lastSentContent ?: return
        _error.value = null
        _isTurnActive.value = true
        viewModelScope.launch { session.send(content, pageContext = AssistantContextBus.current.value) }
    }

    fun stop() {
        viewModelScope.launch { session.cancel() }
        _pendingConfirmation.value = null
    }

    override fun onCleared() {
        session.close()
        super.onCleared()
    }

    //region event mapping

    private fun handleEvent(event: AssistantChatEvent) {
        when (event) {
            is AssistantChatEvent.Opened -> {
                _status.value = AssistantChatStatus.OPEN
                _error.value = null
            }
            is AssistantChatEvent.Progress -> _progressStep.value = event.message ?: event.step
            is AssistantChatEvent.Delta -> {
                _progressStep.value = null
                _messages.update { list ->
                    val last = list.lastOrNull()
                    if (last != null && last.role == AssistantUiMessage.Role.ASSISTANT && last.streaming) {
                        list.dropLast(1) + last.copy(text = last.text + event.delta)
                    } else {
                        list + AssistantUiMessage(
                            nextMessageId++, AssistantUiMessage.Role.ASSISTANT, event.delta, streaming = true,
                        )
                    }
                }
            }
            is AssistantChatEvent.ContentReset -> {
                // The server withdrew the streamed answer (fallback or a
                // failed-verification repair). Clear the in-flight bubble so
                // the replacement streams into an empty one.
                _messages.update { list ->
                    val last = list.lastOrNull()
                    if (last != null && last.role == AssistantUiMessage.Role.ASSISTANT && last.streaming) {
                        list.dropLast(1) + last.copy(text = "")
                    } else {
                        list
                    }
                }
            }
            is AssistantChatEvent.ConfirmationRequired -> {
                _pendingConfirmation.value = event
            }
            is AssistantChatEvent.Done -> {
                event.dailyQuota?.let { _dailyQuota.value = it }
                _pendingConfirmation.value = null
                // Surface the 2026.12.4 turn verdicts on the bubble: a
                // token-truncated answer and the verifier's grounding result
                // (a repaired answer says so instead of silently rewriting).
                if (event.truncated || event.verify != null) {
                    _messages.update { list ->
                        val last = list.lastOrNull()
                        if (last != null && last.role == AssistantUiMessage.Role.ASSISTANT) {
                            list.dropLast(1) + last.copy(
                                truncated = event.truncated,
                                verify = event.verify,
                            )
                        } else {
                            list
                        }
                    }
                }
                endTurn()
            }
            is AssistantChatEvent.Cancelled -> {
                _pendingConfirmation.value = null
                endTurn()
            }
            is AssistantChatEvent.Failure -> {
                if (event.code == "FORBIDDEN" && resumedConversationId != null) {
                    // Ownership mismatch (e.g. signed in as another user
                    // since the conversation was created): degrade to a fresh
                    // conversation instead of an error screen.
                    newConversation()
                    return
                }
                _error.value = AssistantChatError(
                    category = event.category,
                    code = event.code,
                    message = event.message ?: failureText(event.category, event.code),
                )
                endTurn()
            }
            is AssistantChatEvent.Reconnecting -> _status.value = AssistantChatStatus.RECONNECTING
            is AssistantChatEvent.ConnectionFailed -> {
                _status.value = AssistantChatStatus.FAILED
                _error.value = AssistantChatError(
                    category = AssistantErrorCategory.NETWORK,
                    message = event.reason ?: "Couldn't reach the assistant.",
                )
                endTurn()
            }
        }
    }

    private fun endTurn() {
        _progressStep.value = null
        _isTurnActive.value = false
        _messages.update { list ->
            val last = list.lastOrNull()
            if (last != null && last.role == AssistantUiMessage.Role.ASSISTANT && last.streaming) {
                list.dropLast(1) + last.copy(streaming = false)
            } else {
                list
            }
        }
    }

    private fun failureText(category: AssistantErrorCategory, code: String?): String = when (category) {
        AssistantErrorCategory.RATE_LIMITED -> "Too many messages — give it a minute, then try again."
        AssistantErrorCategory.QUOTA -> when (code) {
            "TOKEN_BUDGET" -> "You've reached the daily token budget for the assistant. It resets tomorrow."
            else -> "You've reached the daily request limit for the assistant. It resets tomorrow."
        }
        AssistantErrorCategory.CONFIG -> "The assistant isn't configured on this instance yet. Please contact your administrator."
        AssistantErrorCategory.NETWORK -> "Couldn't reach the assistant. Check your connection and try again."
    }

    //endregion

    //region session plumbing

    private suspend fun buildWsUrl(token: String?): String? {
        if (token == null) return null
        val base = instanceManager.getConfig()?.url?.trimEnd('/') ?: return null
        val wsBase = base
            .replaceFirst("https://", "wss://")
            .replaceFirst("http://", "ws://")
        val encoded = URLEncoder.encode(token, "UTF-8")
        return "$wsBase/ai/ws?token=$encoded"
    }

    /**
     * The current access token, refreshed first when close to expiry — the
     * server degrades an expired-but-valid token to anonymous, which would
     * fail the chat with AUTH_REQUIRED instead of connecting cleanly.
     */
    private suspend fun freshToken(): String? {
        val current = client.auth.currentSession ?: return null
        val expiresAt = current.expiresAt
        val now = System.currentTimeMillis()
        if (expiresAt != null && expiresAt - now < FRESH_TOKEN_MARGIN_MS) {
            val result = client.auth.refreshSession()
            if (result.error == null) {
                result.data?.accessToken?.let { return it }
            }
        }
        return current.accessToken
    }

    private suspend fun refreshAuthToken(): AssistantAuthRefresh {
        val result = client.auth.refreshSession()
        val error = result.error ?: return AssistantAuthRefresh.REFRESHED
        return if (isSessionDeadError(error)) {
            AssistantAuthRefresh.DEAD
        } else {
            AssistantAuthRefresh.TRANSIENT
        }
    }

    //endregion
}