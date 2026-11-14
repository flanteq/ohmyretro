# OhMyRetro

Collaborative retrospectives with Vue 3, NestJS, Socket.IO and PostgreSQL.
The client uses Vite, custom CSS and Lucide SVG icons. No Bootstrap, Font Awesome or Handlebars is used.

## Requirements

- Node.js **26.13.0 LTS** (`.nvmrc` and `package.json`)
- pnpm **10.28.2** (`npm install --global pnpm@10.28.2`)
- PostgreSQL 16; migrations use the existing Node.js `pg` dependency

Copy `.env.example` to `.env` and configure `DATABASE_URL`, `JWT_SECRET` and any login providers.
Migration CLI commands read `DATABASE_URL` from the process environment. Supply it
in the shell before invoking them; Docker Compose supplies the service `env_file`.

## Development

```sh
pnpm install --frozen-lockfile
pnpm run migrate
pnpm run start:dev
```

In another terminal:

```sh
pnpm run dev:client
```

Open `http://localhost:5173`. Vite proxies `/api`, `/socket.io` and `/avatars` to NestJS on port 3000.
`APP_PORT` changes the NestJS port; update the Vite proxy targets if using a different port.

## Build and run

```sh
pnpm run build
pnpm run start:prod
```

`build:server` compiles NestJS to `dist/`; `build:client` writes the SPA to `client-dist/`.
NestJS serves the SPA at `/`, `/myboards`, `/board/:id` and `/profile` and serves hashed client assets at `/assets`.
The same process handles REST, OAuth callbacks, avatars and Socket.IO. A separate frontend container is not required.

## Production HTTPS and reverse proxy

Production requires a reverse proxy that terminates TLS. Direct public HTTP access
to NestJS is unsupported; bind the application port to loopback or an isolated
network accessible only to the proxy. The Compose example binds to loopback.

Set `NODE_ENV=production`, `APP_PUBLIC_ORIGINS=https://retro.example.com` and
`APP_TRUSTED_PROXY_CIDRS` to the actual immediate proxy IP/CIDR seen by NestJS.
Multiple public origins are comma-separated, exact origins without paths or
wildcards. An empty proxy list grants no trust. Do not trust every proxy or an
entire shared Docker subnet merely because one proxy uses it. These settings
remain in `.env` until the separate file-configuration roadmap stage.

The trusted proxy must overwrite `Host`, `X-Forwarded-For` and
`X-Forwarded-Proto` from its verified connection information. At the public edge,
discard client-supplied forwarding headers; for chained proxies, trust only the
configured prior hop. Forward WebSocket upgrades and polling requests to the same
process. With an L4 PROXY-protocol hop, accept that protocol only from the known
edge and derive the forwarded client address from the verified PROXY address.
Use a proxy request-body limit of at least `2m` for the avatar endpoint; the
application enforces a 1 MiB PNG upload limit plus bounded multipart parsing.

Auth cookies are host-only, HttpOnly, SameSite=Lax and Secure for HTTPS.
HTTP localhost is supported only in explicit development/test mode. The public
Origin allowlist is enforced independently of CORS, including WebSocket admission.
Ordinary same-origin polling GET is supported using browser fetch metadata (or
strict same-origin Referer when metadata is absent); native clients must supply
an allowed Origin for API mutations and WebSocket connections.

## Sessions and upgrades

Login credentials remain in the HttpOnly cookie; login JSON contains public
`user` and `sessionId`, not a JWT. The SPA sends `X-Session-Id` on protected HTTP
requests and the expected session ID in Socket.IO authentication. This ID is a
correlation value, not an authentication credential. A stale tab must refresh its
session instead of sending actions under a replacement account's cookie.

Logout durably revokes only the selected session and closes its sockets. Other
devices remain signed in. Logout deliberately does not delete the cookie:
a delayed deletion could erase a newer login in another tab. The retained cookie
is invalid on the server and is replaced by the next successful login.

During the R4 migration, valid pre-cutover sessions can be registered once with
their original identity and expiry, including old tokens without `jti`. The
adoption deadline is fixed in the database and does not move on restart. Keep
the existing `JWT_SECRET` during this transition to preserve those identities.
New logins use registered server sessions. A revoked token cannot be registered
again, and no session lifetime is extended by the upgrade.

