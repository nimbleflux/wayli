package io.github.nimbleflux.wayli.feature.assistant

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.github.nimbleflux.fluxbase.FluxbaseClient
import io.github.nimbleflux.fluxbase.realtime.KtorWebSocketTransport
import io.github.nimbleflux.wayli.assistant.AssistantAuthRefresh
import io.github.nimbleflux.wayli.assistant.AssistantChatEvent
import io.github.nimbleflux.wayli.assistant.AssistantChatSession
import io.github.nimbleflux.wayli.assistant.AssistantErrorCategory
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
) {
    enum class Role { USER, ASSISTANT }
}

/** A surfaced chat error (banner), categorised like the protocol errors. */
data class AssistantChatError(
    val category: AssistantErrorCategory,
    val message: String,
)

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

    init {
        viewModelScope.launch {
            session.events.collect { handleEvent(it) }
        }
        viewModelScope.launch { session.open() }
    }

    fun send(content: String) {
        val text = content.trim()
        if (text.isEmpty()) return
        _error.value = null
        _messages.update { it + AssistantUiMessage(nextMessageId++, AssistantUiMessage.Role.USER, text) }
        _isTurnActive.value = true
        viewModelScope.launch { session.send(text) }
    }

    fun stop() {
        viewModelScope.launch { session.cancel() }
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
            is AssistantChatEvent.Done -> endTurn()
            is AssistantChatEvent.Cancelled -> endTurn()
            is AssistantChatEvent.Failure -> {
                _error.value = AssistantChatError(event.category, event.message ?: failureText(event.category))
                endTurn()
            }
            is AssistantChatEvent.Reconnecting -> _status.value = AssistantChatStatus.RECONNECTING
            is AssistantChatEvent.ConnectionFailed -> {
                _status.value = AssistantChatStatus.FAILED
                _error.value = AssistantChatError(
                    AssistantErrorCategory.NETWORK,
                    event.reason ?: "Couldn't reach the assistant.",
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

    private fun failureText(category: AssistantErrorCategory): String = when (category) {
        AssistantErrorCategory.RATE_LIMITED -> "Too many messages — give it a minute, then try again."
        AssistantErrorCategory.QUOTA -> "You've reached the daily assistant limit. It resets tomorrow."
        AssistantErrorCategory.CONFIG -> "The assistant isn't configured on this instance yet."
        AssistantErrorCategory.NETWORK -> "Couldn't reach the assistant."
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