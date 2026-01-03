# datasette-ts plan

This repo tracks a TypeScript-first reimplementation of Datasette with full
feature parity. The goal is to deliver a single codebase that runs on Bun, Node,
and Cloudflare-compatible runtimes while preserving the Datasette experience.

## Targets

- Runtimes: Bun, Node.js, Cloudflare Workers (and other Fetch/ServiceWorker-style runtimes where possible).
- Database: SQLite with Drizzle as the query/introspection layer.
- HTTP framework: Hono for cross-runtime routing and middleware.
- Plugins: TypeScript-only plugin API (no Python plugin compatibility).
- Features: all documented Datasette features and APIs.

## High-level plan

### 1) Feature parity map
- Read docs and source to build a checklist of routes, settings, JSON API shapes,
  metadata/config behaviors, facets, CSV export, and permission rules.
- Define the minimal "parity contract" with expected inputs/outputs for each
  endpoint and feature.

### 2) Project architecture
- Create a runtime-agnostic core (business logic) with thin adapters for Bun,
  Node, and Cloudflare.
- Choose a server abstraction that supports both Node HTTP and Fetch-style
  handlers.
- Define a template rendering layer and static asset pipeline that works across
  targets.

### 3) Data layer with Drizzle + SQLite
- Connection manager supporting immutable/read-only modes.
- Query execution with time limits, row limits, and pagination.
- Introspection for tables/columns/PK/FK/FTS and schema caching.
- Internal metadata store for permissions, canned queries, and system tables.

### 4) HTTP and API surface
- Implement index/database/table/row/query views with HTML + JSON.
- Match JSON API shapes, pagination, and special query parameters.
- Support filters, SQL editor, CSV export, and canned queries.
- Implement facets (including metadata-defined facets) and JSON facet output.

### 5) Auth + permissions
- Actor model, root token flow, allow/deny rules, per-db/table overrides.
- Permission debug endpoints and deterministic resolution order.

### 6) Plugin system (TS only)
- Hook registry mirroring Datasette behavior where possible.
- Plugin configuration, template vars injection, custom routes, and events.
- Typed extension points with stable interfaces.

### 7) UI/templates
- Port core templates and UI pages.
- Ensure metadata rendering, pagination UX, and table/row detail views.
- Provide static assets and client-side helpers.

### 8) Testing + compatibility
- Fixture-driven tests and golden JSON outputs.
- Cross-runtime CI checks (Bun/Node/Cloudflare).
- Performance smoke tests and query time-limit enforcement.

## Agent task checklists by milestone

Agents should claim items in these checklists, then mark them `[x]` when done.
If a task is fully completed and integrated, remove it from the list entirely
to keep the checklists focused.

### M1: Functional JSON API (early working system)
- [x] Build Drizzle-backed SQLite adapter (read-only, immutable, time limits).
- [x] Implement schema introspection (tables, columns, PK/FK, FTS detection).
- [x] Implement index + database JSON endpoints.
- [x] Implement table JSON endpoint with pagination and row view JSON.
- [x] Implement JSON API shapes and `_shape` handling.
- [x] Add minimal Bun/Node server entrypoint for JSON APIs.

### M2: Minimal HTML UI
- [x] Implement index + database HTML views.
- [x] Implement table view HTML and row view HTML.
- [x] Implement metadata rendering (titles, descriptions, source/license/about).
- [x] Implement templates + static assets and UI helpers.

### M3: Querying and exports
- [x] Implement filters + SQL editor + canned queries.
- [x] Match Datasette default table JSON shape (rows arrays + columns list).
- [x] Implement facets (querystring + metadata-defined, facet JSON output).
- [x] Implement CSV export pipeline.
- [x] Add _search with FTS detection + per-column search support.
- [x] Add _col / _nocol column selection for table endpoints.
- [x] Add _where (SQL fragment) support with permission gating.
- [x] Align filter UI with Datasette (multiple filters, remove buttons, preserve params).
- [x] Add sorting support (_sort, _sort_desc) + UI controls.
- [ ] Add pagination UI for _next, with querystring preservation.
- [ ] Add link column behavior (row link in first column).
- [ ] Add column actions menu (sort, facet, filter per column).
- [ ] Add full table metadata display (column descriptions, units).
- [ ] Add “view/edit SQL” link that reflects current filters + sort.

### M4: Auth + permissions
- [x] Implement auth/permissions (actor model, root token, allow/deny rules).
- [x] Implement permission debug endpoints.
- [x] Gate _where, execute-sql, and future write APIs behind permissions.

### M5: Plugin system
- [ ] Implement plugin system (TS-only hooks, config, routes, events).

### M6: Packaging + compatibility
- [ ] Port configuration loader (datasette.yaml/metadata.yaml + config dir mode).
- [ ] Implement settings registry and defaults (page size, time limits, facets, etc.).
- [ ] Add fixtures + golden tests for JSON endpoints.
- [ ] Add cross-runtime test harness (Bun/Node/Cloudflare).

## Milestones

- M1: Core read-only DB access + JSON API for tables/queries.
- M2: HTML pages + templates + metadata rendering.
- M3: Facets, canned queries, filters, CSV export.
- M4: Auth/permissions and root token flow.
- M5: Plugin API + custom routes.
- M6: Cross-runtime packaging and documentation.

## Local dev (early JSON API)

Use the included sample database at `data/fixtures.db`.

```bash
# Bun
bun run src/main.ts data/fixtures.db --port 8001

# Node (requires a TS runner like tsx)
tsx src/main.ts data/fixtures.db --port 8001
```

Optional metadata file:

```bash
bun run src/main.ts data/fixtures.db --metadata metadata.json
```

Root mode (prints a login URL that sets a root auth cookie):

```bash
bun run src/main.ts data/fixtures.db --root
```

Endpoints:

- `/.json`
- `/fixtures.json`
- `/fixtures/attractions.json`
