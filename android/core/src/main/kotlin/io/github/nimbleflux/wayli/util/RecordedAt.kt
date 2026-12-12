package io.github.nimbleflux.wayli.util

import java.time.Instant
import java.time.OffsetDateTime

/**
 * A tracker point's record time as an [Instant], whichever wire form it
 * arrived in. The tables API sends ISO-8601 (`2026-12-11T21:32:07.123+00:00`);
 * the point RPCs print PostgreSQL's text form (`2026-12-11 21:32:07.123+00` —
 * a space for the `T`, and an offset without minutes). Null when it is
 * neither.
 */
fun parseRecordedAt(raw: String?): Instant? {
    val text = raw?.trim().orEmpty()
    if (text.isEmpty()) return null
    runCatching { return OffsetDateTime.parse(text).toInstant() }
    val postgresText = text
        .replace(' ', 'T')
        .replace(Regex("([+-]\\d{2})$"), "$1:00")
    return runCatching { OffsetDateTime.parse(postgresText).toInstant() }.getOrNull()
}
