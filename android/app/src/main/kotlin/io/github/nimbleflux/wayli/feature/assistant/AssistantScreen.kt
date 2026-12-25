package io.github.nimbleflux.wayli.feature.assistant

import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import io.github.nimbleflux.wayli.assistant.AssistantChatEvent
import io.github.nimbleflux.wayli.assistant.AssistantConfirmationSummary
import io.github.nimbleflux.wayli.assistant.AssistantDailyQuota
import io.github.nimbleflux.wayli.assistant.AssistantErrorCategory
import io.github.nimbleflux.wayli.designsystem.MarkdownText
import io.github.nimbleflux.wayli.designsystem.rememberDockClearance

/**
 * The Wayli Assistant chat: streamed answers, a progress indicator while the
 * server works, stop/cancel, and a connection-error banner. A dock tab (Ask);
 * the conversation itself is managed by [AssistantChatViewModel].
 */
@Composable
fun AssistantScreen(
    onOpenTrip: (String) -> Unit,
    onOpenPlace: (Double, Double) -> Unit,
    viewModel: AssistantChatViewModel = hiltViewModel(),
) {
    val messages by viewModel.messages.collectAsState()
    val status by viewModel.status.collectAsState()
    val progressStep by viewModel.progressStep.collectAsState()
    val isTurnActive by viewModel.isTurnActive.collectAsState()
    val error by viewModel.error.collectAsState()
    val dailyQuota by viewModel.dailyQuota.collectAsState()
    val pendingConfirmation by viewModel.pendingConfirmation.collectAsState()

    val listState = rememberLazyListState()
    // Follow the stream: jump to the newest item whenever the list grows or
    // the streaming message changes.
    LaunchedEffect(messages.size, messages.lastOrNull()?.text?.length, progressStep) {
        if (messages.isNotEmpty()) listState.scrollToItem(messages.lastIndex)
    }

    // Typed links render as wayli:// markdown links (see rewriteTypedLinks);
    // intercept the scheme here and hand everything else to the platform.
    val defaultUriHandler = LocalUriHandler.current
    val assistantUriHandler = remember(defaultUriHandler, onOpenTrip, onOpenPlace) {
        object : UriHandler {
            override fun openUri(uri: String) {
                val parsed = runCatching { Uri.parse(uri) }.getOrNull()
                if (parsed?.scheme != "wayli") {
                    defaultUriHandler.openUri(uri)
                    return
                }
                val ref = parsed.pathSegments.getOrNull(0)
                when (parsed.host?.lowercase()) {
                    // Android has no plan screen — trip-plan opens the trip.
                    "trip", "trip-plan" -> if (ref != null) onOpenTrip(ref)
                    "place" -> {
                        val parts = ref?.split(",")
                        val lat = parts?.getOrNull(0)?.trim()?.toDoubleOrNull()
                        val lng = parts?.getOrNull(1)?.trim()?.toDoubleOrNull()
                        if (lat != null && lng != null && parts?.size == 2) onOpenPlace(lat, lng)
                    }
                }
            }
        }
    }

    CompositionLocalProvider(LocalUriHandler provides assistantUriHandler) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(bottom = rememberDockClearance())
                .imePadding(),
        ) {
            ChatHeader(
                status = status,
                onNewConversation = viewModel::newConversation,
            )

            QuotaStrip(quota = dailyQuota)

            AnimatedVisibility(visible = error != null) {
                error?.let {
                    ChatErrorBanner(
                        error = it,
                        onRetry = if (it.isRetryable) viewModel::retryLast else null,
                    )
                }
            }

            // One or the other, never both: a full-size LazyColumn laid over
            // the empty state still counts as hit, and a hit sibling takes
            // every touch — the suggestions looked tappable but weren't.
            Box(modifier = Modifier.weight(1f)) {
                if (messages.isEmpty() && progressStep == null) {
                    AssistantEmptyState(onSuggestion = viewModel::send)
                } else {
                    LazyColumn(
                        state = listState,
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = androidx.compose.foundation.layout.PaddingValues(
                            start = 16.dp, end = 16.dp, top = 8.dp, bottom = 8.dp,
                        ),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        items(messages, key = { it.id }) { message ->
                            MessageBubble(message)
                        }
                        if (progressStep != null) {
                            item(key = "progress") {
                                ProgressRow(progressStep!!)
                            }
                        }
                    }
                }
            }

            // A proposed write awaiting the user's answer (Fluxbase
            // 2026.12.4+, chatbot @fluxbase:confirm-actions). Nothing runs
            // until the user answers here.
            AnimatedVisibility(visible = pendingConfirmation != null) {
                pendingConfirmation?.let {
                    ConfirmationCard(
                        request = it,
                        onApprove = { viewModel.confirm(true) },
                        onDecline = { viewModel.confirm(false) },
                    )
                }
            }

            ChatInputBar(
                isTurnActive = isTurnActive,
                // Quota-class errors block input until the daily limit lifts
                // (#331); rate-limit errors stay retryable via the banner
                // instead of locking the keyboard away.
                enabled = error?.category != AssistantErrorCategory.QUOTA,
                onSend = viewModel::send,
                onStop = viewModel::stop,
            )
        }
    }
}

