# Installation and operations

[Русский](deployment_RU.md) | **English**

This document describes the current development branch. Changes since the latest
release are listed in the [CHANGELOG](../CHANGELOG.md); updating an existing
installation requires reviewing the selected version's migrations.

## Components

OhMyRetro uses Node.js 26.13.0, pnpm 10.28.2 and PostgreSQL 16. A single NestJS
process serves the Vue SPA, REST, Socket.IO and avatars. No separate frontend
container is required. Production requires a reverse proxy with HTTPS; the
application port is accessible only to the proxy or through loopback. A
preliminary server budget is provided in the
[hardware recommendations](hardware-requirements_EN.md).

## New installation with Docker Compose

1. Prepare PostgreSQL 16 and a dedicated application database. The
   [Compose example](../docker-compose.example.yml) contains the application and
   optional AI worker; PostgreSQL must be provided separately.
2. Create a protected configuration directory outside the checkout, with an
   empty `certs/` directory inside. Copy [example.config.yml](../example.config.yml)
   into it as `config.yml`, and fill in the database, session secret, HTTPS
   origins and sign-in providers. Copy `docker-compose.example.yml` to
   `docker-compose.yml` and set the absolute source directory for the read-only
   `/config` mount. [Complete schema and certificate rules](configuration_EN.md).
3. Create an avatar directory **outside the checkout** and specify its absolute
   path as the source of the `/app/static/avatars` bind mount. In the Compose
   example, replace `/absolute/path/to/avatars` with your directory. It must be
   writable by the container user. Preserve the database and avatars independently
   of the image.
4. Configure the reverse proxy and start the application:

```sh
docker compose up -d --build
```

At startup, the application fully validates the configuration and certificates,
then applies pending SQL migrations and starts the server with the same settings.
An empty new database does not require importing legacy avatars. Check HTTPS,
sign-in, board creation and the Socket.IO connection.

### Optional AI worker

