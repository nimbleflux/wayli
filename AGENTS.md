# Wayli

Privacy-first location tracking and trip analysis application. SvelteKit frontend with Fluxbase backend.

## Tech Stack

- **Web frontend**: SvelteKit 2.70, Svelte 5, TypeScript ~6 (strict), Tailwind CSS 4, Vite 8
- **Android app**: Kotlin, Jetpack Compose, Hilt, Gradle (modules: `app`, `data`, `core`, `gps-engine`, `sensors`)
- **Backend**: Fluxbase SDK, PostgreSQL with pgvector
- **Testing**: Vitest, Testing Library
- **Mapping**: Leaflet with MarkerCluster
- **Validation**: Zod

## Directory Structure

```
web/                      # Main SvelteKit application
├── src/
│   ├── lib/
│   │   ├── accessibility/ # Accessibility utilities
│   │   ├── architecture/  # Architecture documentation
│   │   ├── components/    # Reusable Svelte components
│   │   ├── core/          # Configuration docs (see core/config/README.md)
│   │   ├── i18n/          # Internationalization (en.json is the source; parity tests enforce the rest)
│   │   ├── schemas/       # Zod validation schemas
│   │   ├── services/transport-mode/  # Detector (mirror of the Deno job tree)
│   │   ├── services/      # Business logic (trips, profile, statistics, etc.)
│   │   ├── stores/        # Svelte reactive stores
│   │   ├── types/         # TypeScript type definitions
│   │   └── utils/         # Utility functions
│   ├── routes/
│   │   ├── (user)/        # Protected user routes (dashboard, map, etc.)
│   │   └── auth/          # Auth routes (signin, signup, 2FA)
│   └── shared/            # Shared config, environment, and types
├── tests/                 # Unit, integration, e2e tests
android/                   # Kotlin Android app (Compose); see android/README.md
fluxbase/                  # Fluxbase resource tree, synced via `bun run sync:all`
├── chatbots/              # Chatbot definitions (annotations + prompt template)
├── functions/             # Edge functions (Deno): discover-places, ingest points, immich, link-preview, …
├── jobs/                  # Background jobs (Deno): import, geocoding, transport-mode detection
├── rpc/                   # Remote procedure calls (SQL, annotated)
└── schema/                # Declarative DB schema (public.sql is the single source of truth)
deploy/                    # Docker Compose configs
charts/                    # Helm charts for Kubernetes
```

The Fluxbase **server** lives in its own repository (`nimbleflux/fluxbase`); this tree holds only the resources that get synced onto it.

## Commands (run from /web)

**Package manager: `bun`** — use `bun` (not npm/yarn) for all installs, scripts, and test runs.

```bash
bun run dev           # Start dev server
bun run build         # Production build
bun run test          # Run all tests
bun run test:coverage # Tests with coverage
bun run lint          # Check formatting/linting
bun run check         # TypeScript + Svelte checks
bun run sync:all      # Sync all resources (rpc, functions, jobs, chatbots, schema, kb)
bun add <package>     # Install a dependency
bun install           # Restore dependencies from bun.lock
```

## Coding Conventions

### TypeScript

- Strict mode enabled
- Use Zod schemas for runtime validation (in `lib/schemas/`)
- Types in `lib/types/` - prefer interfaces over type aliases

### Svelte Components

- Components in `lib/components/` - PascalCase filenames
- Use Svelte 5 runes (`$state`, `$derived`, `$effect`)
- Props via `$props()`, not `export let`

### Services

- Services in `lib/services/` - kebab-case filenames
- Export functions, not classes
- Use Fluxbase SDK for database queries (client-side with RLS)

### Styling

- Tailwind CSS utility classes
- Use `clsx()` or `tailwind-merge` for conditional classes
- Dark mode via Tailwind's `dark:` variant

### Testing

- Web test files: `*.test.ts` or `*.spec.ts`, run with `bun run test` (Vitest)
- Co-locate component tests in `tests/components/`
- Use Testing Library for component tests
- Goal: 85%+ coverage (advisory — CI runs coverage report-only)
- Deno jobs/functions tests run via `deno task test` under `fluxbase/` (CI uses `--no-check`)
- Android: `./gradlew testDebugUnitTest` from `android/` (kotlin.test; the transport fake is the seam, no MockK)

## Key Files

- `web/src/lib/fluxbase.ts` - Client-side Fluxbase database client
- `web/src/lib/config.ts` - Client-side runtime configuration
- `web/src/lib/environment.ts`, `web/src/shared/environment.ts`, `web/src/shared/config/environment.ts` - Environment configuration
- `web/src/routes/(user)/dashboard/` - Main user dashboard
- `web/src/lib/services/trips.service.ts` - Core trip service
- `web/src/lib/services/transport-mode/` - Detector mirror (the Deno job tree under `fluxbase/jobs/_shared/services/transport-mode/` is the source of truth; keep both in sync when changing detection)

## Architecture Notes

- **Service pattern**: Business logic in services, not components
- **RLS**: Row-level security handles authorization for data access; role assignment is server-side only — the `user_roles` INSERT clamp plus the `ensure_user_profile` / `request_user_profile` RPCs (fluxbase/schema/public.sql, fluxbase/rpc/ensure-user-profile.sql) bootstrap the first user as admin; clients cannot send `id` or `role`
- **Edge functions**: discover-places, wayli-points, owntracks-points, snap-track, trips-suggest-image, link-preview, immich-search/-test/-thumb, admin-users, delete-account — prefer client SDK with RLS where possible
- **Jobs**: Deno-based background jobs on the Fluxbase platform (geocoding, import, trip detection)
- **No MCP tools or boot-time KB exports**: `fluxbase/mcp-tools/` was migrated to RPCs + the discover-places function; `bun run sync:mcp` remains as an opt-in legacy script (points at the removed dir) and is NOT part of `sync:all`. Boot-time KB table exports were removed from startup (the `wayli-pois` KB itself is still ensured by `sync:kb`, and its documents are per-user via `metadata.user_id`).

## Schema Conventions

- **Declarative schema**: `fluxbase/schema/public.sql` is the single source of truth (no migration files). Edit it; `fluxbase schema sync` computes the diff. See `fluxbase/schema/README.md`.
- **Destructive changes** (DROP) are blocked by default at sync — review carefully.
- **`share_token` column**: removed; do not reference it.
- **RPCs** (`fluxbase/rpc/*.sql`) carry `@fluxbase:*` annotations (require-role, input, allowed-tables, readonly…) parsed by the Fluxbase server. SELECT-only procedures should declare `-- @fluxbase:readonly` so the assistant's confirm-actions gate skips them; writers must not.
- **Transport-mode detection** exists twice on purpose: `fluxbase/jobs/…` (server-side decode) and `web/src/lib/services/transport-mode/` (browser mirror). Change both together; `DETECTOR_VERSION` in `run-helpers.ts` gates full re-decodes.

## Agent skills

### Issue tracker

Issues and specs are GitHub issues on `nimbleflux/wayli` via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles, label strings equal to their names (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `GLOSSARY.md`, ADRs in `docs/adr/` when needed. See `docs/agents/domain.md`.
