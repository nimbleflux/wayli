-- @fluxbase:description The travel section around one tracker point, for relabelling its transport mode from the Android fullscreen map. A travel section is the maximal run of the caller's consecutive points with no gap over five minutes — the rule the web's location-data page applies client-side (segmentByGaps) — so both platforms select the same rows. Returns the section's first and last record time, its point count and duration, the mode most of its points carry, and whether any of them was set manually. RLS-scoped to the caller's own rows.
-- @fluxbase:require-role authenticated
-- @fluxbase:input { "recorded_at": "text" }
-- @fluxbase:allowed-tables tracker_data
-- @fluxbase:max-execution-time 10s
-- @fluxbase:readonly

-- A travel section is found by walking, one point at a time, away from the
-- tapped point in both directions for as long as the next point is at most
-- five minutes away (a gap of exactly five minutes does not split). Each
-- step is one lookup on the (user_id, recorded_at) index, so the cost is
-- proportional to the section and nothing else is scanned. Walking from the
-- point, rather than segmenting a window, keeps this exact on a
-- stride-sampled map, where the client only holds every k-th point.
WITH RECURSIVE
-- The tapped point itself, or the point just before it when the tap was
-- resolved from a sampled viewport.
anchor(recorded_at, transport_mode, is_manual) AS (
    SELECT t.recorded_at, t.transport_mode, t.transport_mode_manual
    FROM tracker_data t
    WHERE t.user_id = auth.uid() AND t.recorded_at <= $recorded_at::timestamptz
    ORDER BY t.recorded_at DESC
    LIMIT 1
),
-- Each row carries the window its neighbour may lie in. The window's far
-- bound is a column of its own on purpose: as a column it stays an index
-- condition. Written as "recorded_at <= later.recorded_at + interval" the
-- planner demoted it to a filter, and the step that finds no neighbour
-- scanned the rest of the index to prove it (about a second on 350k rows).
later(recorded_at, until, transport_mode, is_manual, depth) AS (
    SELECT recorded_at, recorded_at + INTERVAL '5 minutes', transport_mode, is_manual, 0 FROM anchor
    UNION ALL
    SELECT next.recorded_at, next.recorded_at + INTERVAL '5 minutes', next.transport_mode, next.is_manual, later.depth + 1
    FROM later
    CROSS JOIN LATERAL (
        SELECT t.recorded_at, t.transport_mode, t.transport_mode_manual AS is_manual
        FROM tracker_data t
        WHERE t.user_id = auth.uid()
          AND t.recorded_at > later.recorded_at
          AND t.recorded_at <= later.until
        ORDER BY t.recorded_at
        LIMIT 1
    ) next
    -- The depth cap is a backstop against a section with no end in sight.
    WHERE later.recorded_at IS NOT NULL AND later.depth < 100000
),
earlier(recorded_at, since, transport_mode, is_manual, depth) AS (
    SELECT recorded_at, recorded_at - INTERVAL '5 minutes', transport_mode, is_manual, 0 FROM anchor
    UNION ALL
    SELECT next.recorded_at, next.recorded_at - INTERVAL '5 minutes', next.transport_mode, next.is_manual, earlier.depth + 1
    FROM earlier
    CROSS JOIN LATERAL (
        SELECT t.recorded_at, t.transport_mode, t.transport_mode_manual AS is_manual
        FROM tracker_data t
        WHERE t.user_id = auth.uid()
          AND t.recorded_at < earlier.recorded_at
          AND t.recorded_at >= earlier.since
        ORDER BY t.recorded_at DESC
        LIMIT 1
    ) next
    WHERE earlier.recorded_at IS NOT NULL AND earlier.depth < 100000
),
-- Both walks include the anchor; earlier contributes its other rows only.
walk(recorded_at, transport_mode, is_manual) AS (
    SELECT recorded_at, transport_mode, is_manual FROM later WHERE recorded_at IS NOT NULL
    UNION ALL
    SELECT recorded_at, transport_mode, is_manual FROM earlier WHERE recorded_at IS NOT NULL AND depth > 0
)
-- The aggregate sits inside a derived table because Fluxbase's RPC validator
-- reads a CTE named in the top-level FROM as a table and rejects the
-- procedure for it ("Table not allowed") — the same shape points-in-bounds
-- uses. Record times are cast to text like every other point RPC, so the
-- client can hand them straight back as the bounds of an update.
SELECT
    q.start_recorded_at,
    q.end_recorded_at,
    q.point_count,
    q.duration_seconds,
    q.dominant_mode,
    q.has_manual_mode
FROM (
    SELECT
        MIN(w.recorded_at)::text AS start_recorded_at,
        MAX(w.recorded_at)::text AS end_recorded_at,
        COUNT(*)::bigint AS point_count,
        EXTRACT(EPOCH FROM (MAX(w.recorded_at) - MIN(w.recorded_at)))::bigint AS duration_seconds,
        MODE() WITHIN GROUP (ORDER BY w.transport_mode) AS dominant_mode,
        BOOL_OR(w.is_manual) AS has_manual_mode
    FROM walk w
) q;
