-- @fluxbase:description Apply a batch of trip-plan changes for one caller-owned trip in ONE call, so the assistant's one confirmation covers a whole proposed plan. $changes is a JSON array text of operations: {"op":"add","title":"Colosseum","day_number":2,"lat":41.89,"lng":12.49,"description"?:"...","type"?:"activity|transport|hotel","sort_order"?:int,"start_time"?:"10:00","end_time"?:"12:00","address"?:"...","cost_estimate"?:number,"currency"?:"EUR","booking_url"?:"..."} | {"op":"update","item_id":"uuid","title"?:...any add field} | {"op":"delete","item_id":"uuid"}. All-or-nothing: any invalid change aborts the whole batch (the model is told what was wrong). The trip must belong to the caller.
-- @fluxbase:require-role authenticated
-- @fluxbase:input { "trip_id": "uuid", "changes": "text" }
-- @fluxbase:allowed-tables trips, trip_plan_items
-- @fluxbase:max-execution-time 15s

-- The plpgsql function does the per-op validation and dispatch; the wrapper
-- only casts. $changes arrives as JSON-array text (LLMs emit JSON strings
-- more reliably than typed arrays) and is cast once here.
SELECT * FROM apply_trip_plan_changes($trip_id::uuid, $changes::jsonb);
