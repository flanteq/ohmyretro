# OhMyRetro

Collaborative retrospectives with Vue 3, NestJS, Socket.IO and PostgreSQL.
The client uses Vite, custom CSS and Lucide SVG icons. No Bootstrap, Font Awesome or Handlebars is used.

## Requirements

- Node.js **26.13.0 LTS** (`.nvmrc` and `package.json`)
- pnpm **10.28.2** (`npm install --global pnpm@10.28.2`)
- PostgreSQL 16 and the `psql` client for migrations

Copy `.env.example` to `.env` and configure `DATABASE_URL`, `JWT_SECRET` and any login providers.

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
The same process handles REST, OAuth callbacks, avatars and Socket.IO. No extra web server or frontend container is required.

The Dockerfile builds both parts with Node.js 26.13.0. Its default `runtime` target starts the existing migration entrypoint.
Startup applies every SQL file in `migrations/`, in order, stopping on the first SQL error. Migration `002_board_phase.sql` upgrades existing boards that predate retrospective phases; re-running it preserves existing phases and cards.

Uploaded avatars are stored in `/app/static/avatars`; mount that directory for persistence across container recreation.

## Tests

Backend review and prioritized follow-up work: [backend backlog](docs/backend-backlog.md).

```sh
pnpm test --runInBand
pnpm run test:client
```

Browser tests use Chromium and a dedicated database. The isolated Docker workflow creates its own network and a temporary PostgreSQL instance, without using `.env` or the production database. It also verifies fresh installation and migration from a legacy schema without `boards.phase`:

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
