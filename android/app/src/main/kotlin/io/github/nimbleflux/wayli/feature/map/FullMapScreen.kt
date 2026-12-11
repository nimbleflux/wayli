package io.github.nimbleflux.wayli.feature.map

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBars
import androidx.compose.ui.unit.dp
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.hilt.navigation.compose.hiltViewModel
import dagger.hilt.android.lifecycle.HiltViewModel
import io.github.nimbleflux.fluxbase.FluxbaseClient
import io.github.nimbleflux.fluxbase.FluxbaseError
import io.github.nimbleflux.wayli.designsystem.MapLegend
import io.github.nimbleflux.wayli.designsystem.map.MapPoint
import io.github.nimbleflux.wayli.designsystem.map.MapTrack
import io.github.nimbleflux.wayli.designsystem.map.MapPhoto
import io.github.nimbleflux.wayli.designsystem.map.WayliMap
import io.github.nimbleflux.wayli.demo.DemoManager
import io.github.nimbleflux.wayli.designsystem.toDates
import io.github.nimbleflux.wayli.models.ViewportPoint
import io.github.nimbleflux.wayli.repo.ImmichRepository
import io.github.nimbleflux.wayli.repo.StatsRepository
import io.github.nimbleflux.wayli.repo.TripRepository
import javax.inject.Inject
import kotlin.math.floor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.maplibre.android.geometry.LatLng

/**
 * Fullscreen, fully-interactive map. Mini maps inside scrollable lists have
 * pan disabled (gesture conflict), so their expand affordances land here:
 * with an optional tripId it draws that trip's track; otherwise the track
 * for the selected stats range.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FullMapScreen(
    onBack: () -> Unit,
    viewModel: FullMapViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsState()
    val viewportPoints by viewModel.viewportPoints.collectAsState()
    val viewportAvailable by viewModel.viewportAvailable.collectAsState()
    val pointDetail by viewModel.pointDetail.collectAsState()
    Scaffold(
        // Viewport reaches the screen bottom; the map extends beneath the dock.
        contentWindowInsets = WindowInsets.systemBars.only(
            WindowInsetsSides.Top + WindowInsetsSides.Horizontal,
        ),
        topBar = {
            TopAppBar(
                title = { Text("Map") },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
            )
        },
    ) { padding ->
        Box(
            modifier = Modifier.fillMaxSize().padding(padding),
            contentAlignment = Alignment.Center,
        ) {
            when (val s = state) {
                is FullMapUiState.Loading -> CircularProgressIndicator()
                is FullMapUiState.Ready -> Box(Modifier.fillMaxSize()) {
                    var tappedAsset by androidx.compose.runtime.remember {
                        androidx.compose.runtime.mutableStateOf<io.github.nimbleflux.wayli.models.ImmichAsset?>(null)
                    }
                    val mapPhotos = s.immichAssets.map {
                        MapPhoto(id = it.assetId, lat = it.latitude, lng = it.longitude)
                    }
                    WayliMap(
                        modifier = Modifier.fillMaxSize(),
                        // While the bounds RPC is unavailable, viewportPoints
                        // carries the global-sampling fallback (#336).
                        points = viewportPoints,
                        tracks = s.tracks,
                        photos = mapPhotos,
                        onPhotoTap = { tapped ->
                            tappedAsset = s.immichAssets.firstOrNull { it.assetId == tapped.id }
                        },
                        onViewportIdle = if (viewportAvailable) viewModel::onViewportIdle else null,
                        onPointTap = { point -> viewModel.onPointTap(point) },
                        cluster = true,
                        center = s.centerOn,
                        zoom = if (s.centerOn != null) 12.0 else 6.0,
                        controls = true,
                        // keep the zoom buttons above the floating dock
                        controlsBottomPadding = io.github.nimbleflux.wayli.designsystem.rememberDockClearance(),
                    )
                    // Tracker-point tap → full-row detail sheet (#338).
                    pointDetail?.let { detail ->
                        PointDetailSheet(
                            point = detail,
                            onDismiss = viewModel::dismissPointDetail,
                        )
                    }
                    // Immich photo tap → detail sheet with thumbnail + deep link.
                    tappedAsset?.let { asset ->
                        ImmichPhotoSheet(
                            asset = asset,
                            serverUrl = s.immichServerUrl,
                            thumbnailProvider = { assetId, size ->
                                viewModel.thumbnailBytes(assetId, size)
                            },
                            onDismiss = { tappedAsset = null },
                            modifier = Modifier.align(androidx.compose.ui.Alignment.BottomCenter),
                        )
                    }
                    // Compact legend — mode colors only appear when present.
                    val presentModes = s.tracks.map { it.color }.distinct()
                    if (s.tracks.size > 1 || presentModes != listOf("#3b82f6")) {
                        MapLegend(
                            colors = presentModes,
                            modifier = Modifier
                                .align(androidx.compose.ui.Alignment.TopStart)
                                .padding(12.dp),
                        )
                    }
                }
                is FullMapUiState.Error -> Text(s.message, color = androidx.compose.material3.MaterialTheme.colorScheme.error)
            }
        }
    }
}

sealed interface FullMapUiState {
    data object Loading : FullMapUiState
    data class Ready(
        val title: String,
        val tracks: List<MapTrack>,
        /** Geotagged Immich assets for the same window (#13); empty when disabled. */
        val immichAssets: List<io.github.nimbleflux.wayli.models.ImmichAsset> = emptyList(),
        /** Immich server URL for "open in Immich" deep links; null when unset. */
        val immichServerUrl: String? = null,
        /** Camera centre for place-chip entry; null frames the geometry. */
        val centerOn: org.maplibre.android.geometry.LatLng? = null,
    ) : FullMapUiState
    data class Error(val message: String) : FullMapUiState
}

