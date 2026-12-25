-- @fluxbase:description Distinct user_ids with tracker points recorded since $since, for the scheduled transport-mode decode. The scheduled job used to page the whole tracker_data table deduping in JS — with hundreds of thousands of rows that read dominated the hourly run. This walks the (user_id, recorded_at) index for the window only, so an hourly pass with few new points costs almost nothing. Service-only: the caller is the scheduled job.
-- @fluxbase:require-role service_role
-- @fluxbase:input { "since": "text" }
-- @fluxbase:allowed-tables tracker_data
-- @fluxbase:max-execution-time 60s

SELECT DISTINCT user_id
FROM public.tracker_data
WHERE recorded_at >= $since::timestamptz
    AND location IS NOT NULL
ORDER BY user_id;
