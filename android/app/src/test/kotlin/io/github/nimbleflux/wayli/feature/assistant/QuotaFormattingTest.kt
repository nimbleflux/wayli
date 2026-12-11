package io.github.nimbleflux.wayli.feature.assistant

import io.github.nimbleflux.wayli.assistant.AssistantDailyQuota
import io.github.nimbleflux.wayli.assistant.AssistantQuota
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class QuotaFormattingTest {

    @Test
    fun `near limit at 80 percent`() {
        assertTrue(quotaNearLimit(AssistantQuota(used = 160, limit = 200)))
        assertFalse(quotaNearLimit(AssistantQuota(used = 159, limit = 200)))
    }

    @Test
    fun `unlimited and missing halves are never near limit`() {
        assertFalse(quotaNearLimit(AssistantQuota(used = 99999, limit = 0)))
        assertFalse(quotaNearLimit(null))
        assertFalse(quotaNearLimit(AssistantQuota(used = 5, limit = null)))
    }

    @Test
    fun `strip visible only with a positive limit`() {
        assertFalse(quotaStripVisible(null))
        assertFalse(
            quotaStripVisible(
                AssistantDailyQuota(AssistantQuota(3, 0), AssistantQuota(10, 0), null),
            ),
        )
        assertTrue(
            quotaStripVisible(
                AssistantDailyQuota(AssistantQuota(3, 200), AssistantQuota(10, 0), null),
            ),
        )
    }

    @Test
    fun `formats both halves and the reset time`() {
        val line = formatQuotaLine(
            AssistantDailyQuota(
                requests = AssistantQuota(12, 200),
                tokens = AssistantQuota(4321, 100_000),
                resetsAt = "2026-12-12T00:00:00Z",
            ),
        )
        assertEquals("12/200 requests · 4321/100000 tokens", line?.substringBefore(" · resets"))
        assertTrue(line!!.contains(Regex(" · resets \\d{2}:\\d{2}$")), "got: $line")
    }

    @Test
    fun `skips unlimited halves`() {
        val line = formatQuotaLine(
            AssistantDailyQuota(
                requests = AssistantQuota(12, 0),
                tokens = AssistantQuota(4321, 100_000),
                resetsAt = null,
            ),
        )
        assertEquals("4321/100000 tokens", line)
    }

    @Test
    fun `null when nothing is limited`() {
        assertNull(
            formatQuotaLine(
                AssistantDailyQuota(AssistantQuota(3, 0), AssistantQuota(10, 0), null),
            ),
        )
    }

    @Test
    fun `omits reset when unparseable or absent`() {
        val line = formatQuotaLine(
            AssistantDailyQuota(
                requests = AssistantQuota(1, 10),
                tokens = null,
                resetsAt = "not-a-time",
            ),
        )
        assertEquals("1/10 requests", line)
    }
}