/**
 * Thin daily-quota strip under the header: requests and tokens used versus
 * limits, plus the reset time. Hidden until a quota is known; turns error-
 * coloured at ≥80% of either limit (the web drawer's amber rule).
 */
@Composable
private fun QuotaStrip(quota: AssistantDailyQuota?) {
    if (!quotaStripVisible(quota)) return
    val line = formatQuotaLine(quota!!) ?: return
    val nearLimit = quotaNearLimit(quota.requests) || quotaNearLimit(quota.tokens)
    Text(
        text = line,
        style = MaterialTheme.typography.labelSmall,
        color = if (nearLimit) {
            MaterialTheme.colorScheme.error
        } else {
            MaterialTheme.colorScheme.onSurfaceVariant
        },
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 2.dp),
    )
}

/**
 * Screen title, connection status and the new-conversation action. No back
 * arrow: the assistant is a dock tab, so it is left the way every tab is —
 * another tab, or the system back gesture (which lands on Home).
 */
@Composable
private fun ChatHeader(
    status: AssistantChatStatus,
    onNewConversation: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = "Assistant",
            style = MaterialTheme.typography.titleMedium,
        )
        Spacer(modifier = Modifier.weight(1f))
        when (status) {
            AssistantChatStatus.CONNECTING -> StatusPill("Connecting…")
            AssistantChatStatus.RECONNECTING -> StatusPill("Reconnecting…")
            AssistantChatStatus.FAILED -> StatusPill("Offline")
            AssistantChatStatus.OPEN -> Unit
        }
        IconButton(onClick = onNewConversation) {
            Icon(Icons.Filled.Add, contentDescription = "New conversation")
        }
    }
}

@Composable
private fun StatusPill(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(end = 12.dp),
    )
}

@Composable
private fun ChatErrorBanner(
    error: AssistantChatError,
    onRetry: (() -> Unit)?,
) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.errorContainer),
    ) {
        Row(
            modifier = Modifier.padding(start = 16.dp, end = 8.dp, top = 4.dp, bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = error.message,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onErrorContainer,
                modifier = Modifier.weight(1f),
            )
            if (onRetry != null) {
                TextButton(onClick = onRetry) {
                    Text(
                        text = "Retry",
                        color = MaterialTheme.colorScheme.onErrorContainer,
                    )
                }
            }
        }
    }
}

/**
 * Approve/decline card for a confirmation_required event: the action agent
 * proposed a write and will run it only once the user answers. Mirrors the
 * web drawer's amber card above the composer.
 */
@Composable
private fun ConfirmationCard(
    request: AssistantChatEvent.ConfirmationRequired,
    onApprove: () -> Unit,
    onDecline: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .background(
                MaterialTheme.colorScheme.tertiaryContainer,
                RoundedCornerShape(12.dp),
            )
            .padding(horizontal = 12.dp, vertical = 10.dp),
    ) {
        Text(
            // Says what the call will do — for a plan proposal, which trip and
            // which items — read from the arguments the model wrote, rather
            // than naming a tool the user cannot evaluate.
            text = AssistantConfirmationSummary.headline(request.toolName, request.toolArgsRaw),
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onTertiaryContainer,
        )
        request.reason?.let { reason ->
            Text(
                text = reason,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onTertiaryContainer,
                modifier = Modifier.padding(top = 2.dp),
            )
        }
        AssistantConfirmationSummary.lines(request.toolName, request.toolArgsRaw).forEach { line ->
            Text(
                text = "• $line",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onTertiaryContainer,
                modifier = Modifier.padding(top = 2.dp),
            )
        }
        Row(modifier = Modifier.padding(top = 8.dp)) {
            TextButton(onClick = onApprove) {
                Text("Approve", color = MaterialTheme.colorScheme.onTertiaryContainer)
            }
            TextButton(onClick = onDecline) {
                Text(
                    "Decline",
                    color = MaterialTheme.colorScheme.onTertiaryContainer,
                    modifier = Modifier.padding(start = 8.dp),
                )
            }
        }
    }
}

