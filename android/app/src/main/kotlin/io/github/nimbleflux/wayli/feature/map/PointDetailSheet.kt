package io.github.nimbleflux.wayli.feature.map

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import io.github.nimbleflux.wayli.designsystem.TransportModeColors
import io.github.nimbleflux.wayli.models.TrackerPoint
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * The tracker-point detail sheet (#338): what a single tracker point knows
 * about itself — when, how fast, how high, which way, how the trip was
 * classified, and where it happened (geocoded address). Opens from a
 * fullscreen-map point tap.
 *
 * Below the facts sits the point's travel section ([section]), with the
 * picker that relabels it — the web's location-data panel. The map rings the
 * section's points meanwhile; [onSectionModeSelected] receives the chosen
 * mode, or null to hand the section back to automatic detection.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PointDetailSheet(
    point: TrackerPoint,
    onDismiss: () -> Unit,
    section: TravelSectionUi = TravelSectionUi.Hidden,
    onSectionModeSelected: (String?) -> Unit = {},
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 24.dp)
                .padding(bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = formatRecordedAt(point.recordedAt) ?: point.recordedAt,
                style = MaterialTheme.typography.titleMedium,
            )
            // Stored speed is m/s (Android Location / OwnTracks convention) —
            // formatSpeed converts to the km/h number.
            DetailRow("Speed", point.speed?.let { "${io.github.nimbleflux.wayli.repo.formatSpeed(it)} km/h" })
            DetailRow("Altitude", point.altitude?.let { "%.0f m".format(it) })
            DetailRow("Heading", point.heading?.let { "$it°" })
            DetailRow(
                "Transport mode",
                formatTransportMode(point.transportMode, point.transportModeConfidence),
            )
            DetailRow("Accuracy", point.accuracy?.let { "± %.0f m".format(it) })
            DetailRow("Country", point.countryCode?.uppercase())
            DetailRow("Address", geocodeAddress(point.geocode))
            TravelSectionBlock(section, onSectionModeSelected)
        }
    }
}

/** The travel-section block: nothing, a progress line, or the summary and the picker. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TravelSectionBlock(section: TravelSectionUi, onModeSelected: (String?) -> Unit) {
    when (section) {
        is TravelSectionUi.Hidden -> Unit
        TravelSectionUi.Loading -> Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
            Text(
                text = "Finding the travel section…",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        is TravelSectionUi.Ready -> {
            HorizontalDivider()
            Text(text = "Travel section", style = MaterialTheme.typography.titleSmall)
            Text(
                text = formatTravelSection(section.section)
                    ?: "${section.section.startRecordedAt} – ${section.section.endRecordedAt}",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                // "Auto" is picked while the detector owns the section.
                ModeChip(
                    label = "Auto",
                    color = null,
                    selected = !section.section.hasManualMode,
                    enabled = !section.updating,
                    onClick = { onModeSelected(null) },
                )
                TRAVEL_SECTION_MODES.forEach { mode ->
                    ModeChip(
                        label = mode.replaceFirstChar { it.uppercase() },
                        color = TransportModeColors.forMode(mode),
                        selected = section.section.hasManualMode && section.section.dominantMode == mode,
                        enabled = !section.updating,
                        onClick = { onModeSelected(mode) },
                    )
                }
            }
            if (section.failed) {
                Text(
                    text = "Couldn’t update the travel section. Try again.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }
        }
    }
}

/** One mode of the picker; a mode carries its map colour as a dot, "Auto" does not. */
@Composable
private fun ModeChip(
    label: String,
    selected: Boolean,
    enabled: Boolean,
    color: Color?,
    onClick: () -> Unit,
) {
    FilterChip(
        selected = selected,
        onClick = onClick,
        enabled = enabled,
        label = { Text(label) },
        leadingIcon = color?.let { dot ->
            {
                Box(
                    Modifier
                        .size(10.dp)
                        .background(dot, CircleShape),
                )
            }
        },
    )
}

@Composable
private fun DetailRow(label: String, value: String?) {
    Row(modifier = Modifier.fillMaxWidth()) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(modifier = Modifier.width(16.dp))
        Text(
            text = value ?: "—",
            style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier.weight(1f),
        )
    }
}

/** "Car (85%)" — mode plus detection confidence when present. */
internal fun formatTransportMode(mode: String?, confidence: Double?): String? {
    if (mode.isNullOrBlank()) return null
    val name = mode.replaceFirstChar { it.uppercase() }
    val pct = confidence?.let { " (${(it * 100).toInt()}%)" } ?: ""
    return name + pct
}

/**
 * The stored geocode is a Pelias-style feature:
 * `{type: Feature, geometry: …, properties: {label?, name?, housenumber?,
 * street?, postalcode?, locality?/city?, region?, country?, address?…}}`.
 * Prefer the full label, then the name, then assemble the address parts.
 * Null when nothing usable is stored.
 */
internal fun geocodeAddress(geocode: JsonElement?): String? {
    val properties = (geocode as? JsonObject)?.get("properties") as? JsonObject ?: return null

    fun prop(key: String): String? =
        (properties[key] as? JsonPrimitive)?.contentOrNull
            ?.takeIf { it.isNotBlank() && it != "null" }

    prop("label")?.let { return it }
    prop("name")?.let { return it }

    val street = listOfNotNull(prop("housenumber"), prop("street"))
        .joinToString(" ")
        .takeIf { it.isNotBlank() }
    val parts = listOfNotNull(
        street,
        prop("postalcode"),
        prop("locality") ?: prop("city"),
        prop("region"),
        prop("country"),
    ).distinct()
    return parts.joinToString(", ").takeIf { it.isNotBlank() }
}

/** ISO timestamp → local "EEE d MMM yyyy, HH:mm"; null when unparseable. */
internal fun formatRecordedAt(recordedAt: String): String? = runCatching {
    java.time.OffsetDateTime.parse(recordedAt)
        .atZoneSameInstant(java.time.ZoneId.systemDefault())
        .format(java.time.format.DateTimeFormatter.ofPattern("EEE d MMM yyyy, HH:mm"))
}.getOrNull()