package io.github.nimbleflux.wayli.feature.assistant

import io.github.nimbleflux.wayli.nav.Routes
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Maps a navigation route to the assistant's page context — the label the
 * chat protocol carries on every message so the server picks the matching
 * prompt profile (spec #334, agreed mapping):
 *
 * - stats → `statistics`
 * - travel list, trip detail → `trips`
 * - wishlist (list and map) → `want-to-visit`
 * - journal / entry detail → `journal`
 * - everything else (home, map, settings, …) → `default`
 *
 * There is no `plan` context: Android has no trip-plan UI. `journal` has no
 * server-side profile today and falls back to chatbot-wide settings, same
 * as web.
 */
internal fun pageContextForRoute(route: String?): String = when {
    route == null -> "default"
    route == Routes.STATS -> "statistics"
    route == Routes.TRAVEL || route.startsWith("trip_detail") -> "trips"
    route == Routes.WISHLIST -> "want-to-visit"
    route.startsWith("entry_detail") -> "journal"
    else -> "default"
}

/**
 * Cross-screen signal carrying the page context the assistant should use.
 * The nav host updates it on route changes; the chat ViewModel reads it per
 * send. While the chat screen itself is the current route the bus holds
 * still — the context stays the screen the user came from.
 */
object AssistantContextBus {

    private val _current = MutableStateFlow("default")
    val current: StateFlow<String> = _current.asStateFlow()

    fun update(route: String?) {
        if (route == Routes.ASSISTANT) return
        _current.value = pageContextForRoute(route)
    }
}