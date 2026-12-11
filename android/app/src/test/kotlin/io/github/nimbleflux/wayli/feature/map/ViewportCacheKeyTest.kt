package io.github.nimbleflux.wayli.feature.map

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals

class ViewportCacheKeyTest {

    @Test
    fun `same cell yields the same key`() {
        val a = viewportCacheKey("2026-11-01", "2026-12-01", 52.371, 4.891, 52.379, 4.899)
        val b = viewportCacheKey("2026-11-01", "2026-12-01", 52.372, 4.892, 52.378, 4.898)
        assertEquals(a, b)
    }

    @Test
    fun `crossing a cell yields a different key`() {
        val a = viewportCacheKey("2026-11-01", "2026-12-01", 52.371, 4.891, 52.379, 4.899)
        val b = viewportCacheKey("2026-11-01", "2026-12-01", 52.381, 4.891, 52.389, 4.899)
        assertNotEquals(a, b)
    }

    @Test
    fun `different date range yields a different key`() {
        val a = viewportCacheKey("2026-11-01", "2026-12-01", 52.371, 4.891, 52.379, 4.899)
        val b = viewportCacheKey("2026-10-01", "2026-12-01", 52.371, 4.891, 52.379, 4.899)
        assertNotEquals(a, b)
    }

    @Test
    fun `negative coordinates stay consistent`() {
        val a = viewportCacheKey("s", "e", -33.91, -70.61, -33.89, -70.59)
        val b = viewportCacheKey("s", "e", -33.905, -70.605, -33.885, -70.585)
        assertEquals(a, b)
    }
}