External provider identities are unique by provider and provider ID. The migration
refuses duplicate/invalid existing identities; it does not silently merge board
ownership, roles, authorship, votes or avatars. Resolve any reported collisions
with an explicit data plan before rerunning the normal migration command.

OAuth login attempts use separate short-lived one-time browser proofs; callbacks
are checked before code exchange. Return paths are restricted to My Boards,
Profile and a board UUID. Request limits protect login, board passwords and normal
HTTP/WS work, with separate budgets for edit heartbeats and state recovery. HTTP
429 and `RATE_LIMITED` include a retry delay; clients must not retry in a loop.

The Dockerfile builds both parts with Node.js 26.13.0. Its default `runtime` target starts the existing migration entrypoint.
Startup applies only pending SQL files in `migrations/`, in order, under one
session advisory lock. `public.schema_migrations` records each file's SHA-256
and version in the same transaction as its SQL. Repeated startup skips applied
files; missing or changed applied files stop the run before new SQL is executed.

For the existing installation through `004`, perform the explicit one-time
transition during a controlled deployment, after checking the current schema:

```sh
pnpm run migrate:preflight
pnpm run migrate:baseline
pnpm run migrate
```

Preflight is read-only. Baseline validates the pinned `001–004` files, the known
PostgreSQL 16 schema and data invariants, then records those four versions without
replaying historical SQL. It does not repair a partial or unknown schema. An
untracked nonempty database fails with `BASELINE_REQUIRED` during normal startup.
After a successful baseline, subsequent startup uses the normal migration command.

Add new numbered files; keep applied SQL immutable. Migration files must not
control transactions or session settings with top-level BEGIN/COMMIT/ROLLBACK,
SET/RESET/DISCARD and related commands. Nontransactional DDL is unsupported.
If a COMMIT response is lost, the CLI reports an unknown outcome and does not
blindly retry: inspect the ledger or rerun the normal migration command to resolve
the recorded state. Do not delete history or manually replay an applied file.

Uploaded avatars are stored in `/app/static/avatars`. The Compose example uses a
bind mount from `/data/DATA_DOCKER/ohmyretro/avatars` on the host to that container
directory, keeping mutable user data outside the repository. Uploads survive image
rebuilds and container recreation. Create the host directory before the first start
and make it writable by the container user; adjust the absolute host path for your
installation. Back up this directory along with the database. Runtime uploads must
remain outside Git and the Docker build context.

When relocating an existing upload directory, stop the old application, copy the
latest contents and verify every file hash before switching the bind source and
recreating the container. A preliminary copy while the app is running is not the
final snapshot: uploads or deletions may still occur. Preserve the old source
until the new mount and served avatar contents have been verified.

With valid application configuration, `/api/health/live` returns HTTP 200
`{"status":"ok"}` without querying PostgreSQL. `/api/health/ready` performs a
bounded database probe and returns 200 `{"status":"ready"}` or 503
`{"status":"not_ready"}`, without connection details. The owned pool handles
idle errors, bounded checkout/SQL/network waits and graceful shutdown. A database
outage can recover in the same running process; the normal entrypoint still
requires migrations to succeed before it starts NestJS.
Database shutdown uses one seven-second drain budget; finishing HTTP connections
can take additional time. The production Compose service grants 20 seconds before
forced termination, covering the observed HTTP keepalive completion as well.

## Tests

Backend review and prioritized follow-up work: [backend backlog](docs/backend-backlog.md).

```sh
pnpm test --runInBand
pnpm run test:client
```

Browser tests use Chromium and a dedicated database. The isolated Docker workflow
creates its own network and temporary PostgreSQL, without using `.env` or the
production database. Migration checks use a separate guarded test database and
cover fresh installation, explicit adoption of the current `001–004` schema,
repeat/concurrent runs, rollback and rejection of partial or incompatible schemas:

```sh
docker compose -p ohmyretro-check -f docker-compose.test.yml up --build --abort-on-container-exit --exit-code-from tests
docker compose -p ohmyretro-check -f docker-compose.test.yml down
```

