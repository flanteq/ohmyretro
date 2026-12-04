# Development and testing

[Русский](development_RU.md) | **English**

The product overview and other guides are in the [project README](../README.md).
Production installation, HTTPS, updates and data management are covered in the
[operations guide](deployment_EN.md).

## Environment

- Node.js **26.13.0**; the version is pinned in `.nvmrc` and `package.json`.
- pnpm **10.28.2**: `npm install --global pnpm@10.28.2`.
- PostgreSQL **16** and a dedicated development database.

Create a separate directory containing `config.yml` based on
[example.config.yml](../example.config.yml), with an empty `certs/` beside it.
Configure a temporary database and a separate secret. For local HTTP, enable
`app.allowInsecureLocalhost` and add the origins `http://localhost:3000`,
`http://127.0.0.1:3000`, `http://localhost:5173`, `http://127.0.0.1:5173`.
See the [schema and loading rules](configuration_EN.md). Do not use the production database.

## Running locally

```sh
pnpm install --frozen-lockfile
pnpm run migrate --config /absolute/path/to/config.yml
pnpm run start:dev --config /absolute/path/to/config.yml
```

In another terminal:

```sh
pnpm run dev:client
```

The interface is available at `http://localhost:5173`. Vite forwards `/api`,
`/socket.io` and `/avatars` to NestJS on its fixed port 3000. An explicit `--config`
is passed through package scripts to the application, rather than to the Nest
compiler settings.

This Vite development proxy runs at the root (`app.basePath: ''`). To test
hosting under a prefix, build the interface and serve it through NestJS or a
container with the required `app.basePath`; the server inserts the path into HTML
before loading resources or making the first API request.

## Building

```sh
pnpm run build
pnpm run start:prod
```

`build:server` builds NestJS into `dist/`, and `build:client` builds the interface
into `client-dist/`. A single process serves the pages `/`, `/myboards`,
`/board/:id`, `/profile`, `/assets` resources, avatars, API and Socket.IO. For
production, use the HTTPS settings in the operations guide.

## Checks

```sh
pnpm test --runInBand
pnpm run test:client
```

Server PostgreSQL integration tests are enabled separately and validate the
test connection's destination. Tests skipped without the corresponding environment
variables do not constitute a successful database check. SQL races, migrations
and browser tests require separate temporary databases.

The `test:browser` and `test:migrations` commands use the configuration and helpers
from the repository: `frontend/playwright.ci.config.mjs` and `scripts/ci/`. Local
Compose files and old personal configurations can be kept outside Git; release
workflow checks do not depend on them.

For browser testing outside Docker, install Chromium and prepare an explicit
synthetic `.work/ci-config/config.yml` for a **temporary test database**.
`scripts/ci/app-config-fixture.cjs` accepts the separate harness parameter
`CI_APP_DATABASE_URL` and allows only isolated `db:5432/retro_*` targets. The old
`DATABASE_URL` may be required by the browser fixtures themselves for SQL, but
the application reads its connection only from the file.

```sh
pnpm exec playwright install chromium
node scripts/ci/app-config-fixture.cjs .work/ci-config/config.yml
export PUBLIC_COMPONENT_HOST_DIR="$PWD/.work/component-hosts"
node frontend/tests/browser/component-hosts/build-hosts.mjs
export R7_GROUP_AUTHOR_FIXTURE=1 R7_AF_COMPONENT_HOST=1
pnpm run test:browser
```

The browser runner applies migrations and starts its own NestJS process. Chromium
is the default; `PLAYWRIGHT_BROWSER=firefox` selects an installed Firefox.
`PLAYWRIGHT_BASE_URL` lets you use an already running isolated server. Screenshots
and failure traces are in `test-results/`. Guest sign-in checks do not replace
testing real LDAP/OAuth providers.

## Source layout

- `frontend/src/pages` — sign-in, board list, board and profile pages.
- `frontend/src/components` — forms and interface components.
- `frontend/src/lib/useBoard.js` — board connection and command acknowledgement.
- `frontend/src/lib/board-state.js` — applying events to client state.
- `frontend/src/lib/policy.js` — action availability in the interface; the server
  always makes the final decision.
