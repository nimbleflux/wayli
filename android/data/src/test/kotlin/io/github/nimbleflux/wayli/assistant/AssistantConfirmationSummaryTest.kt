package io.github.nimbleflux.wayli.assistant

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The approval card's reading of a proposed call. The plan-proposal cases use
 * the same arguments as the web client's assistant-confirmation.test.ts so
 * both platforms render a proposal identically.
 */
class AssistantConfirmationSummaryTest {

    private val planProposal = """
        {"name":"apply-trip-plan-changes","params":{"trip_id":"2222","changes":"[
          {\"op\":\"add\",\"day_number\":2,\"title\":\"Dinner at Pastis\",\"type\":\"food\",\"start_time\":\"19:00\"},
          {\"op\":\"update\",\"item_id\":\"33333333-3333-3333-3333-333333333333\",\"start_time\":\"09:00\"},
          {\"op\":\"delete\",\"item_id\":\"44444444-4444-4444-4444-444444444444\"}]"}}"""
        .replace("\n", "")

    @Test
    fun `plan proposal lists each change`() {
        assertEquals("Update your trip plan", AssistantConfirmationSummary.headline("invoke_rpc", planProposal))
        assertEquals(
            listOf(
                "Add · Day 2 · 19:00 · Dinner at Pastis · (food)",
                "Change · 09:00 · #33333333",
                "Remove · #44444444",
            ),
            AssistantConfirmationSummary.lines("invoke_rpc", planProposal),
        )
    }

    @Test
    fun `accepts changes that already arrive as an array`() {
        val args = """{"name":"apply-trip-plan-changes","params":{"changes":[{"op":"add","title":"Louvre","day_number":1}]}}"""
        assertEquals("Update your trip plan", AssistantConfirmationSummary.headline("invoke_rpc", args))
        assertEquals(listOf("Add · Day 1 · Louvre"), AssistantConfirmationSummary.lines("invoke_rpc", args))
    }

    @Test
    fun `unparseable changes show the raw call instead of a count`() {
        val args = """{"name":"apply-trip-plan-changes","params":{"trip_id":"t","changes":"not json{{"}}"""
        assertEquals("Run apply-trip-plan-changes", AssistantConfirmationSummary.headline("invoke_rpc", args))
        val lines = AssistantConfirmationSummary.lines("invoke_rpc", args)
        assertEquals(1, lines.size)
        assertTrue(lines.single().contains("trip_id"), lines.single())
    }

    @Test
    fun `describes single-object calls`() {
        fun headline(args: String) = AssistantConfirmationSummary.headline("invoke_rpc", args)

        assertEquals(
            "Create trip “Paris weekend” · 2027-05-21 – 2027-05-23",
            headline("""{"name":"create-trip","params":{"title":"Paris weekend","start_date":"2027-05-21","end_date":"2027-05-23"}}"""),
        )
        // The end defaults to the start.
        assertEquals(
            "Create trip “Paris weekend” · 2027-05-21 – 2027-05-21",
            headline("""{"name":"create-trip","params":{"title":"Paris weekend","start_date":"2027-05-21"}}"""),
        )
        assertEquals("Update trip #22222222", headline("""{"name":"update-trip","params":{"id":"22222222-2222-2222-2222-222222222222"}}"""))
        assertEquals("Approve suggested trip #aaaaaaaa", headline("""{"name":"approve-detected-trip","params":{"id":"aaaaaaaa-bbbb"}}"""))
        assertEquals("Add “Firmware” to your wishlist", headline("""{"name":"add-want-to-visit","params":{"title":"Firmware"}}"""))
        assertEquals("Remove #cccccccc from your wishlist", headline("""{"name":"delete-want-to-visit","params":{"id":"cccccccc-dddd"}}"""))
        assertEquals("Run some-new-rpc", headline("""{"name":"some-new-rpc","params":{"a":1}}"""))
    }

    @Test
    fun `a trip update shows which fields it sets`() {
        val args = """{"name":"update-trip","params":{"id":"2222","title":"Paris","start_date":"2027-05-22"}}"""
        assertEquals(
            listOf("Set · title = Paris", "Set · start_date = 2027-05-22"),
            AssistantConfirmationSummary.lines("invoke_rpc", args),
        )
    }

    @Test
    fun `no arguments falls back to the tool name`() {
        assertEquals("Assistant wants to run invoke_rpc", AssistantConfirmationSummary.headline("invoke_rpc", null))
        assertEquals("Assistant wants to run invoke_rpc", AssistantConfirmationSummary.headline("invoke_rpc", "just a string"))
        assertEquals("Assistant wants to run an action", AssistantConfirmationSummary.headline(null, null))
        assertTrue(AssistantConfirmationSummary.lines("invoke_rpc", null).isEmpty())
    }

    @Test
    fun `never throws on model-produced garbage`() {
        val odd = listOf(
            """{"name":"apply-trip-plan-changes","params":{"changes":42}}""",
            """{"name":"apply-trip-plan-changes","params":{"changes":[{"op":"add"},"junk",null]}}""",
            """{"name":"apply-trip-plan-changes","params":{"changes":[{"day_number":"x","start_time":7}]}}""",
            """{"name":5,"params":"nope"}""",
            """{"name":"create-trip","params":{"start_date":3,"title":{}}}""",
            "{}",
            "[1,2,3]",
            "",
        )
        for (args in odd) {
            AssistantConfirmationSummary.headline("invoke_rpc", args)
            AssistantConfirmationSummary.lines("invoke_rpc", args)
        }
        // A change with no usable fields still yields a line.
        assertEquals(
            listOf("Add"),
            AssistantConfirmationSummary.lines("invoke_rpc", """{"name":"apply-trip-plan-changes","params":{"changes":[{"op":"add"}]}}"""),
        )
    }
}
