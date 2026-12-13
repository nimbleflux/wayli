# Wayli Android — AI Assistant MVP + Map UX Overhaul

> **Status**: PLANNED (2026-12-11). Refined through a grilling session; shared
> understanding confirmed. Next step: `/to-spec` → `/to-tickets`.
> Vocabulary lives in [`GLOSSARY.md`](../../GLOSSARY.md).

Two efforts in one Android release:

- **A. Assistant MVP** — bring the web AI assistant (`wayli-assistant` chatbot) to
  the Android app, gated on server-side enablement.
- **B. Map UX** — fix the "highly sampled, no detail" fullscreen map: viewport
  loading + clustering + tap-to-detail.

---

## Confirmed decisions

| # | Decision | Choice |
|---|---|---|
| 1 | Assistant scope | Phase 1 = chat MVP; chips/accept-handlers + history UI deferred (phase 2) |
| 2 | Entry point | A regular dock tab ("Ask", sparkle icon) slotted in before Settings, on all signed-in screens → the assistant page. It stays put and highlights while the assistant is open. Earlier: a label-less sparkle at the dock's end after a divider (looked tacked on and vanished on the assistant screen); before that a bottom-end FAB, which covered content and, on the fullscreen map, the zoom controls |
| 3 | Enablement gate | Read `app.ai.enabled` via `GET /api/v1/settings/user/system/app.ai.enabled` (auth-required; non-secret system settings are readable by any signed-in user, RLS-enforced); hidden while the answer is unknown, re-read on sign-in and token refresh; provider check NOT mirrored (admin-only endpoint). The batch route was the first choice and is wrong for this: it accepts anonymous callers, so an expired access token was answered `200 []` and read as "disabled" |
| 4 | Transport | Raw `/ai/ws` WebSocket client — fluxbase-kotlin 2026.12.1 has AI REST (`FluxbaseAI`) but explicitly no streaming; build on the SDK's Ktor `WebSocketTransport` |
| 5 | Continuity | Resume most recent conversation on open + new-conversation button in header |
| 6 | Page contexts | Home/map/settings → `default`; Stats → `statistics`; Travel/trip detail → `trips`; Wishlist → `want-to-visit`; journal → `journal`; no `plan` (Android has no plan UI) |
| 7 | Typed links | Port the `[trip:]`/`[place:]`/`[trip-plan:]` parser to MVP; render as tappable chips (trip-plan → trip detail) |
| 8 | Map density | Viewport-driven loading (new `points-in-bounds` RPC) **and** MapLibre native clustering, fullscreen map first |
| 9 | Point tap | Cluster tap → zoom into expanded bounds; tracker-point tap → `ModalBottomSheet` with the full row's facts, plus the point's travel section (ringed on the map) and a picker that relabels it |
| 10 | Sheet scope | Facts (incl. `geocode` address) and the travel-section relabel; related-content and ask-assistant extensions are phase 2 |
| 11 | Map params | 5,000-point cap per viewport (stride-sampled within bbox), ~400 ms camera-idle debounce, cancelled in-flight, bbox-cell cache; tracks and photos layers unchanged |
| J1 | Reasoning display | OUT of MVP: `agent_thought`/`agent_transition` events arrive but only a progress indicator is shown; collapsed reasoning + "N rows found" chips are phase 2 |
| J2 | Demo mode | Ask tab hidden (no real server) |
| J3 | Map opening | Coarse global sample fits the camera (existing pipeline), first camera-idle hands the points layer to viewport loading; single layer update, no flash |
| J4 | Token expiry mid-session | Rides the existing `SessionExpiryBus` → sign-in flow |
| J5 | Phase 2 order | ① map sheet extensions ② history UI ③ suggestion chips + accept handlers (wishlist/trips) ④ reasoning display |

---

## A. Assistant MVP

