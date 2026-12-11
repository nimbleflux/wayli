package io.github.nimbleflux.wayli.feature.assistant

import kotlin.test.Test
import kotlin.test.assertEquals

class AssistantContextTest {

    @Test
    fun `maps the agreed screens`() {
        assertEquals("statistics", pageContextForRoute("stats"))
        assertEquals("trips", pageContextForRoute("travel"))
        assertEquals("trips", pageContextForRoute("trip_detail/{tripId}"))
        assertEquals("want-to-visit", pageContextForRoute("wishlist"))
        assertEquals("journal", pageContextForRoute("entry_detail/{tripId}/{entryId}"))
    }

    @Test
    fun `everything else is default`() {
        assertEquals("default", pageContextForRoute("map"))
        assertEquals("default", pageContextForRoute("full_map?tripId=&lat=&lng="))
        assertEquals("default", pageContextForRoute("settings"))
        assertEquals("default", pageContextForRoute("notifications"))
        assertEquals("default", pageContextForRoute("some_future_route"))
        assertEquals("default", pageContextForRoute(null))
    }

    @Test
    fun `bus follows route updates`() {
        AssistantContextBus.update("stats")
        assertEquals("statistics", AssistantContextBus.current.value)
        AssistantContextBus.update("wishlist")
        assertEquals("want-to-visit", AssistantContextBus.current.value)
    }

    @Test
    fun `bus holds while the chat screen is current`() {
        AssistantContextBus.update("travel")
        AssistantContextBus.update("assistant")
        assertEquals("trips", AssistantContextBus.current.value)
        // …and the next real navigation still moves it.
        AssistantContextBus.update("stats")
        assertEquals("statistics", AssistantContextBus.current.value)
        AssistantContextBus.update("map")
    }
}