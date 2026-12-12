package io.github.nimbleflux.wayli.repo

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json

class TravelSectionParsingTest {

    private val json = Json

    @Test
    fun `parses the section row`() {
        val section = parseTravelSection(
            json.parseToJsonElement(
                """[{"start_recorded_at":"2026-12-11 19:02:11+00","end_recorded_at":"2026-12-11 19:46:27+00",
                    "point_count":304,"duration_seconds":2656,"dominant_mode":"car","has_manual_mode":false}]""",
            ),
        )!!
        assertEquals("2026-12-11 19:02:11+00", section.startRecordedAt)
        assertEquals("2026-12-11 19:46:27+00", section.endRecordedAt)
        assertEquals(304, section.pointCount)
        assertEquals(2656, section.durationSeconds)
        assertEquals("car", section.dominantMode)
        assertFalse(section.hasManualMode)
    }

    @Test
    fun `tolerates an unlabelled section and quoted numbers`() {
        // Before the detector has run, dominant_mode is null; some RPC paths
        // deliver numbers as strings.
        val section = parseTravelSection(
            json.parseToJsonElement(
                """[{"start_recorded_at":"a","end_recorded_at":"a","point_count":"1",
                    "duration_seconds":"0","dominant_mode":null,"has_manual_mode":false}]""",
            ),
        )!!
        assertEquals(1, section.pointCount)
        assertNull(section.dominantMode)
    }

    @Test
    fun `unwraps envelopes like the other point RPCs`() {
        val row = """{"start_recorded_at":"a","end_recorded_at":"b","point_count":3,"duration_seconds":9,
                      "dominant_mode":"walking","has_manual_mode":true}"""
        assertEquals(3, parseTravelSection(json.parseToJsonElement("""{"result":[$row]}"""))!!.pointCount)
        assertEquals(3, parseTravelSection(json.parseToJsonElement("""{"rows":[$row]}"""))!!.pointCount)
        val encoded = kotlinx.serialization.json.JsonPrimitive("[$row]")
        assertEquals(3, parseTravelSection(encoded)!!.pointCount)
    }

    @Test
    fun `no point before the requested time is no section`() {
        assertNull(parseTravelSection(json.parseToJsonElement("[]")))
        assertNull(parseTravelSection(json.parseToJsonElement("""[{"start_recorded_at":null}]""")))
        assertNull(parseTravelSection(null))
        assertNull(parseTravelSection(json.parseToJsonElement("42")))
    }

    @Test
    fun `a mode is written as a manual label with full confidence`() {
        assertEquals(
            mapOf(
                "transport_mode" to "cycling",
                "detection_reason" to "user_override",
                "transport_mode_confidence" to 1,
                "transport_mode_manual" to true,
            ),
            travelSectionPatch("cycling"),
        )
    }

    @Test
    fun `automatic detection only clears the manual flag`() {
        assertEquals(mapOf("transport_mode_manual" to false), travelSectionPatch(null))
        assertTrue("transport_mode" !in travelSectionPatch(null))
    }
}
