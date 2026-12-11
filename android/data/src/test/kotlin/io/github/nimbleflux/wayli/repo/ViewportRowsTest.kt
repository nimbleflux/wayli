package io.github.nimbleflux.wayli.repo

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json

class ViewportRowsTest {

    private val json = Json

    @Test
    fun `parses a plain array of rows`() {
        val result = json.parseToJsonElement(
            """[
                {"recorded_at":"2026-12-01T10:00:00Z","lat":52.37,"lng":4.89,"transport_mode":"car"},
                {"recorded_at":"2026-12-01T10:05:00Z","lat":52.38,"lng":4.90,"transport_mode":null}
            ]""",
        )
        val points = parseViewportRows(result)
        assertEquals(2, points.size)
        assertEquals("2026-12-01T10:00:00Z", points[0].recordedAt)
        assertEquals(52.37, points[0].lat)
        assertEquals(4.89, points[0].lng)
        assertEquals("car", points[0].transportMode)
        assertNull(points[1].transportMode)
    }

    @Test
    fun `unwraps a JSON-encoded string result`() {
        // Some RPC paths deliver the row array as a JSON-encoded string.
        val result = json.parseToJsonElement(
            kotlinx.serialization.json.JsonPrimitive(
                """[{"recorded_at":"2026-12-01T10:00:00Z","lat":1.5,"lng":2.5}]""",
            ).toString(),
        )
        val points = parseViewportRows(result)
        assertEquals(1, points.size)
        assertEquals(1.5, points[0].lat)
    }

    @Test
    fun `unwraps result and rows envelopes`() {
        val viaResult = json.parseToJsonElement(
            """{"result":[{"recorded_at":"t","lat":1.0,"lng":2.0}]}""",
        )
        assertEquals(1, parseViewportRows(viaResult).size)
        val viaRows = json.parseToJsonElement(
            """{"rows":[{"recorded_at":"t","lat":1.0,"lng":2.0}]}""",
        )
        assertEquals(1, parseViewportRows(viaRows).size)
    }

    @Test
    fun `skips rows without coordinates or timestamp`() {
        val result = json.parseToJsonElement(
            """[
                {"recorded_at":"t","lng":2.0},
                {"recorded_at":"t","lat":1.0},
                {"lat":1.0,"lng":2.0},
                {"recorded_at":"t","lat":"not-a-number","lng":2.0},
                {"recorded_at":"t","lat":1.0,"lng":2.0},
                "not-an-object"
            ]""",
        )
        val points = parseViewportRows(result)
        assertEquals(1, points.size)
        assertEquals("t", points[0].recordedAt)
    }

    @Test
    fun `accepts string-encoded numbers`() {
        val result = json.parseToJsonElement(
            """[{"recorded_at":"t","lat":"52.37","lng":"4.89"}]""",
        )
        val points = parseViewportRows(result)
        assertEquals(1, points.size)
        assertEquals(52.37, points[0].lat)
        assertEquals(4.89, points[0].lng)
    }

    @Test
    fun `null and empty results are empty lists`() {
        assertTrue(parseViewportRows(null).isEmpty())
        assertTrue(parseViewportRows(json.parseToJsonElement("[]")).isEmpty())
        assertTrue(parseViewportRows(json.parseToJsonElement("\"\"")).isEmpty())
        assertTrue(parseViewportRows(json.parseToJsonElement("""{"unexpected":1}""")).isEmpty())
    }
}