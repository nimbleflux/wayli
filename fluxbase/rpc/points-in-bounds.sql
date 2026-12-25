-- @fluxbase:description Tracker points inside a bounding box, for viewport map loading on the Android fullscreen map. RLS-scoped to the caller's own rows; restricted to a recorded_at date range; when matches exceed the cap, stride-sampled (every k-th point plus the newest). Returns the slim map projection (lat/lng as floats) ordered by recorded_at. The Android client falls back to its own date-range sampling when this RPC is unavailable on the instance.
-- @fluxbase:require-role authenticated
-- @fluxbase:input { "min_lng": "numeric", "min_lat": "numeric", "max_lng": "numeric", "max_lat": "numeric", "start_date": "text", "end_date": "text", "max_points?": "integer" }
-- @fluxbase:allowed-tables tracker_data
-- @fluxbase:max-execution-time 15s
-- @fluxbase:readonly

-- Viewport query for the fullscreen map. The bbox predicate rides the GiST
-- index on tracker_data.location (idx_tracker_data_location). Coordinates are
-- normalised with LEAST/GREATEST so an inverted box cannot make
-- ST_MakeEnvelope throw. When the match count exceeds the cap, keep every
-- k-th point (k = ceil(n / cap)) plus the newest row — mirroring the
-- client-side stride sampling this RPC replaces, so map density behaves the
-- same at any zoom. All output columns are explicitly cast so the RPC result
-- serialises numbers/timestamps predictably (the visited-countries RPC does
-- the same).
WITH params AS (
    SELECT
        ST_MakeEnvelope(
            LEAST($min_lng::float8, $max_lng::float8),
            LEAST($min_lat::float8, $max_lat::float8),
            GREATEST($min_lng::float8, $max_lng::float8),
            GREATEST($min_lat::float8, $max_lat::float8),
            4326
        ) AS box,
        GREATEST(1, COALESCE(NULLIF($max_points::integer, 0), 5000)) AS cap
),
matched AS (
    SELECT
        t.recorded_at,
        t.location,
        t.speed,
        t.distance,
        t.time_spent,
        t.accuracy,
        t.country_code,
        t.activity_type,
        t.transport_mode
    FROM tracker_data t
    WHERE t.user_id = auth.uid()
      AND t.location IS NOT NULL
      AND ST_Intersects(t.location, (SELECT box FROM params))
      -- Date bounds are UTC-day inclusive, matching the client's existing
      -- "${startDate}T00:00:00Z" / "${endDate}T23:59:59Z" convention (a
      -- bare date cast to timestamptz would land on midnight and drop the
      -- range's last day). The ::timestamp + AT TIME ZONE 'UTC' hop keeps
      -- the comparison independent of the session timezone.
      AND t.recorded_at >= (($start_date)::date)::timestamp AT TIME ZONE 'UTC'
      AND t.recorded_at < (($end_date)::date + 1)::timestamp AT TIME ZONE 'UTC'
),
numbered AS (
    SELECT
        m.*,
        ROW_NUMBER() OVER (ORDER BY m.recorded_at) AS rn,
        COUNT(*) OVER () AS total
    FROM matched m
),
stride AS (
    SELECT GREATEST(1, CEIL(MAX(total)::numeric / (SELECT cap FROM params)))::integer AS k
    FROM numbered
)
-- The stride join sits inside a derived table on purpose. Fluxbase's RPC
-- validator walks a statement's top-level FROM as plain table references and
-- does not resolve CTE names there, so reading numbered/stride directly made
-- it reject this file ("Table not allowed: numbered … stride") and the
-- procedure was never registered. A derived table is opaque to that walk —
-- the same shape find-duplicate-victims.sql uses.
SELECT
    r.recorded_at,
    r.lat,
    r.lng,
    r.speed,
    r.distance,
    r.time_spent,
    r.accuracy,
    r.country_code,
    r.activity_type,
    r.transport_mode
FROM (
    SELECT
        n.recorded_at::text AS recorded_at,
        ST_Y(n.location)::float8 AS lat,
        ST_X(n.location)::float8 AS lng,
        n.speed::float8 AS speed,
        n.distance::float8 AS distance,
        n.time_spent::float8 AS time_spent,
        n.accuracy::float8 AS accuracy,
        n.country_code,
        n.activity_type,
        n.transport_mode,
        n.recorded_at AS recorded_at_ts,
        (n.rn - 1) % s.k = 0 OR n.rn = n.total AS keep
    FROM numbered n
    CROSS JOIN stride s
) r
WHERE r.keep
ORDER BY r.recorded_at_ts ASC;