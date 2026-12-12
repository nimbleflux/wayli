# Wayli

Privacy-first location tracking and trip analysis. This glossary captures the domain language as it was sharpened during the Android assistant + map UX design sessions (2026-12).

## Language

### Assistant

**Wayli Assistant**:
The AI assistant offered to signed-in users, backed by the `wayli-assistant` chatbot on the Fluxbase platform. Offered only when AI enablement is on server-side.
_Avoid_: bot, copilot, agent (an "agent" is one specialist inside the supervisor pipeline, not the assistant)

**Page context**:
A label the client attaches to every assistant message (`default`, `trips`, `statistics`, `want-to-visit`, `journal`, `plan`) selecting which server-side prompt profile and tool set applies to that turn. Each app screen maps to at most one page context.
_Avoid_: mode (plan/statistics are page contexts, not UI modes)

**Typed link**:
A structured reference embedded in an assistant reply — `[trip:<id>|label]`, `[place:<lat>,<lng>|label]`, `[trip-plan:<id>|label]` — that the client renders as an action leading to the referenced in-app entity.
_Avoid_: markdown link (typed links resolve to app entities, not URLs)

### Map & data

**Tracker point**:
One recorded location sample: a timestamp plus coordinates and attributes (speed, altitude, mode, geocode). The thing users colloquially call a "data point" on the map.
_Avoid_: data point, sample, POI (a POI is a place of interest — a different concept)

**Viewport loading**:
Loading map data for the area currently visible on the map, rather than one global sample for the whole date range. Dense where the user looks, sparse where they don't.

**Travel section**:
A run of consecutive tracker points with no gap over five minutes: the stretch of a journey between two stops. It is the unit a user relabels with a transport mode. The web's location-data page derives it on the client and the Android fullscreen map asks the `travel-section` RPC, by the same rule, so both select the same points.
_Avoid_: segment (the code-level name), leg, stretch; trip (a trip is the journey as a whole)

**Trip plan**:
The ordered day-by-day itinerary of a trip, made of plan items. Exists on web only; the Android app has no trip-plan UI.
_Avoid_: itinerary, schedule