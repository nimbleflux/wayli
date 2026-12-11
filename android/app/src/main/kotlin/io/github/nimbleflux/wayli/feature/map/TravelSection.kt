package io.github.nimbleflux.wayli.feature.map

import io.github.nimbleflux.wayli.designsystem.TransportModeColors
import io.github.nimbleflux.wayli.designsystem.map.MapPoint
import io.github.nimbleflux.wayli.models.TravelSection
import io.github.nimbleflux.wayli.util.parseRecordedAt
import java.time.Duration
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * What the point sheet shows about the tapped point's travel section: the run
 * of consecutive points, the tapped one included, with no gap over five
 * minutes — the unit the web relabels, and the unit the map rings here.
 */
sealed interface TravelSectionUi {
    /** No point is selected, or the instance could not look the section up (no
     * `travel-section` RPC, or the call failed): the sheet omits the block. */
    data object Hidden : TravelSectionUi
    data object Loading : TravelSectionUi
    data class Ready(
        val section: TravelSection,
        /** A relabel is in flight; the picker waits for it. */
        val updating: Boolean = false,
        /** The last relabel was refused; the picker is offered again. */
        val failed: Boolean = false,
    ) : TravelSectionUi
}

/** The relabel picker's modes, in the order the web offers them. */
internal val TRAVEL_SECTION_MODES: List<String> = listOf(
    "walking",
    "running",
    "cycling",
    "car",
    "train",
    "airplane",
    "boat",
    "swimming",
    "stationary",
)

/**
 * The viewport's points with [section]'s flagged, for the ring highlight. A
 * null section clears the selection.
 */
internal fun List<MapPoint>.selecting(section: TravelSection?): List<MapPoint> = map { point ->
    val inSection = section != null && section.contains(point.title)
    if (inSection == point.selected) point else point.copy(selected = inSection)
}

/** Gives the points of [section] the colour of [mode], as a relabel lands. */
internal fun List<MapPoint>.relabelled(section: TravelSection, mode: String): List<MapPoint> = map { point ->
    if (section.contains(point.title)) point.copy(color = TransportModeColors.hexFor(mode)) else point
}

/**
 * "14:02 – 14:46 · 44 min · 304 points · car, detected" — times in [zone]; the
 * end carries its day when the section runs past midnight. Null when a record
 * time does not parse.
 */
internal fun formatTravelSection(
    section: TravelSection,
    zone: ZoneId = ZoneId.systemDefault(),
    locale: Locale = Locale.getDefault(),
): String? {
    val start = parseRecordedAt(section.startRecordedAt)?.atZone(zone) ?: return null
    val end = parseRecordedAt(section.endRecordedAt)?.atZone(zone) ?: return null
    val time = DateTimeFormatter.ofPattern(
        if (start.toLocalDate() == end.toLocalDate()) "HH:mm" else "d MMM HH:mm",
        locale,
    )
    val parts = listOf(
        "${start.format(time)} – ${end.format(time)}",
        formatSectionDuration(section.durationSeconds),
        "${section.pointCount} points",
        when {
            section.dominantMode == null -> "no mode yet"
            section.hasManualMode -> "${section.dominantMode}, set by hand"
            else -> "${section.dominantMode}, detected"
        },
    )
    return parts.joinToString(" · ")
}

/** "44 min", or "1 h 15 min" from an hour up. */
internal fun formatSectionDuration(seconds: Long): String {
    val minutes = Duration.ofSeconds(seconds).toMinutes()
    return if (minutes < 60) "$minutes min" else "${minutes / 60} h ${minutes % 60} min"
}
