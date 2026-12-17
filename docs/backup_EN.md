# Backup, restore and installation transfer

[Русский](backup_RU.md) | **English**

OhMyRetro ships `backup`, `inspect` and `restore` in its application image.
The commands use the application's PostgreSQL connection configuration. They
cover one whole installation, including both migration histories, uploaded
avatars, user and authorship IDs, permissions, series, tasks, AI reports,
moderation, embeddings and profiles.

## Prepare storage and configuration

Create a private host directory writable by the container user and mount it
at `/backup`. The [Compose example](../docker-compose.example.yml) shows this
alongside `/config` and `/app/static/avatars`. Use a directory with mode `0700`
or comparably restricted access. Keep the avatar directory on its own
persistent mount. Leave space in `/backup` for the working copy and compressed
archive to coexist. Restoring also requires space for the extracted dump,
avatars and PostgreSQL's data, indexes and write-ahead log. Establish the space
budget with a rehearsal on data comparable in size to the installation.
For backup, allow at least twice the reported database and avatar sizes, plus
archive overhead and a 16 MiB reserve. For restore, allow the full extracted
payload on `/backup` and the avatar payload on its target filesystem, with a
16 MiB reserve on each. Use a `/backup` filesystem that supports hard links
and synchronization so completed archives can be published atomically.

The archive is confidential. It contains the database, including identifiers
and authorship hidden by anonymous boards, the avatars, and compatibility
metadata. Transfer it securely, grant access only to operators who need it,
and restore only archives from a trusted source. SHA-256 detects corruption.
Authenticity depends on the storage and transfer procedure. A host bind mount
survives container recreation. Keep separate off-host copies to cover host
loss. Set retention and rotation in your backup scheduler or storage system.

Transfer `/config/config.yml` and the referenced files in `certs/` separately,
through protected storage or a secrets manager. Preserve `auth.jwtSecret` if
sessions must remain valid, all AI encryption keys used by saved profiles, and
`ai.summary.encryption.identityKey`. Configure the target's database credentials,
OAuth client secrets, LDAP bind credentials, system AI credentials and proxy
settings. Review the target origins, callbacks, external endpoints and trusted
CAs. Validate the [configuration](configuration_EN.md) before restoring.

## Create and inspect an archive

```sh
docker compose exec ohmyretro backup
docker compose exec -T ohmyretro backup --non-interactive
docker compose exec ohmyretro inspect ohmyretro-1.5.0-20261217-093000.tar.gz
```

A successful `backup` prints the completed archive name to stdout and exits
with `0`. It generates a unique name if none is supplied. An explicit archive
name must end in `.tar.gz`. If that name already exists, choose another name.
The command briefly locks writes and row locks on the users table while it
captures the PostgreSQL snapshot and the associated avatar files. The dump
runs from that snapshot while the API and worker continue running. External
jobs must respect the application's avatar storage protocol.

Use `inspect` after creating and after transferring the archive. It checks the
file inventory and SHA-256 values, build, database major and extension versions,
migration histories, required AI keys and sign-in configuration. Read warnings
before scheduling a restore. The same checks run again in `restore`.

For automation, run `backup --non-interactive`, check the exit code, then copy
and independently verify the named archive. A terminal shows readable text.
Redirected stderr and `--non-interactive` use JSON Lines. Use `--log-format text`
or `--log-format json` to select the output explicitly. The persistent log in
`/backup/operations.jsonl` always uses JSON Lines. Treat the name on stdout and exit `0` as the
completion signal. A failed operation may leave hidden working files after a
forced termination. Clean such files only after confirming the corresponding
process has exited. Completed archives are retained.

## Restore on a dedicated clean target

1. Keep the original application image available. Use the same OhMyRetro release
   and build at the target. Restore on PostgreSQL 16, at the same or a newer
   minor release, with matching database encoding, locales and extension
   versions. Have the database administrator create a dedicated empty database
   owned by the configured user and prepare the required extensions. The
   database role, SQL grants, tablespaces and security labels are configured at
   the target. Board-level permissions are restored from the application data.
   Preinstalled extensions owned by the DBA retain their target comments. Use
   direct PostgreSQL or session pooling that preserves advisory locks across statements.
2. Use a fresh, empty persistent avatar directory. Stop the target API and
   AI worker and keep them stopped until the restore succeeds. Keep the target
   out of public routing during staging. Verify which database and volume the
   target's `/config/config.yml` refers to.
