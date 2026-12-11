package io.github.nimbleflux.wayli.designsystem.map

import android.content.Context
import android.graphics.PointF
import android.os.Bundle
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import kotlin.math.ln
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.OnMapReadyCallback
import org.maplibre.android.maps.Style
import org.maplibre.android.style.expressions.Expression
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.PropertyFactory
import org.maplibre.android.style.layers.SymbolLayer
import org.maplibre.android.style.sources.GeoJsonOptions
import org.maplibre.android.style.sources.GeoJsonSource
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.ui.unit.dp

data class MapPoint(
    val lat: Double,
    val lng: Double,
    val title: String? = null,
    val color: String = "#233869",
    /** Part of the host's current selection (a tapped point's travel section): drawn with a ring. */
    val selected: Boolean = false,
)

/** A geotagged Immich photo marker (#13). [id] is the Immich asset id. */
data class MapPhoto(
    val id: String,
    val lat: Double,
    val lng: Double,
)

data class MapTrack(
    val points: List<LatLng>,
    val color: String = "#3b82f6",
    val width: Float = 4f,
)

/**
 * Reusable MapLibre composable. Renders a vector map with OpenFreeMap
 * tiles (same as the web app). No Google dependency — works in both flavors.
 *
 * Lifecycle: forwards the host's create/start/resume/pause/stop/destroy to the
 * underlying [MapView] (via [DefaultLifecycleObserver]) so it doesn't leak GPU
 * * memory or crash on backgrounding. [darkTheme] resolves LIGHT/DARK/SYSTEM so
 * * the map follows the app theme (see LocalWayliDarkTheme). Per-point [MapPoint]
 * colors are honored, GeoJSON is built with kotlinx.serialization (no string
 * injection), and points/tracks re-render when the arguments change.
 */
