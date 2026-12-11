package io.github.nimbleflux.wayli.util

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class RecordedAtTest {

    private val expected = "2026-12-11T21:32:07.123Z"

    @Test
    fun `tables API ISO form parses`() {
        assertEquals(expected, parseRecordedAt("2026-12-11T21:32:07.123+00:00").toString())
        assertEquals(expected, parseRecordedAt("2026-12-11T21:32:07.123Z").toString())
    }

    @Test
    fun `PostgreSQL text form from the point RPCs parses`() {
        assertEquals(expected, parseRecordedAt("2026-12-11 21:32:07.123+00").toString())
        assertEquals("2026-12-11T21:32:07Z", parseRecordedAt("2026-12-11 21:32:07+00").toString())
    }

    @Test
    fun `offsets are honoured, not dropped`() {
        assertEquals("2026-12-11T21:32:07Z", parseRecordedAt("2026-12-11 22:32:07+01").toString())
        assertEquals("2026-12-11T21:32:07Z", parseRecordedAt("2026-12-11T16:32:07-05:00").toString())
    }

    @Test
    fun `both forms order the same way`() {
        val pg = parseRecordedAt("2026-12-11 21:32:08+00")!!
        val iso = parseRecordedAt("2026-12-11T21:32:07.999Z")!!
        assertEquals(true, iso.isBefore(pg))
    }

    @Test
    fun `blank, null and unusable input yield null`() {
        assertNull(parseRecordedAt(null))
        assertNull(parseRecordedAt("  "))
        assertNull(parseRecordedAt("yesterday"))
        assertNull(parseRecordedAt("2026-12-11"))
    }
}
