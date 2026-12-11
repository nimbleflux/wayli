package io.github.nimbleflux.wayli.feature.assistant

import io.github.nimbleflux.wayli.assistant.AssistantDailyQuota
import io.github.nimbleflux.wayli.assistant.AssistantQuota
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** True when a quota half is at ≥80% of a positive limit (the web amber rule). */
internal fun quotaNearLimit(quota: AssistantQuota?): Boolean {
    val limit = quota?.limit ?: return false
    if (limit <= 0) return false // 0 = unlimited
    return (quota.used ?: 0) >= 0.8 * limit
}

/** The strip shows only when at least one half carries a positive limit. */
internal fun quotaStripVisible(quota: AssistantDailyQuota?): Boolean {
    if (quota == null) return false
    return (quota.requests?.limit ?: 0) > 0 || (quota.tokens?.limit ?: 0) > 0
}

/**
 * One-line quota summary: "12/200 requests · 4321/100000 tokens · resets
 * 14:30". Unlimited (zero-limit) halves are skipped; null when nothing is
 * limited, so the caller can hide the strip entirely.
 */
internal fun formatQuotaLine(quota: AssistantDailyQuota): String? {
    val parts = mutableListOf<String>()
    quota.requests?.takeIf { (it.limit ?: 0) > 0 }?.let {
        parts += "${it.used ?: 0}/${it.limit} requests"
    }
    quota.tokens?.takeIf { (it.limit ?: 0) > 0 }?.let {
        parts += "${it.used ?: 0}/${it.limit} tokens"
    }
    if (parts.isEmpty()) return null
    val line = StringBuilder(parts.joinToString(" · "))
    val resets = formatResetsAt(quota.resetsAt)
    if (resets != null) line.append(" · resets ").append(resets)
    return line.toString()
}

/** RFC3339 → local "HH:mm"; null when absent or unparseable. */
internal fun formatResetsAt(resetsAt: String?): String? {
    if (resetsAt.isNullOrBlank()) return null
    return runCatching {
        Instant.parse(resetsAt)
            .atZone(ZoneId.systemDefault())
            .format(DateTimeFormatter.ofPattern("HH:mm"))
    }.getOrNull()
}