AI features are disabled by default. To use them, configure `ai.summary`,
encryption keys, allowed API addresses and, if needed, a shared proxy. See the
[configuration schema](configuration_EN.md#aisummary). Once enabled, users can access
the [AI summary interface](ai-summary_EN.md). Starting the worker does not create
requests without an explicitly accepted job.

In the Compose example, the worker uses the same local image and the same
read-only `/config` directory as the API. Replace both configuration paths
with the same directory:

```sh
docker compose --profile ai up -d --build --force-recreate
```

The API applies migrations; the worker only checks that the required schema
version is ready. `--force-recreate` ensures both processes read the new
configuration if the application was already running before AI was enabled.
If the API has not finished starting, the worker exits and restarts under
`restart: on-failure`. When AI features are disabled, the worker exits without
connecting to the database. The API also works with the worker stopped: accepted
jobs wait, owners can cancel them before sending begins, and the waiting period
is limited to 24 hours. Running the worker does not require Redis or a separate
frontend service.

Before changing the AI provider, proxy, CA, keys or time zone, stop the worker,
wait for its current attempt to complete or stop safely, update the configuration,
and restart the API and worker together. Editing YAML alone does not change the
settings of running processes. A request that may have reached the provider
before shutdown is not automatically sent again.

## Configuration and reverse proxy

Application settings are read only from `/config/config.yml`; `.env`, `APP_PORT`,
`DATABASE_URL`, `JWT_SECRET` and other legacy application environment variables
are not used as fallbacks. The internal port is fixed at **3000**. Compose sets
the external bind address and port. The [configuration schema](configuration_EN.md)
describes defaults and conditional fields.

The main groups are `app` (origins, path, proxy, time zone), `database` (separate
connection fields and TLS), `auth` (secret and providers), and `boards` (30/50 limits).
Do not include working config.yml or certs in Git or the Docker build context.
A read-only mount does not replace file permissions protecting secrets.

At the external proxy, replace client-supplied forwarding headers with verified
values. In a proxy chain, each hop should trust only the known preceding hop.
Correctly forward `Host`, `X-Forwarded-For`, `X-Forwarded-Proto`, WebSocket upgrades
and Socket.IO polling to the same application. Do not trust an entire shared
Docker network just because it contains one proxy. For PNG uploads, configure
the proxy body limit to at least `2m`; the application limits the file itself to 1 MiB.

Direct public HTTP is not supported in production. Session cookies are host-only,
HttpOnly, SameSite=Lax, and Secure over HTTPS. Origin checks apply to Socket.IO
independently of CORS. Native clients require an allowed Origin for mutating API
requests and WebSocket connections.

## Deploying under a path

For `https://retro.example.invalid/retro/`, set `app.basePath: /retro`; keep
`https://retro.example.invalid` in `app.publicOrigins`. By default, the application
runs at the site root. After changing this setting, recreate the container and
reload open pages. A new image is not required.

The reverse proxy must forward the entire path: `/retro/api/ui` reaches the
application as `/retro/api/ui`. Example nginx snippet inside an HTTPS server:

```nginx
location = /retro {
    proxy_pass http://app:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}

location /retro/ {
    proxy_pass http://app:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
}
```

Here, `proxy_pass` has **no trailing `/`**: adding one would remove the prefix.
Use the application's address on your Docker network. The example assumes nginx
is the external HTTPS hop; in a proxy chain, preserve verified origin and
forwarding headers as described above. The application does not use the
`X-Forwarded-Prefix` header.

A request to `/retro` redirects to `/retro/` with status 308, preserving query
parameters. Root paths `/api`, `/socket.io`, and pages outside the configured
path do not become alternative application URLs. For monitoring, use
`/retro/api/health/ready`; for OAuth, configure a callback with the same prefix
both in the configuration and at the provider.

Session cookie names and their `Path=/` remain unchanged, so changing one
installation's path does not create a new guest identity. This setting does not
provide cookie isolation for multiple independent installations on the same origin.

## Updates, migrations and backups

Before updating, finish or copy unsaved edits in open tabs. An old client may
prompt users to “Reload page” when connecting to the new board protocol; this
does not require a new account. An active presentation ends on restart. See the
[presentation guide](presentation_EN.md).

Before updating, save the previous version's image and a consistent backup of
PostgreSQL and the avatar directory. Rolling back the image alone does not undo
a schema update: verify data restoration and version compatibility in advance.
For backup and restore, use `pg_dump` and `pg_restore` of the same major version
as the PostgreSQL server. Utilities in the application image may have a different
version; having a backup file does not prove it can be restored.
Do not edit applied files in `migrations/`: the ledger stores their SHA-256 hashes.
The migrator serializes execution with an advisory lock and applies each file
in a transaction. Altered history, an unknown partial schema or an ambiguous
COMMIT result require checking the state rather than manually repeating SQL.

When upgrading to migration `017_absolute_time_utc.sql`, existing absolute dates
without time zones are converted to `timestamptz`. Connections from the new
application and migrator explicitly use UTC regardless of the PostgreSQL
container's time zone. Calendar dates for action item due dates remain `DATE`.

The migration interprets stored values without time zones as UTC. If the old
installation wrote local times, a one-time normalization is needed before the
update, after backing up and stopping the old application. Check the source of
each field: dates with SQL defaults and deadlines supplied by the application
may have been written in different zones. Do not apply one blanket hour adjustment
to every field. Changing the container's zone does not correct old values.
Rollback after migration requires a compatible database backup, not just the old image.

Updates that unify roles and membership or add action item cancellation time
tracking must be performed with the old application stopped. After these
migrations, the old image does not support the new data requirements: rollback
requires consistent restoration of schema and data from a backup. When automatic
cleanup is introduced, existing cancelled action items receive a full seven days
from the time of the update.

When updating to support retrospective series, also stop the old application
before applying migrations. Existing boards remain standalone: a series appears
only when a meeting is explicitly continued. Rolling back to an image without
series support requires restoring a compatible schema and data from backup;
replacing the image alone is insufficient. Once users have accessed the new
version, restoring an older backup may lose their changes, so this rollback
must not run automatically.

When updating to support anonymous boards, stop the old application before
applying migrations. The old server does not protect authorship on anonymous
boards, so it must not be brought back into service with the new data. The
old image's migrator rejects an unknown schema version; do not bypass this
check by starting the server manually. Rollback requires restoring a compatible
schema and data from a verified backup. After new data has been created, such
restoration requires separate agreement.

For a legacy installation without a ledger that exactly matches schema `001–004`,
there is an explicit migration path:

```sh
pnpm run migrate:preflight
pnpm run migrate:baseline
pnpm run migrate
```

The CLI reads the same YAML; pass `--config /absolute/path/to/config.yml` if the
file is not at its default path. Preflight is read-only; baseline verifies the
known schema and records its history without repeating SQL. This path does not
apply to arbitrary incomplete schemas. Normal subsequent updates use the
standard migrator.

When moving avatar metadata into the database, stop the old application before
migrations and import. After migrations, run the following in an offline
container of the new image, with the connection and bind mount verified:

```sh
node scripts/avatars.cjs inspect
node scripts/avatars.cjs import --offline --expect-target "$target_fp" --expect-directory "$directory_fp"
node scripts/avatars.cjs verify --expect-target "$target_fp" --expect-directory "$directory_fp"
```

Obtain fingerprints from `inspect` for the specific installation. Import is
repeatable, preserves legacy PNG files and writes metadata; `--offline` confirms
that the operator has stopped writers, but does not stop them itself. Pending
imports block startup with `AVATAR_IMPORT_REQUIRED`. Inspect and verify are
read-only. Confirm there are no pending imports and files are intact before
starting the new version. Change avatars through the UI; manual modifications
to current files are detected by an explicit verification. `cleanup` is a
separate mutating operation with offline/fingerprint guards; it is not part of
verify. Do not manually delete old legacy PNG files during routine updates or imports.

When moving a bind mount, stop writes, copy its final contents, verify hashes,
and keep the old source until the new mount has been verified. A copy taken
before stopping the application does not guarantee inclusion of the latest uploads.

## Verification after startup

- `/api/health/live` returns 200 `{"status":"ok"}` without querying the database.
- `/api/health/ready` checks database availability: 200 `ready` or 503 `not_ready`.
- Check current `/assets`, sign-in, avatars, board creation/opening and
  synchronization with a second client.
- Before a normal shutdown, allow time for the process to drain connections:
  the database has a single 7-second drain budget; HTTP may take longer.

By default, **30 boards can be open simultaneously**, with **50 Socket.IO clients**
per board. These values are set by `boards.maxConcurrent` and
`boards.maxConnectionsPerBoard` in `config.yml`.
Positive decimal integers are accepted. Defaults of 30/50 apply only when the
fields are omitted; invalid values stop the application at startup. Zero does
not disable the limit. Changes require an application restart.
Increase limits only after checking your resources and
target activity profile.

The count includes boards with connections, pending authorized admissions or
active reconnect reservations. Viewing a completed retrospective also occupies
a slot. Board creation and storage, history and management through HTTP do not.
A full global limit does not prevent joining an already open board with available
space. The summary on My Boards and in the creation form is informational: it
does not reserve admission; availability can change between refreshing it and joining.

After an unexpected disconnect, the slot is reserved for 8 seconds; failed join
attempts do not extend this period. A confirmed explicit departure, logout or
session revocation frees the slot immediately. When a board has no connections
or reservations left, the server stops its timer without changing the phase and
frees the slot. After a restart, connections have 8 seconds to recover; timers
on empty boards that have not reconnected are then stopped. This accounting is
designed for one application process; multiple replicas require separate architecture.

One connection per identity is allowed on a board. Opening it again replaces
the old connection; other boards and login sessions stay active. Unsaved edits
in a displaced tab may be lost. The board limit does not determine the installation's
total comfortable capacity, which must be verified against actual activity and
server resources.