- `frontend/src/lib/i18n.js` — Russian and English interfaces.
- `src/boards` — server board logic, permissions, synchronization and editing.
- `migrations` — sequential SQL migrations; applied files must not be changed.
- `src/frontend` — serving the SPA and public interface configuration.

Normal API errors contain a safe `code` and `correlationId` for diagnostics;
internal SQL messages and user secrets are not sent to the client. Retrying a
command preserves its original identifier and data, and the server checks
current access again. Authorization, edit locks and change ordering require
server tests, beyond browser checks alone.

The application is designed for one server process. Multiple replicas require
a separate solution for shared locks, presence and event delivery.

## Internal development flags

All source-level development flags are collected in `src/development/flags.ts`.
In a normal build, they are explicitly `false`. They cannot be enabled through
ENV, `config.yml`, API, profile, interface or localStorage. They are source-code
settings for a separate debugging build, rather than installation parameters.

| Flag                                   | What `true` permits                                                                | Boundaries                                                                                                                                                                           |
| -------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DEV_ALLOW_PAST_ACTION_ITEM_DUE_DATES` | Set or change an action item's due date to a past date to test overdue status      | Only the lower date boundary changes. Date format, permissions, phase and record version are checked as usual                                                                        |
| `DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA`     | Removes the daily product limit when queuing a new job through the system provider | The decision is saved in the job; permissions, confirmation, one active job, resource and provider limits remain. The worker does not override job policy using its own build's flag |

Date policy is shared by server and client: after changing the relevant flag,
rebuild both parts. By default, a new or modified action item due date cannot be
earlier than today in the application zone. An unchanged old overdue date is
allowed when editing other fields, even without the development bypass.

The AI quota bypass does not turn a system route into a personal route or remove
confirmation for regeneration. Provider limits and billing remain in effect.
Both flags must remain `false` for a normal release; isolated tests can check
branches with a substituted value without modifying the shipped source.

## AI summary server lifecycle

`src/ai-summary/worker-engine.ts` separates job lifecycle from the network
executor. The separate `dist/ai-summary/worker-main.js` connects the network
executor; tests can inject a controlled executor. The normal API does not send
data to providers itself and cannot enable a test stub through YAML, ENV or
HTTP. With the worker stopped, jobs remain pending: owners can cancel them
before sending starts, and the API independently handles the absolute 24-hour
deadline at startup, periodically and before dependent actions. A previous
successful result is preserved.

Queue checks require a separate PostgreSQL instance and two independent worker
instances. Barriers before/after send intent and a counter of external attempts
are required; repository mocks alone do not verify transactions, quotas or
fencing. Adapters are tested through local provider/proxy mocks with controlled
responses, barriers, TLS chains and masked authorization headers. The test
network must block access to real AI service APIs. Real keys are not required
for mandatory checks. See [settings](configuration_EN.md#aisummary).

Do not enable `NODE_DEBUG` for `http`/`https` or patterns covering them on the AI
worker: Node's built-in diagnostics can print authorization headers. The network
executor refuses to start in that mode; it does not change environment variables.
Authorization is masked in local mock logs.

## Release checks

The [release workflow](../.github/workflows/release-image.yml) defines a
reproducible PostgreSQL 16 environment, all server PostgreSQL test flags and
separate test database names. It runs application and test type checks, lint
without changes, all server and client unit/integration tests, the full migration
runner and the complete public browser suite. It also builds the isolated
component test hosts and enables their checks. These hosts reuse actual Vue
components and are separate from the production client. Browser runs use one
worker and no retries; the release gate rejects failures, skips and flaky tests.

The [required tests](../scripts/ci/required-tests.cjs) select the server and
browser files for pull requests and name the critical cases that both the PR
and full release reports must include. Run
`node scripts/ci/check-test-results.cjs --server test-results/server.json` for
Jest and `node scripts/ci/check-test-results.cjs test-results/client.json` for
Vitest. Use `node scripts/ci/check-browser-results.cjs test-results/browser.json`
for Playwright. The checkers validate the executed tests and reject empty,
failed or skipped runs. The browser report also rejects expected failures
and retried executions.
`prepare-databases.cjs` is intended only for a fresh isolated test environment:
it requires `NODE_ENV=test` and `db:5432/postgres`, and refuses to use existing
test databases. It is not a command for preparing a production installation.

The release procedure and GitHub settings are described in the
[release guide](releasing_EN.md).
