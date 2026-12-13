package io.github.nimbleflux.wayli.designsystem

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.Spring
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/**
 * A single tab in the bottom navigation bar.
 */
data class WayliTab(
    val route: String,
    val label: String,
    val icon: ImageVector,
)

/** Height of the box a dock tab puts its icon in. */
private val TabIconHeight = 36.dp

/** Space a dock tab leaves above its icon box. */
private val TabIconTop = 4.dp

/** Height allowed to the trailing slot's content: an IconButton's touch target. */
private val TrailingHeight = 48.dp

/** Lift that centres the trailing slot on the tabs' icon line. */
private val TrailingLift = TabIconTop + TabIconHeight / 2 - TrailingHeight / 2

/**
 * Floating dock-style bottom navigation bar.
 *
 * Modern design inspired by latest Material 3 Expressive and popular apps:
 * - Detached from screen edges — floats above content with generous margins
 * - Pill-shaped container with elevated surface and soft shadow
 * - Active tab gets a colored rounded-rectangle highlight behind the icon
 * - Smooth spring animation on tab switch
 * - Icon-only display keeps it compact; labels appear under active tab
 *
 * Everything inside is wrap-content or weighted, and must stay that way.
 * The dock is measured with the whole screen height available (it floats in
 * a bottom-aligned slot), so one fillMaxHeight child stretches the bar floor
 * to ceiling. A stock VerticalDivider does exactly that.
 */
@Composable
fun WayliBottomBar(
    tabs: List<WayliTab>,
    currentRoute: String?,
    onTabSelected: (String) -> Unit,
    modifier: Modifier = Modifier,
    /**
     * Optional quiet action at the dock's end, after a hairline — the
     * assistant entry. It sits on the tabs' icon line, in a strip
     * [TrailingHeight] tall, so a standard IconButton keeps its touch target.
     * Deliberately not a tab: no label, no highlight, and nothing floating
     * above the content.
     */
    trailing: (@Composable androidx.compose.foundation.layout.RowScope.() -> Unit)? = null,
) {
    Box(
        modifier = modifier
            .fillMaxWidth()
            .windowInsetsPadding(WindowInsets.navigationBars)
            .padding(horizontal = 20.dp)
            .padding(bottom = 12.dp),
        contentAlignment = Alignment.BottomCenter,
    ) {
        Surface(
            shape = RoundedCornerShape(28.dp),
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = 6.dp,
            shadowElevation = 12.dp,
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 8.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.SpaceEvenly,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                tabs.forEach { tab ->
                    val selected = currentRoute == tab.route
                    DockTabButton(
                        tab = tab,
                        selected = selected,
                        onClick = { onTabSelected(tab.route) },
                        modifier = Modifier.weight(1f),
                    )
                }
                if (trailing != null) {
                    Row(
                        // Top-aligned and lifted onto the icon line, where
                        // the tabs' icons are. Centred in the dock instead,
                        // the action would hang between the icons and their
                        // labels.
                        modifier = Modifier
                            .align(Alignment.Top)
                            .offset(y = TrailingLift)
                            .height(TrailingHeight),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            modifier = Modifier
                                .padding(horizontal = 4.dp)
                                .size(width = 1.dp, height = 24.dp)
                                .background(
                                    MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f),
                                ),
                        )
                        trailing()
                    }
                }
            }
        }
    }
}

@Composable
private fun DockTabButton(
    tab: WayliTab,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    // Animate the pill highlight opacity
    val highlightAlpha by animateFloatAsState(
        targetValue = if (selected) 1f else 0f,
        animationSpec = spring(
            dampingRatio = Spring.DampingRatioMediumBouncy,
            stiffness = Spring.StiffnessMediumLow,
        ),
        label = "dockHighlight",
    )
    // Animate icon scale slightly on selection
    val iconScale by animateFloatAsState(
        targetValue = if (selected) 1.15f else 1f,
        animationSpec = spring(
            dampingRatio = Spring.DampingRatioMediumBouncy,
            stiffness = Spring.StiffnessMedium,
        ),
        label = "dockIconScale",
    )

    Column(
        modifier = modifier
            .clickable(
                interactionSource = MutableInteractionSource(),
                indication = null,
                onClick = onClick,
            )
            .padding(top = TabIconTop, bottom = TabIconTop),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(contentAlignment = Alignment.Center) {
            // Pill highlight behind the icon
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(16.dp))
                    .background(
                        lerp(
                            Color.Transparent,
                            MaterialTheme.colorScheme.primary.copy(alpha = 0.15f),
                            highlightAlpha,
                        ),
                    )
                    .size(width = 48.dp, height = TabIconHeight),
            )
            // The icon
            Icon(
                imageVector = tab.icon,
                contentDescription = tab.label,
                tint = if (selected) {
                    MaterialTheme.colorScheme.primary
                } else {
                    MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f)
                },
                modifier = Modifier
                    .size(24.dp)
                    .clip(RoundedCornerShape(4.dp)),
            )
        }

        Spacer(Modifier.height(3.dp))

        Text(
            text = tab.label,
            style = MaterialTheme.typography.labelSmall,
            fontSize = MaterialTheme.typography.labelSmall.fontSize,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
            color = if (selected) {
                MaterialTheme.colorScheme.primary
            } else {
                MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f)
            },
            maxLines = 1,
            // The trailing slot takes width from the tabs; with five tabs and a
            // large font a label no longer fits, and should fade, not clip.
            overflow = TextOverflow.Ellipsis,
        )
    }
}
