package io.github.nimbleflux.wayli.feature.map

import io.github.nimbleflux.wayli.designsystem.TransportModeColors
import io.github.nimbleflux.wayli.designsystem.map.MapPoint
import io.github.nimbleflux.wayli.models.TravelSection
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class TravelSectionFormattingTest {

    private val section = TravelSection(
        startRecordedAt = "2026-12-11 13:02:11+00",
        endRecordedAt = "2026-12-11 13:46:27+00",
        pointCount = 304,
        durationSeconds = 2656,
        dominantMode = "car",
    )

    @Test
    fun `durations read as minutes, then hours and minutes`() {
        assertEquals("0 min", formatSectionDuration(59))
        assertEquals("44 min", formatSectionDuration(2656))
        assertEquals("1 h 15 min", formatSectionDuration(4500))
        assertEquals("3 h 0 min", formatSectionDuration(3 * 3600))
    }

    @Test
    fun `a point belongs to its section inclusive of both ends`() {
        assertTrue(section.contains("2026-12-11 13:02:11+00"))
        assertTrue(section.contains("2026-12-11 13:46:27+00"))
        assertTrue(section.contains("2026-12-11T13:30:00.5+00:00"))
        assertFalse(section.contains("2026-12-11 13:02:10.999+00"))
        assertFalse(section.contains("2026-12-11 13:46:27.001+00"))
        assertFalse(section.contains(null))
    }

    @Test
    fun `a relabel is what the section then reads as`() {
        val cycled = section.relabelled("cycling")
        assertEquals("cycling", cycled.dominantMode)
        assertTrue(cycled.hasManualMode)

        val automatic = cycled.relabelled(null)
        assertEquals("cycling", automatic.dominantMode)
        assertFalse(automatic.hasManualMode)
    }

    @Test
    fun `only the section's points are flagged and recoloured`() {
        val inside = "2026-12-11 13:10:00+00"
        val outside = "2026-12-11 14:10:00+00"
        val viewport = listOf(
            MapPoint(1.0, 1.0, title = inside),
            MapPoint(2.0, 2.0, title = outside),
        )
        val flagged = viewport.selecting(section)
        assertTrue(flagged[0].selected)
        assertFalse(flagged[1].selected)
        assertFalse(viewport[0].selected)

        assertFalse(flagged.selecting(null)[0].selected)

        val recoloured = viewport.relabelled(section, "boat")
        assertEquals(TransportModeColors.hexFor("boat"), recoloured[0].color)
        assertEquals(viewport[1].color, recoloured[1].color)
    }

    @Test
    fun `the summary names span, duration, size and where the mode comes from`() {
        val utc = java.time.ZoneId.of("UTC")

        assertEquals("13:02 – 13:46 · 44 min · 304 points · car, detected", formatTravelSection(section, utc))
        assertEquals(
            "13:02 – 13:46 · 44 min · 304 points · car, set by hand",
            formatTravelSection(section.copy(hasManualMode = true), utc),
        )
        assertEquals(
            "13:02 – 13:46 · 44 min · 304 points · no mode yet",
            formatTravelSection(section.copy(dominantMode = null), utc),
        )
    }

    @Test
    fun `a section across midnight carries the day on both ends`() {
        val late = section.copy(startRecordedAt = "2026-12-11 23:40:00+00", endRecordedAt = "2026-12-12 00:10:00+00")
        assertEquals(
            "11 Dec 23:40 – 12 Dec 00:10 · 44 min · 304 points · car, detected",
            formatTravelSection(late, java.time.ZoneId.of("UTC"), java.util.Locale.ENGLISH),
        )
    }

    @Test
    fun `a zone that is not the server's still shows wall-clock times`() {
        // 13:02 UTC is 14:02 in Amsterdam in December.
        val amsterdam = java.time.ZoneId.of("Europe/Amsterdam")
        assertTrue(formatTravelSection(section, amsterdam)!!.startsWith("14:02 – 14:46 · "))
    }

    @Test
    fun `an unparseable record time yields no summary`() {
        assertNull(formatTravelSection(section.copy(startRecordedAt = "soon")))
    }
}