Browser screenshots and failure traces are written to `test-results/`.
To run browser tests outside Docker, install the Playwright browser, set `DATABASE_URL` to a disposable test database, and set a test `JWT_SECRET`:

```sh
pnpm exec playwright install chromium
pnpm run test:browser
```

The browser runner runs migrations and starts its own NestJS process. OAuth and LDAP require real identity providers and are not exercised by the isolated guest-login tests.

The server PostgreSQL suites are opt-in and use separate guarded database URLs;
default skipped cases are not database-test evidence. R2 commands, isolation and
executed results are recorded in [R2 acceptance](docs/r2-acceptance.md). The local
test Compose/Playwright/migration helper files remain ignored by Git under the
project's existing policy; a clean checkout needs those helpers provisioned.

## Client layout

- `frontend/src/pages`: login, board list, board, profile and not-found screens.
- `frontend/src/components`: reusable UI, board creation, avatars and cards.
- `frontend/src/lib/useBoard.js`: Socket.IO lifecycle and command acknowledgements.
- `frontend/src/lib/board-state.js`: event-to-state updates, independent of the DOM.
- `frontend/src/lib/policy.js`: client permission checks; server authorization remains authoritative.
- `frontend/src/lib/i18n.js`: Russian and English translations, reusing server language packs.
- `src/frontend/frontend.controller.ts`: SPA shell, public UI configuration and authenticated board metadata.

Card and comment drafts are saved per user in localStorage and cleared only after a successful server acknowledgement. Reconnecting clients rejoin the board and replace local board data with a fresh snapshot. Card movement and grouping work through drag-and-drop and accessible select menus.

On an open board, the warm-up questions stay above the columns. The participants panel can be collapsed; eligible facilitators assign roles by clicking a participant row. Columns keep their headings and composers visible while their card lists scroll independently.

Columns and both sidebars share a 15px corner radius. Stacks expand and collapse over 280ms, smoothly moving the cards below; the system's reduced-motion preference disables these transitions.

The card menu offers editing during brainstorming and discussion. Participants can edit their own cards; owners and moderators can edit any card. Save (or Ctrl/Cmd+Enter) commits the text; Cancel or Escape discards the draft. Other participants see the editor's name. An edited card and its stack cannot be moved, grouped or deleted until editing ends.

Editing leases belong to a single socket/tab. Disconnect, logout, navigation, phase changes and changes to the editor's role release them. The editor sends a heartbeat every 10 seconds; a lease expires after 35 seconds without renewal. Drafts remain in the browser's memory, so abandoning an editor cannot overwrite the saved text. Leases and mutation queues live in the application process; multiple application replicas would require a shared lock coordinator.

Running timers automatically advance the board through brainstorm → voting → discussion → closed. A single server task checks persisted deadlines every second, including boards with no connected clients and deadlines missed during a server restart. The phase change and timer reset commit together; the duration is preserved and the next timer stays stopped until explicitly started. Stopping or restarting a timer cancels its previous deadline. Concurrent checks cannot advance the same timer twice, and stale manual phase commands cannot undo an automatic transition.

Drag previews distinguish a column move (dashed column outline) from grouping (solid card outline). Collapsed groups display stacked layers. New boards offer seven color presets; presets are saved in `board_columns.style`, and legacy Bootstrap style values are still recognized without a schema migration.

The gap between two displayed cards belongs to the upper card for grouping; trailing empty space, column headings and composers are move targets. Drag hints overlay the board without changing card positions. Column backgrounds retain their preset accent tint while dragging.

Language selection uses a dropdown with outside-click dismissal and keyboard navigation. The board only shows connection status when it needs to connect or recover from a server disconnect.

When a column is the drag target, its cards dim and a centered, pointer-transparent hint appears. Moving over a card immediately restores the cards and previews grouping, even underneath that hint.

The browser runner defaults to Chromium. Set `PLAYWRIGHT_BROWSER=firefox` to use an installed Playwright Firefox, and optionally `PLAYWRIGHT_BASE_URL` to test an already running isolated test server. Participant rendering is checked during card creation, comment submission and movement, including the absence of transient disabled/opacity changes.
