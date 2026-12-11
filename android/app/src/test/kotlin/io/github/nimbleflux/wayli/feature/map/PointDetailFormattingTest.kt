package io.github.nimbleflux.wayli.feature.map

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json

class PointDetailFormattingTest {

    private val json = Json

    private fun geocode(propertiesJson: String) =
        json.parseToJsonElement("""{"type":"Feature","properties":$propertiesJson}""")

    @Test
    fun `prefers the full label`() {
        val address = geocodeAddress(
            geocode("""{"label":"Jordaan, Amsterdam, Nederland","locality":"Amsterdam"}"""),
        )
        assertEquals("Jordaan, Amsterdam, Nederland", address)
    }

    @Test
    fun `falls back to the name`() {
        val address = geocodeAddress(geocode("""{"name":"Rijksmuseum"}"""))
        assertEquals("Rijksmuseum", address)
    }

    @Test
    fun `assembles address parts when no label or name`() {
        val address = geocodeAddress(
            geocode(
                """{"housenumber":"12","street":"Prinsengracht","postalcode":"1015","locality":"Amsterdam","country":"Netherlands"}""",
            ),
        )
        assertEquals("12 Prinsengracht, 1015, Amsterdam, Netherlands", address)
    }

    @Test
    fun `accepts city instead of locality`() {
        val address = geocodeAddress(geocode("""{"street":"Main St","city":"Springfield","country":"US"}"""))
        assertEquals("Main St, Springfield, US", address)
    }

    @Test
    fun `blank and missing parts are dropped`() {
        val address = geocodeAddress(
            geocode("""{"housenumber":"","street":"Elm St","postalcode":null,"locality":"   ","country":"NL"}"""),
        )
        assertEquals("Elm St, NL", address)
    }

    @Test
    fun `null or shapeless geocode yields null`() {
        assertNull(geocodeAddress(null))
        assertNull(geocodeAddress(json.parseToJsonElement("""{"type":"Feature"}""")))
        assertNull(geocodeAddress(json.parseToJsonElement("""{"properties":{"label":""}}""")))
        // A primitive where an object was expected.
        assertNull(geocodeAddress(json.parseToJsonElement("\"just a string\"")))
    }

    @Test
    fun `formats transport mode with confidence`() {
        assertEquals("Car (85%)", formatTransportMode("car", 0.85))
        assertEquals("Car", formatTransportMode("car", null))
        assertNull(formatTransportMode(null, 0.5))
        assertNull(formatTransportMode("  ", 0.5))
    }

    @Test
    fun `formats a recorded timestamp`() {
        val formatted = formatRecordedAt("2026-12-01T10:30:00Z")
        assertTrue(formatted != null, "expected a formatted timestamp")
        assertTrue(formatted!!.contains("2026"), "got: $formatted")
        assertTrue(formatted.contains("Dec"), "got: $formatted")
    }

    @Test
    fun `unparseable timestamps degrade to null`() {
        assertNull(formatRecordedAt("not a time"))
        assertNull(formatRecordedAt(""))
    }
}