### A1. Enablement & entry point
- `:data` — `AssistantEnablementRepository`: `client.http.get("/api/v1/settings/user/system/app.ai.enabled")` — an auth-required route, so an expired token gets a 401 (the SDK's refresh-retry) instead of an anonymous `200 []`; in-memory cache per user of settled answers only; `null` (keep the current state) on any other error. Fallback signal: every AI route returns HTTP 503 `FEATURE_DISABLED` when the flag is off, so chat attempts degrade cleanly even if the read fails.
- `:app` — an `Ask` tab in `WayliBottomBar`: a regular tab (icon, label, highlight), slotted in before Settings, rendered only when: signed in, enablement true, not demo mode (J2). One-time "new" hint badge optional — skip.
- Route: `Routes.ASSISTANT` in `WayliNavHost`, treated as a tab root (listed in `tabRoutes`): it highlights on its own route, is reached through the shared `switchTab`, and a sign-out while it is open re-routes to sign-in. No back arrow — left via another tab or the system back gesture (→ Home).

### A2. WebSocket chat client (`:data`)
Protocol facts verified against the Fluxbase server source (`internal/ai/chat_handler*.go`):
- **Connect**: `GET {instanceUrl}/ai/ws?token=<jwt>` — fresh token via the existing session machinery (`autoRefresh=false`, `SessionRefresher`). A signature-valid but expired token degrades to *anonymous* server-side, so connecting with a stale token yields `AUTH_REQUIRED`, not a clean 401 — refresh before connecting; on `AUTH_REQUIRED` do one refresh+retry.
- **Client → server**: `start_chat {chatbot:"wayli-assistant", namespace:"wayli", conversation_id?}`, `message {conversation_id, content, page_context}`, `cancel {…}`.
- **Server → client**: `chat_started`, `progress {step, message}`, `content {delta}`, `query_result`, `tool_result`, `agent_transition`, `agent_thought`, `done {usage, daily_quota?, cached?}`, `error {code, error}`, `cancelled`. Error codes to classify: `RATE_LIMITED`, `DAILY_LIMIT`, `TOKEN_BUDGET`, `PROVIDER_ERROR`, `CHATBOT_NOT_FOUND`, `AUTH_REQUIRED`, plus network.
- **Reconnect**: no server replay — re-send `start_chat` with the same `conversation_id`. Mirror web: 3 attempts, 1 s delay.
- Use kotlinx-serialization with `@SerialName` snake_case mapping; model the event union as sealed classes.

### A3. Conversation continuity
- SDK `FluxbaseAI.listConversations` → most recent conversation → `getConversation` → map persisted messages (`AIConversationMessage`, incl. `query_results` and `metadata.agent_outputs`) to UI messages; resume via `start_chat(conversation_id=…)`.
- New-conversation button (header icon): drops the id, next `start_chat` creates fresh. Old conversations persist server-side (30-day TTL).

### A4. Chat UI (`:app feature/assistant/`)
- `AssistantScreen` (dock tab): header (title, connection status, new-conversation), quota strip (requests used/limit, tokens used/limit, reset time — from `done` payloads and `ai.getUsage` seed), `LazyColumn` message list, input row.
- Bubbles: user right, assistant left rendered with the existing `MarkdownText` (commonmark GFM). Assistant streaming: placeholder → spinner + friendly progress step (`progress` events), then incremental markdown.
- Empty state: greeting + a few static prompt chips that simply send their text (no accept-handler machinery). Rendered **instead of** the message list: a full-size `LazyColumn` drawn over them is still a hit sibling, and it took every tap.
- Stop button → `cancel`; input disabled while sending or on quota-classified errors.
- Error banner: classified (rate-limited / quota / config / network) with Retry.
- Page context: a small `AssistantContext` value passed per destination (or a store set by each screen), mapping per decision table #6.

### A5. Typed links
- Port `extractNavLinks` from `web/src/lib/utils/ai-suggestions.ts` to Kotlin (`:app` or `:core`): parse `[trip:<id>|label]`, `[place:<lat>,<lng>|label]`, `[trip-plan:<id>|label]` out of assistant markdown; render inline as tappable chips.
- Tap targets: trip → trip detail; place → fullscreen map centered on the coordinate (new `FullMapScreen` arg: lat/lng); trip-plan → trip detail (no Android plan screen).

### A6. Out of MVP (explicit)
Conversation history list UI, suggestion chips with accept handlers, reasoning/tool-call display, query-result chips, share transcript, admin AI settings UI.

---

## B. Map UX

### B1. Backend — `points-in-bounds` RPC
- New `fluxbase/rpc/points-in-bounds.sql` following existing RPC conventions: params = bbox (min/max lat/lng) + date range + cap; `ST_MakeEnvelope` against `tracker_data.location` (GiST index `idx_tracker_data_location` exists, `fluxbase/schema/public.sql:595`); RLS through the caller's context; server-side stride sampling when the match count exceeds the cap (window function, keep-last semantics like the Android client today).
- Return the slim projection (same 10 columns as `pointsSelect`), ordered by `recorded_at`.
- Sync with `bun run sync:all`; deploy before/with the app release. **App-side fallback**: if the RPC 404s (old server), fall back to the existing global sampling path so the map never breaks.

### B2. Android data layer (`:data`, `:app`)
- `StatsRepository.fetchPointsInBounds(bounds, dateRange)` with bbox-cell caching.
- `FullMapViewModel`: MapLibre camera-idle listener → ~400 ms debounce → cancel in-flight → query → update points source. Respect trip context: opened with `tripId`, the date range is the trip's dates.
- Opening sequence per J3: existing coarse load fits the camera; first camera-idle switches to viewport mode.

### B3. `WayliMap` changes (`:core designsystem/map/`)
- Points become a clustered GeoJSON source (`cluster: true`, `clusterRadius ≈ 50`, `maxZoom ≈ 14`): cluster count bubbles + point circles as now.
- Tap resolution via `queryRenderedFeatures`: cluster feature (`point_count > 1`) → zoom to its expanded bounds; single point → invoke the existing tap callback with the point id (same pattern as the photo layer today).
- Track and photo layers untouched.

### B4. `PointDetailSheet` (`:app feature/map/`)
- Tap on a point → fetch the full row by PK (`user_id`, `recorded_at`; PostgREST, includes the `geocode` jsonb dropped by the slim projection) → `ModalBottomSheet` (existing pattern: `DayDetailSheet` et al.).
- Fields: timestamp, speed, altitude, heading, transport mode (+ confidence), accuracy, country, geocoded address/place — formatted with the app's existing unit helpers.
- MVP has no related-content or assistant affordances (decision #10).

---

## Testing

Per the no-local-test-runs rule: write tests, push, read CI.

- **JVM unit tests** (pure, no Robolectric): WS message codec round-trips against fixture JSON from the verified protocol; typed-link parser (port the 45 web parser cases' spirit); error-code classification; bbox cache keys; stride-sampling geometry (extend `StatsRepositoryWindowTest`).
- **RPC**: covered by the existing Fluxbase sync/CI validation; add a fresh-boot check that the RPC exists post-sync if the workflow allows.
- **Web side**: none expected (no web changes). If any file is touched, prettier it.
- Manual QA on an emulator before release: assistant flows against a configured instance (including disabled-flag and no-provider paths), map density at city zoom, cluster zoom, sheet contents, tripId entry.

## Release path

- One Android release carries both efforts; follow `android/RELEASING.md` / fastlane.
- **Ordering**: deploy the `points-in-bounds` RPC to the target instance(s) before or simultaneously with the app update; the app-side fallback (B1) covers the gap.
- Assistant visibility requires `app.ai.enabled = true` **and** at least one provider configured on the instance — an instance-operator step, not code.
- Update `android/docs/FEATURE_MATRIX.md`.

## Risks / open items

- Ktor WS on Android: reuse the SDK's `KtorWebSocketTransport` if its lifecycle fits; otherwise a thin Ktor client in `:data` (`:data` already carries Ktor 3.0.3).
- 5,000 clustered circles on low-end devices: cluster params are tunable without code changes beyond constants.
- `geocode` payload size: only ever fetched on tap, never in viewport queries.
- `journal` page context has no server profile today (same as web) — harmless fallback to chatbot-wide settings.

## Phase 2 backlog (J5 order)

1. Point-sheet extensions: related trip/visit/journal, "Ask the assistant about this place".
2. Assistant conversation history UI.
3. Suggestion chips + accept handlers (wishlist first, then trips).
4. Reasoning/tool-call display (collapsed "Reasoning · N steps") + query-result chips.

## Out of scope

iOS; web changes; Android trip-plan UI; clustering of photos/tracks; localization (app is English-only); assistant on embedded mini-maps.