3. Mount the archive using `/backup`, then use the normal image in standalone
   mode. The Compose invocation below uses the service's mounts and network.

   ```sh
   docker compose run --rm --no-deps ohmyretro inspect ohmyretro-1.5.0-20261217-093000.tar.gz
   docker compose run --rm --no-deps ohmyretro restore ohmyretro-1.5.0-20261217-093000.tar.gz
   ```

4. Read the completion status before starting the API. Check the original
   account IDs, board access, authored content, avatars,
   tasks, series, analytic reports and saved AI profiles. Verify sign-in with
   each configured provider. Start the worker after verifying routes, keys and
   proxy configuration.
5. For a transfer, stop accepting source traffic and stop the source API and
   worker before the final backup. On the source run
   `docker compose run --rm --no-deps ohmyretro backup`. Keep the source stopped while testing and
   switching traffic. Keep it available for rollback until the target is
   accepted. For a transfer followed by an upgrade, finish and verify this
   same-version restore first, then follow the [normal update procedure](deployment_EN.md).

An interrupted or failed restore requires checking **both** the database and
avatar volume before rerunning. Preserve the archive and logs. If a target is
partially populated or the commit result is uncertain, quarantine it and retry
with a new empty database and avatar directory. To roll back a transfer before
accepting writes on the target, stop the target and return traffic to the
unchanged source. Reconcile any target-side changes before a rollback after
opening it for writes.

## Provider and operational state checks

Google and GitHub identities retain their UUIDs and external IDs even when the
provider is unavailable on the target. Affected users can sign in to their
original accounts after the provider is configured to return the same external
IDs. A callback change can be applied when moving to another domain. Verify
changed client registrations and any missing provider before confirmation.

For installations with LDAP users, compare the effective directory and actual
account mappings independently before confirming `LDAP_IDENTITY`. The tool
reports changed endpoints and lookup fields. Incompatible search or identity
parameters, unavailable LDAP, and reduced existing LDAPS protection block
restoration. A replica or new LDAP endpoint is eligible for confirmation when
it addresses the same identities.

User and guest rows, session records and persistent timer fields survive the
restore. Sessions depend on the retained signing secret, browser cookies,
origin and normal expiration rules. Guests without their original valid session
cannot recover that identity by entering the same name. Connections and other
live process state reinitialize normally on startup, with timers using the
application's usual restart rules.

The archive preserves pending AI jobs as captured. Before restoring a snapshot
with such jobs, explicitly accept `STOP_PENDING_AI`. The target terminates these
jobs during restoration and releases unspent reservations. Completed output and
consumed quota are preserved. A deliberate new request starts a new job after
cutover.

## Commands, automation and exit codes

Run `backup --help`, `inspect --help` or `restore --help` inside the image. All
commands accept `--config PATH` and `--non-interactive`. Use `--config` if the
one-shot service uses a configuration outside the standard `/config/config.yml`
path. For a custom API startup wrapper, use `--config` with the active service's
configuration path. The CLI reads YAML and certificates from disk. Apply
configuration changes to the running services before taking an online backup.
A warning that needs approval requires an explicit confirmation in a
terminal or its exact code via repeatable `--accept=CODE` on `restore`.

```sh
docker compose run --rm -T --no-deps ohmyretro restore \
  ohmyretro-1.5.0-20261217-093000.tar.gz --non-interactive \
  --accept=OAUTH_GOOGLE_UNAVAILABLE
```

Accept warning codes only when they match the planned change. The OAuth codes
are `OAUTH_GOOGLE_UNAVAILABLE`, `OAUTH_GITHUB_UNAVAILABLE`,
`OAUTH_GOOGLE_CLIENT_CHANGED` and `OAUTH_GITHUB_CLIENT_CHANGED`. The other
confirmations are `LDAP_IDENTITY` and `STOP_PENDING_AI`. Compatibility and safety
errors block the command in both modes.

| Code | Result |
| --- | --- |
| `0` | Operation completed. Read any inspection warnings before proceeding. |
| `2` | Command or argument error. Check `--help`. |
| `3` | A preliminary check failed. Correct the reported condition. |
| `4` | Required confirmation was declined or missing. |
| `5` | The operation failed. Check the last logged stage and target state. |
| `130`, `143` | Interrupted by `SIGINT` or `SIGTERM`. Check both target stores before retrying a restore. |