@Composable
private fun MessageBubble(message: AssistantUiMessage) {
    val isUser = message.role == AssistantUiMessage.Role.USER
    val bubbleShape = RoundedCornerShape(
        topStart = 18.dp, topEnd = 18.dp,
        bottomStart = if (isUser) 18.dp else 4.dp,
        bottomEnd = if (isUser) 4.dp else 18.dp,
    )
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (isUser) Arrangement.End else Arrangement.Start,
    ) {
        Box(
            modifier = Modifier
                .widthIn(max = 300.dp)
                .background(
                    color = if (isUser) {
                        MaterialTheme.colorScheme.primaryContainer
                    } else {
                        MaterialTheme.colorScheme.surfaceVariant
                    },
                    shape = bubbleShape,
                )
                .padding(horizontal = 14.dp, vertical = 10.dp),
        ) {
            if (isUser) {
                Text(
                    text = message.text,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onPrimaryContainer,
                )
            } else {
                Column {
                    MarkdownText(
                        markdown = rewriteTypedLinks(message.text),
                        modifier = Modifier,
                    )
                    AnimatedVisibility(visible = message.streaming && message.text.isEmpty()) {
                        Row(
                            modifier = Modifier.padding(top = 2.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(12.dp),
                                strokeWidth = 2.dp,
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(
                                text = "…",
                                style = MaterialTheme.typography.bodyMedium,
                            )
                        }
                    }
                    // 2026.12.4 turn verdicts, mirroring the web drawer's
                    // italic notes on the bubble.
                    if (message.truncated) {
                        Text(
                            text = "Response was cut off at the model's token limit.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(top = 4.dp),
                        )
                    }
                    if (message.verify?.groundingOk == false) {
                        Text(
                            text = "The response needed a correction after checking it against your data.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(top = 4.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ProgressRow(step: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp)
        Spacer(modifier = Modifier.width(10.dp))
        Text(
            text = step,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun AssistantEmptyState(onSuggestion: (String) -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = "Hi! I'm the Wayli assistant.",
            style = MaterialTheme.typography.titleMedium,
        )
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = "Ask about your trips, statistics, or wishlist — I can also help you plan.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(modifier = Modifier.height(16.dp))
        val suggestions = listOf(
            "Summarize my recent activity",
            "Where did I travel most?",
            "What's on my wishlist?",
        )
        suggestions.forEach { suggestion ->
            TextButton(
                onClick = { onSuggestion(suggestion) },
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 2.dp),
            ) {
                Text(text = suggestion, style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}

@Composable
private fun ChatInputBar(
    isTurnActive: Boolean,
    enabled: Boolean,
    onSend: (String) -> Unit,
    onStop: () -> Unit,
) {
    var text by remember { mutableStateOf("") }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.Bottom,
    ) {
        OutlinedTextField(
            value = text,
            onValueChange = { text = it },
            modifier = Modifier.weight(1f),
            placeholder = { Text("Ask the assistant…") },
            maxLines = 4,
            enabled = enabled,
            shape = RoundedCornerShape(24.dp),
        )
        Spacer(modifier = Modifier.width(8.dp))
        if (isTurnActive) {
            IconButton(onClick = onStop) {
                Icon(
                    Icons.Filled.Stop,
                    contentDescription = "Stop generating",
                    tint = MaterialTheme.colorScheme.error,
                )
            }
        } else {
            IconButton(
                onClick = {
                    if (text.isNotBlank()) {
                        onSend(text)
                        text = ""
                    }
                },
                enabled = enabled && text.isNotBlank(),
            ) {
                Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Send")
            }
        }
    }
}