@Composable
fun WayliMap(
    modifier: Modifier = Modifier,
    points: List<MapPoint> = emptyList(),
    tracks: List<MapTrack> = emptyList(),
    center: LatLng? = null,
    zoom: Double = 10.0,
    // Defaults to the APP theme (LIGHT/DARK/SYSTEM setting), not just the OS
    // one — see LocalWayliDarkTheme.
    darkTheme: Boolean = io.github.nimbleflux.wayli.designsystem.LocalWayliDarkTheme.current,
    /**
     * Mini maps embedded in scrollable lists must disable pan: a full-gesture
     * MapView steals vertical drags from the surrounding LazyColumn, which is
     * exactly the "sometimes it pans, sometimes it scrolls" lottery. Pinch
     * zoom stays enabled (it doesn't conflict with list scrolling); an expand
     * affordance opens a fullscreen map with all gestures.
     */
    panEnabled: Boolean = true,
    /** Zoom +/- and reframe buttons (fullscreen maps; mini cards go without). */
    controls: Boolean = false,
    /**
     * Bottom offset of the [controls] row. Fullscreen maps float beneath the
     * app's bottom dock and raise the buttons above it via
     * `rememberDockClearance()`; the default keeps cards/hero maps untouched.
     */
    controlsBottomPadding: androidx.compose.ui.unit.Dp = 12.dp,
    /** Geotagged Immich photos (#13): purple circles, tap → [onPhotoTap]. */
    photos: List<MapPhoto> = emptyList(),
    onPhotoTap: ((MapPhoto) -> Unit)? = null,
    /**
     * Tracker-point tap (#338): the resolved point — [MapPoint.title] carries
     * the record time used to fetch the full row. Only individual (unclustered)
     * points fire this; clusters zoom instead.
     */
    onPointTap: ((MapPoint) -> Unit)? = null,
    /**
     * Camera-idle callback carrying the visible bounds (#336). Fires on
     * every camera settle (including after the initial framing animation)
     * and once per style load, so a viewport can load its first frame
     * without user interaction.
     */
    onViewportIdle: ((bounds: LatLngBounds) -> Unit)? = null,
    /**
     * Native clustering (#337): nearby points merge into count bubbles that
     * zoom on tap. Opt-in — the fullscreen map enables it; embedded mini
     * maps keep rendering individual points exactly as before.
     */
    cluster: Boolean = false,
) {
    // MapLibre.getInstance() is called in WayliApplication.onCreate() — must
    // happen before any MapView is created.
    val context: Context = LocalContext.current
    val mapView = remember { MapView(context) }
    val lifecycleOwner = LocalLifecycleOwner.current

    var mapRef by remember { mutableStateOf<MapLibreMap?>(null) }
    var styleRef by remember { mutableStateOf<Style?>(null) }
    // Track layers/sources we add so we can clean them up before re-rendering.
    val addedLayerIds = remember { mutableStateListOf<String>() }
    val addedSourceIds = remember { mutableStateListOf<String>() }
    // Unified tap listener (#13 photos, #337 cluster zoom, #338 point detail)
    // — replaced on re-render, removed on dispose.
    var tapClickListener by remember { mutableStateOf<MapLibreMap.OnMapClickListener?>(null) }
    // Read at event time so the once-registered idle listener never goes stale.
    val currentOnViewportIdle by rememberUpdatedState(onViewportIdle)
    // Set by the first auto-frame; only a map whose points follow the camera
    // consults it (see the render effect).
    val autoFramed = remember { AtomicBoolean(false) }

    // Forward the host lifecycle to MapView (the previous version only called
    // onCreate, which leaked the map and could crash when backgrounded).
    DisposableEffect(lifecycleOwner) {
        val observer = object : DefaultLifecycleObserver {
            override fun onCreate(owner: LifecycleOwner) = mapView.onCreate(Bundle())
            override fun onStart(owner: LifecycleOwner) = mapView.onStart()
            override fun onResume(owner: LifecycleOwner) = mapView.onResume()
            override fun onPause(owner: LifecycleOwner) = mapView.onPause()
            override fun onStop(owner: LifecycleOwner) = mapView.onStop()
            override fun onDestroy(owner: LifecycleOwner) {
                tapClickListener?.let { mapRef?.removeOnMapClickListener(it) }
                mapView.onDestroy()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            mapView.onDestroy()
        }
    }

    // OpenFreeMap vector styles (free, no API key): Positron for light,
    // Dark for dark — the same look as the web app's basemaps. The style
    // JSON loads over HTTPS; tiles/sprites/glyphs stream from OpenFreeMap.
    val styleUrl = if (darkTheme) {
        "https://tiles.openfreemap.org/styles/dark"
    } else {
        "https://tiles.openfreemap.org/styles/positron"
    }

    Box(modifier = modifier) {
        AndroidView(
            factory = {
                mapView.apply {
                    getMapAsync(OnMapReadyCallback { map: MapLibreMap ->
                        if (panEnabled) {
                            map.uiSettings.isScrollGesturesEnabled = true
                        } else {
                            // A static mini map must not intercept ANY gesture —
                            // an AndroidView that steals touches breaks both list
                            // scrolling and pull-to-refresh around it.
                            map.uiSettings.setAllGesturesEnabled(false)
                        }
                        // The compass rose duplicates the gesture experience
                        // and clutters small cards; attribution stays.
                        map.uiSettings.isCompassEnabled = false
                        mapRef = map
                        // Viewport idle (#336): registered once per map; the
                        // callback is read through state so it never goes stale.
                        map.addOnCameraIdleListener(
                            MapLibreMap.OnCameraIdleListener {
                                val callback = currentOnViewportIdle ?: return@OnCameraIdleListener
                                map.visibleBoundsOrNull()?.let { bounds ->
                                    runCatching { callback(bounds) }
                                }
                            },
                        )
                    })
                }
            },
            modifier = Modifier.matchParentSize(),
        )

        if (controls) {
            Row(
                modifier = Modifier
                    .align(androidx.compose.ui.Alignment.BottomEnd)
                    .padding(start = 12.dp, end = 12.dp, bottom = controlsBottomPadding),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                MapControlButton("−", contentDescription = "Zoom out") {
                    mapRef?.moveCamera(CameraUpdateFactory.zoomOut())
                }
                MapControlButton("+", contentDescription = "Zoom in") {
                    mapRef?.moveCamera(CameraUpdateFactory.zoomIn())
                }
                MapControlButton("⌖", contentDescription = "Recenter on track") {
                    val map = mapRef ?: return@MapControlButton
                    val all = points.map { LatLng(it.lat, it.lng) } + tracks.flatMap { it.points }
                    if (all.isNotEmpty()) {
                        runCatching {
                            val bounds = LatLngBounds.Builder().includes(all).build()
                            map.animateCamera(CameraUpdateFactory.newLatLngBounds(bounds, 100))
                        }
                    }
                }
            }
        }
    }

    // Apply (and re-apply) the style whenever the theme changes — the factory
    // runs once, so a theme switch mid-session would otherwise leave the map
    // frozen on the old palette. MapLibre preserves the camera across
    // setStyle; layers/sources re-add via the styleRef effect below.
    LaunchedEffect(mapRef, darkTheme) {
        val map = mapRef ?: return@LaunchedEffect
        map.setStyle(Style.Builder().fromUri(styleUrl)) { style: Style ->
            styleRef = style
        }
    }

    // Render points/tracks whenever the style is ready or the data changes.
    LaunchedEffect(styleRef, points, tracks, photos) {
        val style = styleRef ?: return@LaunchedEffect
        val map = mapRef ?: return@LaunchedEffect

        // Remove previously added layers/sources.
        addedLayerIds.toList().forEach { runCatching { style.removeLayer(it) } }
        addedSourceIds.toList().forEach { runCatching { style.removeSource(it) } }
        addedLayerIds.clear()
        addedSourceIds.clear()

        val pointsLayers = addPointsToMap(style, points, cluster) { layerId, sourceId ->
            addedLayerIds += layerId
            addedSourceIds += sourceId
        }
        addTracksToMap(style, tracks) { layerId, sourceId ->
            addedLayerIds += layerId
            addedSourceIds += sourceId
        }

        val photoLayerId = addPhotosToMap(style, photos) { layerId, sourceId ->
            addedLayerIds += layerId
            addedSourceIds += sourceId
        }

        // Tap resolution — one listener, removed and re-added on every
        // re-render (MapLibre listeners accumulate otherwise):
        // 1. cluster → zoom toward it (#337)
        // 2. individual point → detail callback (#338)
        // 3. photo → photo callback (#13)
        tapClickListener?.let { map.removeOnMapClickListener(it) }
        tapClickListener = null
        if (points.isNotEmpty() || (onPhotoTap != null && photos.isNotEmpty())) {
            val listener = MapLibreMap.OnMapClickListener { latLng ->
                val screenPoint = map.projection.toScreenLocation(latLng)
                val clusterLayer = pointsLayers.clusterLayerId
                if (clusterLayer != null) {
                    val cluster = map.queryRenderedFeatures(screenPoint, clusterLayer)
                        .firstOrNull { it.stringProp("point_count") != null }
                    if (cluster != null) {
                        zoomToCluster(map, cluster)
                        return@OnMapClickListener true
                    }
                }
                val pointLayer = pointsLayers.pointsLayerId
                if (pointLayer != null && onPointTap != null) {
                    val hit = map.queryRenderedFeatures(screenPoint, pointLayer).firstOrNull()
                    val geometry = hit?.geometry() as? org.maplibre.geojson.Point
                    if (hit != null && geometry != null) {
                        onPointTap(
                            MapPoint(
                                lat = geometry.latitude(),
                                lng = geometry.longitude(),
                                title = hit.stringProp("title"),
                                color = hit.stringProp("color") ?: "#233869",
                            ),
                        )
                        return@OnMapClickListener true
                    }
                }
                if (onPhotoTap != null && photos.isNotEmpty() && photoLayerId != null) {
                    val tapped = map.queryRenderedFeatures(screenPoint, photoLayerId)
                        .firstOrNull()
                        ?.stringProp("assetId")
                    val photo = tapped?.let { id -> photos.firstOrNull { it.id == id } }
                    if (photo != null) {
                        onPhotoTap(photo)
                        return@OnMapClickListener true
                    }
                }
                false
            }
            map.addOnMapClickListener(listener)
            tapClickListener = listener
        }

        // If no explicit center was supplied, frame the geometry — for a map
        // whose points follow the camera, only the first time (see
        // [autoFrameDue]). The recenter button frames on demand afterwards.
        if (autoFrameDue(explicitCenter = center != null, pointsFollowCamera = onViewportIdle != null, framed = autoFramed.get())) {
            val all = points.map { LatLng(it.lat, it.lng) } + tracks.flatMap { it.points }
            if (all.isNotEmpty()) {
                runCatching {
                    val bounds = LatLngBounds.Builder().includes(all).build()
                    map.animateCamera(CameraUpdateFactory.newLatLngBounds(bounds, 100))
                    autoFramed.set(true)
                }
            }
        }
    }

    // Apply the explicit camera position when a center is supplied.
    LaunchedEffect(styleRef, center, zoom) {
        val map = mapRef ?: return@LaunchedEffect
        center?.let { c ->
            map.cameraPosition = CameraPosition.Builder().target(c).zoom(zoom).build()
        }
    }

    // Emit the initial viewport once per style load (#336) so the first
    // frame's points load without camera movement. Camera settles — including
    // the framing animation — also fire the idle listener.
    LaunchedEffect(styleRef) {
        val map = mapRef ?: return@LaunchedEffect
        val callback = onViewportIdle ?: return@LaunchedEffect
        map.visibleBoundsOrNull()?.let { bounds -> runCatching { callback(bounds) } }
    }
}

/**
 * Whether the render effect should (re)frame the geometry.
 *
 * A map whose points follow the camera — viewport loading — frames ONCE.
 * Its points change because the camera moved, so framing them is a loop:
 * fitting them pads the view, the wider view loads more points, those fit
 * wider still. The camera walked back out after every zoom-in, and kept
 * going on its own. Every other map keeps framing on each data change, as
 * before: its data changes only when the host loads something else.
 */
internal fun autoFrameDue(explicitCenter: Boolean, pointsFollowCamera: Boolean, framed: Boolean): Boolean =
    !explicitCenter && !(pointsFollowCamera && framed)

/**
 * The map's visible bounds as a [LatLngBounds], projected from the screen
 * corners (MapLibre 11.x exposes no bounds property on [Projection]).
 * Null while the view has no size yet.
 */
private fun MapLibreMap.visibleBoundsOrNull(): LatLngBounds? {
    val viewWidth = width
    val viewHeight = height
    if (viewWidth <= 0 || viewHeight <= 0) return null
    val southWest = projection.fromScreenLocation(PointF(0f, viewHeight.toFloat()))
    val northEast = projection.fromScreenLocation(PointF(viewWidth.toFloat(), 0f))
    return runCatching {
        LatLngBounds.Builder().include(southWest).include(northEast).build()
    }.getOrNull()
}

// ---- GeoJSON builders (safe — uses kotlinx.serialization, no string concat) ----

private fun pointFeatureGeoJson(point: MapPoint): kotlinx.serialization.json.JsonObject = buildJsonObject {
    put("type", "Feature")
    putJsonObject("geometry") {
        put("type", "Point")
        putJsonArray("coordinates") {
            add(point.lng)
            add(point.lat)
        }
    }
    putJsonObject("properties") {
        put("color", point.color)
        point.title?.let { put("title", it) }
        put("selected", point.selected)
    }
}

private fun trackFeatureGeoJson(track: MapTrack): kotlinx.serialization.json.JsonObject = buildJsonObject {
    put("type", "Feature")
    putJsonObject("geometry") {
        put("type", "LineString")
        putJsonArray("coordinates") {
            track.points.forEach { p ->
                add(buildJsonArray { add(p.longitude); add(p.latitude) })
            }
        }
    }
    putJsonObject("properties") {
        put("color", track.color)
    }
}

private fun featureCollection(features: List<kotlinx.serialization.json.JsonObject>): String = buildJsonObject {
    put("type", "FeatureCollection")
    putJsonArray("features") {
        // add(JsonObject) keeps features nested — stringifying them first
        // would wrap every feature in quotes and MapLibre would drop them.
        features.forEach { add(it) }
    }
}.toString()

// ---- Layer management ----

private val layerIdCounter = AtomicInteger(0)

private fun nextId() = layerIdCounter.incrementAndGet()

/** Layer ids the tap listener needs for cluster/point resolution (#337/#338). */
private data class PointsLayerIds(
    val clusterLayerId: String? = null,
    val pointsLayerId: String? = null,
)

/** Clustering tuning (#337): below this zoom, nearby points merge into bubbles. */
private const val CLUSTER_MAX_ZOOM = 14
private const val CLUSTER_RADIUS = 50

/**
 * Adds the points layer (#337): with [cluster] on, one clustered GeoJSON
 * source drives a count bubble (circle + label) for cluster features plus a
 * data-driven-colour circle layer for individual points; with it off, the
 * same source renders every point individually (the pre-clustering look the
 * embedded mini maps keep). [register] records the created ids for cleanup.
 */
private fun addPointsToMap(
    style: Style,
    points: List<MapPoint>,
    cluster: Boolean,
    register: (layerId: String, sourceId: String) -> Unit,
): PointsLayerIds {
    if (points.isEmpty()) return PointsLayerIds()
    val sourceId = "wayli-points-${nextId()}-src"
    val features = featureCollection(points.map(::pointFeatureGeoJson))
    style.addSource(
        if (cluster) {
            GeoJsonSource(
                sourceId,
                features,
                GeoJsonOptions()
                    .withCluster(true)
                    .withClusterMaxZoom(CLUSTER_MAX_ZOOM)
                    .withClusterRadius(CLUSTER_RADIUS),
            )
        } else {
            GeoJsonSource(sourceId, features)
        },
    )

    val clusterFilter = Expression.has("point_count")
    val singleFilter = Expression.not(Expression.has("point_count"))

    var bubbleId: String? = null
    if (cluster) {
        bubbleId = "wayli-cluster-${nextId()}"
        style.addLayer(
            CircleLayer(bubbleId, sourceId)
                .withProperties(
                    PropertyFactory.circleRadius(16f),
                    PropertyFactory.circleColor("#233869"),
                    PropertyFactory.circleStrokeWidth(2f),
                    PropertyFactory.circleStrokeColor("#ffffff"),
                    PropertyFactory.circleOpacity(0.92f),
                )
                .withFilter(clusterFilter),
        )
        register(bubbleId, sourceId)

        val labelId = "wayli-cluster-label-${nextId()}"
        style.addLayer(
            SymbolLayer(labelId, sourceId)
                .withProperties(
                    PropertyFactory.textField(Expression.get("point_count_abbreviated")),
                    PropertyFactory.textColor("#ffffff"),
                    PropertyFactory.textSize(12f),
                )
                .withFilter(clusterFilter),
        )
        register(labelId, sourceId)
    }

    val singleId = "wayli-points-circle-${nextId()}"
    style.addLayer(
        CircleLayer(singleId, sourceId)
            .withProperties(
                PropertyFactory.circleRadius(7f),
                PropertyFactory.circleColor(Expression.get("color")),
                PropertyFactory.circleStrokeWidth(2f),
                PropertyFactory.circleStrokeColor("#ffffff"),
            )
            .withFilter(singleFilter),
    )
    register(singleId, sourceId)

    if (points.any { it.selected }) {
        // Selected points draw a second time, as a ring around their dot —
        // the highlight the web gives a selected travel section. Clustered
        // points are skipped by the same filter as the dots themselves.
        val ringId = "wayli-points-selected-${nextId()}"
        style.addLayer(
            CircleLayer(ringId, sourceId)
                .withProperties(
                    PropertyFactory.circleRadius(11f),
                    PropertyFactory.circleColor("#00000000"),
                    PropertyFactory.circleStrokeWidth(3f),
                    PropertyFactory.circleStrokeColor("#ffffff"),
                )
                .withFilter(
                    Expression.all(
                        singleFilter,
                        Expression.eq(Expression.get("selected"), Expression.literal(true)),
                    ),
                ),
        )
        register(ringId, sourceId)
    }

    return PointsLayerIds(clusterLayerId = bubbleId, pointsLayerId = singleId)
}

/**
 * Zoom toward a tapped cluster (#337). MapLibre SDK 11.8 exposes no cluster
 * child-bounds extension, so this animates to the cluster centroid with a
 * count-scaled increment (~+1 zoom level per 4× points, capped at +5) —
 * repeated taps drill down until individual points render at
 * [CLUSTER_MAX_ZOOM].
 */
private fun zoomToCluster(map: MapLibreMap, cluster: org.maplibre.geojson.Feature) {
    val point = cluster.geometry() as? org.maplibre.geojson.Point ?: return
    val count = cluster.stringProp("point_count")?.toIntOrNull() ?: 1
    val currentZoom = map.cameraPosition.zoom
    val increment = (1.0 + ln(count.toDouble()) / (2.0 * ln(2.0))).coerceAtMost(5.0)
    map.animateCamera(
        CameraUpdateFactory.newLatLngZoom(
            LatLng(point.latitude(), point.longitude()),
            currentZoom + increment,
        ),
    )
}

/**
 * A feature property as a string, without referencing gson types (they are
 * not a declared dependency here). [toString] on a string primitive is
 * quoted; numbers arrive bare. Null-ish values read as null.
 */
private fun org.maplibre.geojson.Feature.stringProp(key: String): String? {
    val raw = getProperty(key)?.toString() ?: return null
    if (raw == "null") return null
    return if (raw.length >= 2 && raw.startsWith("\"") && raw.endsWith("\"")) {
        raw.substring(1, raw.length - 1)
    } else {
        raw
    }
}

/**
 * Adds the Immich photo layer: one purple circle per photo, each carrying its
 * asset id as an `assetId` feature property for tap resolution (#13).
 */
private fun addPhotosToMap(
    style: Style,
    photos: List<MapPhoto>,
    register: (layerId: String, sourceId: String) -> Unit,
): String? {
    if (photos.isEmpty()) return null
    val layerId = "wayli-immich-photos-${nextId()}"
    val sourceId = "$layerId-src"
    val features = photos.map { photo ->
        buildJsonObject {
            put("type", "Feature")
            putJsonObject("geometry") {
                put("type", "Point")
                putJsonArray("coordinates") {
                    add(photo.lng)
                    add(photo.lat)
                }
            }
            putJsonObject("properties") {
                put("assetId", photo.id)
            }
        }
    }
    style.addSource(GeoJsonSource(sourceId, featureCollection(features)))
    style.addLayer(
        CircleLayer(layerId, sourceId).withProperties(
            PropertyFactory.circleRadius(6f),
            PropertyFactory.circleColor("#a855f7"),
            PropertyFactory.circleStrokeWidth(2f),
            PropertyFactory.circleStrokeColor("#ffffff"),
        ),
    )
    register(layerId, sourceId)
    return layerId
}

private fun addTracksToMap(
    style: Style,
    tracks: List<MapTrack>,
    register: (layerId: String, sourceId: String) -> Unit,
) {
    if (tracks.isEmpty()) return
    tracks.forEachIndexed { index, track ->
        if (track.points.size < 2) return@forEachIndexed
        val id = "wayli-track-$index-${nextId()}"
        val sourceId = "$id-src"
        style.addSource(GeoJsonSource(sourceId, trackFeatureGeoJson(track).toString()))
        style.addLayer(
            LineLayer(id, sourceId).withProperties(
                PropertyFactory.lineColor(track.color),
                PropertyFactory.lineWidth(track.width),
                PropertyFactory.lineOpacity(0.7f),
            ),
        )
        register(id, sourceId)
    }
}

/** Small round overlay button for the map's zoom/reframe controls. */
@androidx.compose.runtime.Composable
private fun MapControlButton(
    label: String,
    contentDescription: String,
    onClick: () -> Unit,
) {
    androidx.compose.material3.Surface(
        onClick = onClick,
        shape = androidx.compose.foundation.shape.CircleShape,
        color = androidx.compose.material3.MaterialTheme.colorScheme.surface.copy(alpha = 0.92f),
        tonalElevation = 2.dp,
        modifier = Modifier.size(44.dp),
    ) {
        Box(contentAlignment = androidx.compose.ui.Alignment.Center, modifier = Modifier.fillMaxSize()) {
            androidx.compose.material3.Text(
                label,
                style = androidx.compose.material3.MaterialTheme.typography.titleLarge,
                color = androidx.compose.material3.MaterialTheme.colorScheme.onSurface,
            )
        }
    }
}