@HiltViewModel
class FullMapViewModel @Inject constructor(
    savedStateHandle: SavedStateHandle,
    private val demoManager: DemoManager,
    private val fluxbaseClient: FluxbaseClient,
    private val tripRepo: TripRepository,
    private val statsRepo: StatsRepository,
    private val immichRepo: ImmichRepository,
    private val rangeStore: io.github.nimbleflux.wayli.feature.stats.StatsRangeStore,
) : ViewModel() {

    private val tripId: String? = savedStateHandle.get<String>("tripId")?.takeIf { it.isNotBlank() }

    /**
     * Optional map centre from an assistant place chip
     * (`full_map?lat=…&lng=…`): when present the camera opens here instead of
     * framing the loaded geometry.
     */
    private val centerOn: org.maplibre.android.geometry.LatLng? = run {
        val lat = savedStateHandle.get<String>("lat")?.toDoubleOrNull()
        val lng = savedStateHandle.get<String>("lng")?.toDoubleOrNull()
        if (lat != null && lng != null) {
            org.maplibre.android.geometry.LatLng(lat, lng)
        } else {
            null
        }
    }

    /**
     * Viewport points (#336): tracker points for the visible area, loaded
     * on camera idle. Empty while the RPC is unavailable — the tracks-only
     * render then stands, exactly as before.
     */
    private val _viewportPoints = MutableStateFlow<List<MapPoint>>(emptyList())
    val viewportPoints: StateFlow<List<MapPoint>> = _viewportPoints.asStateFlow()

    private val _viewportAvailable = MutableStateFlow(true)
    val viewportAvailable: StateFlow<Boolean> = _viewportAvailable.asStateFlow()

    /**
     * Global-sampling fallback (#336): the range's stride-capped points from
     * the coarse load, rendered as individual points when the bounds RPC is
     * unavailable on the instance. Recomputed on every [load].
     */
    private var fallbackPoints: List<MapPoint> = emptyList()

    /** The tapped tracker point's full row (#338); null when dismissed. */
    private val _pointDetail = MutableStateFlow<io.github.nimbleflux.wayli.models.TrackerPoint?>(null)
    val pointDetail: StateFlow<io.github.nimbleflux.wayli.models.TrackerPoint?> = _pointDetail.asStateFlow()

    /** Resolved date range bounding viewport queries; null outside live mode. */
    private var viewportRange: Pair<String, String>? = null

    private var viewportJob: Job? = null

    /** Bounded LRU of viewport results, keyed by quantised bbox + range. */
    private val viewportCache =
        object : LinkedHashMap<String, List<ViewportPoint>>(16, 0.75f, true) {
            override fun removeEldestEntry(
                eldest: MutableMap.MutableEntry<String, List<ViewportPoint>>?,
            ): Boolean = size > VIEWPORT_CACHE_MAX
        }

    private companion object {
        const val VIEWPORT_DEBOUNCE_MS = 400L
        const val VIEWPORT_CACHE_MAX = 8
    }

    private val _state = MutableStateFlow<FullMapUiState>(FullMapUiState.Loading)
    val state: StateFlow<FullMapUiState> = _state.asStateFlow()

    init {
        viewModelScope.launch(Dispatchers.IO) { load() }
    }

    private suspend fun load() {
        if (demoManager.isDemoMode) {
            _state.value = FullMapUiState.Ready(
                title = "Your journeys",
                tracks = listOf(
                    MapTrack(
                        points = io.github.nimbleflux.wayli.demo.DemoData.homeTrack.map { LatLng(it.first, it.second) },
                        color = "#3b82f6",
                        width = 4f,
                    ),
                ),
            )
            return
        }
        runCatching {
            val uid = fluxbaseClient.auth?.currentSession?.user?.id ?: return@runCatching
            val points: List<io.github.nimbleflux.wayli.models.TrackerPoint> = if (tripId != null) {
                val trip = tripRepo.getTrip(tripId).getOrNull()
                val start = io.github.nimbleflux.wayli.util.parseIsoDate(trip?.startDate)
                val end = io.github.nimbleflux.wayli.util.parseIsoDate(trip?.endDate)
                    ?: java.time.LocalDate.now()
                val effectiveStart = start ?: end.minusDays(30)
                viewportRange = effectiveStart.toString() to end.toString()
                statsRepo.fetchPoints(uid, effectiveStart.toString(), end.toString())
                    .getOrNull().orEmpty()
            } else {
                val (start, end) = rangeStore.range.value.toDates()
                viewportRange = start.toString() to end.toString()
                statsRepo.fetchPoints(uid, start.toString(), end.toString()).getOrNull().orEmpty()
            }
            // Colored by transport mode — richer detail than the mini map,
            // since the fullscreen view has room for it (plus the legend).
            val tracks = io.github.nimbleflux.wayli.repo.StatsAggregator
                .segmentsByMode(points)
                .map { seg ->
                    MapTrack(
                        points = seg.points.map { LatLng(it.first, it.second) },
                        color = io.github.nimbleflux.wayli.designsystem.TransportModeColors.hexFor(seg.mode),
                        width = 4f,
                    )
                }
                .ifEmpty {
                    io.github.nimbleflux.wayli.repo.StatsAggregator.track(points).takeIf { it.size >= 2 }?.let { coords ->
                        listOf(MapTrack(coords.map { LatLng(it.first, it.second) }, color = "#3b82f6", width = 4f))
                    }.orEmpty()
                }
            // Fallback density for instances without the bounds RPC (#336):
            // the globally sampled points this load already fetched (the
            // repository stride-caps them at MAP_MAX_POINTS), as map points.
            fallbackPoints = points.mapNotNull { p ->
                io.github.nimbleflux.wayli.repo.StatsAggregator.parseLocation(p.location)?.let { (lat, lng) ->
                    MapPoint(
                        lat = lat,
                        lng = lng,
                        title = p.recordedAt,
                        color = io.github.nimbleflux.wayli.designsystem.TransportModeColors.hexFor(p.transportMode),
                    )
                }
            }
            // If a 404 already landed before this load finished, swap in now.
            if (!_viewportAvailable.value) _viewportPoints.value = fallbackPoints
            // Geotagged Immich assets for the same window (#13); skipped
            // entirely when the user hasn't enabled the integration.
            val immichRepo = ImmichRepository(fluxbaseClient)
            val immichSettings = uid?.let { immichRepo.settings(uid) }
            val assets = if (immichSettings?.enabled == true) {
                val (start, end) = if (tripId != null) {
                    val trip = tripRepo.getTrip(tripId).getOrNull()
                    val start = io.github.nimbleflux.wayli.util.parseIsoDate(trip?.startDate)
                        ?: java.time.LocalDate.now().minusDays(30)
                    val end = io.github.nimbleflux.wayli.util.parseIsoDate(trip?.endDate)
                        ?: java.time.LocalDate.now()
                    Pair(start, end)
                } else {
                    rangeStore.range.value.toDates()
                }
                immichRepo.photosForRange(
                    start.atStartOfDay(java.time.ZoneOffset.UTC).toInstant().toString(),
                    end.plusDays(1).atStartOfDay(java.time.ZoneOffset.UTC).toInstant().toString(),
                ).getOrNull().orEmpty()
            } else {
                emptyList()
            }

            _state.value = FullMapUiState.Ready(
                title = if (tripId != null) "Trip map" else "Your journeys",
                tracks = tracks,
                immichAssets = assets,
                immichServerUrl = immichSettings?.serverUrl,
                centerOn = centerOn,
            )
        }.onFailure {
            _state.value = FullMapUiState.Error(it.message ?: "Failed to load the map")
        }
    }

    /**
     * Camera-idle entry point (#336): debounce, cancel any in-flight
     * viewport query, then serve from the bbox-cell cache or fetch. A 404
     * (RPC not deployed on this instance) disables viewport mode for the
     * session; transient failures keep it and retry on the next idle.
     */
    fun onViewportIdle(bounds: org.maplibre.android.geometry.LatLngBounds) {
        val range = viewportRange ?: return
        // The RPC normalises inverted boxes, so no validity guard is needed.
        val minLat = bounds.latitudeSouth
        val minLng = bounds.longitudeWest
        val maxLat = bounds.latitudeNorth
        val maxLng = bounds.longitudeEast
        viewportJob?.cancel()
        viewportJob = viewModelScope.launch(Dispatchers.IO) {
            delay(VIEWPORT_DEBOUNCE_MS)
            val key = viewportCacheKey(range.first, range.second, minLat, minLng, maxLat, maxLng)
            val cached = synchronized(viewportCache) { viewportCache[key] }
            if (cached != null) {
                _viewportPoints.value = cached.map { it.toMapPoint() }
                return@launch
            }
            statsRepo.fetchPointsInBounds(minLat, minLng, maxLat, maxLng, range.first, range.second)
                .onSuccess { points ->
                    synchronized(viewportCache) { viewportCache[key] = points }
                    _viewportPoints.value = points.map { it.toMapPoint() }
                }
                .onFailure { error ->
                    if ((error as? FluxbaseError)?.status == 404) {
                        _viewportAvailable.value = false
                        // Fallback (#336): render the global-sampled points
                        // instead of the viewport layer — the map never
                        // breaks on instances without the RPC.
                        _viewportPoints.value = fallbackPoints
                    }
                }
        }
    }

    private fun ViewportPoint.toMapPoint() = MapPoint(
        lat = lat,
        lng = lng,
        // The record time doubles as the feature's identity key (#338 taps).
        title = recordedAt,
        color = io.github.nimbleflux.wayli.designsystem.TransportModeColors.hexFor(transportMode),
    )

    /**
     * Point tap (#338): fetch the full row by primary key — including the
     * geocode jsonb the slim viewport projection drops — and show the detail
     * sheet. The MapPoint title carries the record time from the RPC.
     */
    fun onPointTap(point: MapPoint) {
        val recordedAt = point.title ?: return
        viewModelScope.launch(Dispatchers.IO) {
            val uid = fluxbaseClient.auth?.currentSession?.user?.id ?: return@launch
            _pointDetail.value = statsRepo.fetchPointDetail(uid, recordedAt)
        }
    }

    fun dismissPointDetail() {
        _pointDetail.value = null
    }

    /** Preview bytes through the authenticated immich-thumb proxy (#13). */
    suspend fun thumbnailBytes(assetId: String, size: String): ByteArray? =
        immichRepo.thumbnailBytes(assetId, size)
}

/**
 * Cache key for a viewport query (#336): the date range plus the bounds
 * quantised to ~100 m cells. Panning inside one cell reuses the cached
 * points; crossing a cell (or changing range) queries fresh.
 */
internal fun viewportCacheKey(
    startDate: String,
    endDate: String,
    minLat: Double,
    minLng: Double,
    maxLat: Double,
    maxLng: Double,
): String = buildString {
    append(startDate); append('|')
    append(endDate); append('|')
    append(floor(minLat * 100).toLong()); append('|')
    append(floor(minLng * 100).toLong()); append('|')
    append(floor(maxLat * 100).toLong()); append('|')
    append(floor(maxLng * 100).toLong())
}
