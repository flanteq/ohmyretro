# Application configuration

[Русский](configuration_RU.md) | **English**

OhMyRetro reads its settings from `config.yml`. The entire `/config` directory
is mounted read-only in the container. Start with [example.config.yml](../example.config.yml).
The working file contains secrets: keep it outside the repository, Docker build
context and publicly accessible directories. Grant read access only to the
administrator and container user; the avatar directory is mounted separately
and must remain writable.

```text
/config/
  config.yml
  certs/
    directory-ca.pem
```

In Compose, use a directory bind mount, `read_only: true` and
`bind.create_host_path: false`: [example](../docker-compose.example.yml).
The container path is fixed; the administrator chooses the source directory on
the host. Do not copy the working configuration or certificates into the image.

## Loading and changing settings

The entire file and any configured active CA files are validated first. If
validation fails, the application stops before migrations, provider connections,
HTTP or background tasks. After successful validation, migrations run and the
server starts with the same settings. `.env` and legacy application environment
variables do not supply missing values. YAML does not support `${...}`, includes,
aliases or merges. The config.yml size limit is 64 KiB, with a maximum nesting
depth of 8 levels.

Settings are loaded once. Recreate the container after making changes:

```sh
docker compose up -d --force-recreate
```

Keep the previous file and image until verification is complete. To replace a
certificate, first place the new PEM file under a new name, then replace
`config.yml` and recreate the container. Do not overwrite two related files
simultaneously. This change does not require a new image build. Preserve the JWT
secret during routine updates.

The application's internal port is **3000**. The external address and port are
set in Compose, rather than YAML. Without Docker, you can select the file explicitly:

```sh
node dist/main.js --config /absolute/path/to/config.yml
pnpm run migrate --config /absolute/path/to/config.yml
pnpm run start:dev --config /absolute/path/to/config.yml
```

Migrator commands also work before `dist` is built, once dependencies are
installed. `--config` selects the entire file, rather than additional setting
overrides.

## Schema

The root is a single YAML mapping. `version: 1` is required. Unknown or duplicate
keys, incorrect types and `null` in place of settings are rejected. Write
booleans as `true`/`false` and numbers without quotes. When an optional field is
omitted, its documented default applies; an explicitly invalid value is not
replaced with the default.

### app

| Field | Purpose and default |
| --- | --- |
| `publicOrigins` | Required nonempty list of public HTTPS origins: scheme, hostname and optional port. No paths, credentials, wildcards or trailing `/` |
| `basePath` | Application deployment path, such as `/retro` or `/tools/retro`; default `''` means the site root. The reverse proxy preserves this prefix |
| `trustedProxyCidrs` | List of trusted reverse proxy IPs/CIDRs; default `[]` trusts none. Configure every genuinely trusted hop |
| `displayTimeZone` | IANA zone, such as `Europe/Berlin`; default `UTC`. A numeric clock offset is not accepted |
| `allowInsecureLocalhost` | Default `false`. For development, `true` permits HTTP only for `localhost`, `127.0.0.1`, `[::1]`; it does not permit public HTTP |

`basePath` accepts segments containing Latin letters, digits, hyphens and
underscores: up to 64 characters per segment and 512 characters in total. A
leading `/` is required; one trailing `/` is removed, and `/` means the root.
Spaces, empty segments, dots, URL encoding, query parameters and full URLs are
not allowed. `publicOrigins` remains an origin without a path. Example:

```yaml
app:
  publicOrigins: [https://retro.example.invalid]
  basePath: /retro
```

After recreating the container, the interface, API, avatars, reports and Socket.IO
are available under `/retro/`. One image works both at the root and under a
prefix; changing the path does not require a rebuild. Proxy and OAuth setup is
described in the [operations guide](deployment_EN.md#deploying-under-a-path).

The application zone defines the shared day used for overdue status and minimum
action item due dates. Users can choose their own zone in their [profile](profile_EN.md)
for displaying absolute times, PDF/Markdown exports and the My Boards search
calendar. By default, these screens follow the device zone, falling back to the
application zone when unavailable. An action item's due date remains the selected
calendar date without conversion. The database and API store/transmit instants
in UTC; timers, board lifetimes, sessions and edit locks are not shifted.

### database

| Field | Purpose and default |
| --- | --- |
| `host` | Required PostgreSQL hostname or IP, without a scheme or port |
| `port` | Integer from 1–65535; default `5432` |
| `name` | Required name of a dedicated application database |
| `user` | Required PostgreSQL user |
| `password` | Required string. An explicitly empty string is allowed for deliberately configured passwordless authentication; ENV/pgpass values are not substituted |
| `ssl.enabled` | Default `false`. When `true`, the connection uses TLS |
| `ssl.rejectUnauthorized` | Server certificate verification; default `true` |
| `ssl.caFile` | Optional CA PEM bundle filename in `certs/`, only when TLS is enabled |

A `database.url` connection string and arbitrary driver parameters are not
supported. Pool size, SQL UTC and technical timeouts are set by the application.

### auth

`jwtSecret` is a required nonempty string, shared by sessions and command signing.
Use a long random value and preserve it when moving the installation. The
application does not generate a replacement automatically.

The `google`, `github` and `ldap` providers have a boolean `enabled` setting,
defaulting to `false`. An omitted provider is disabled. Disabled providers do not
need placeholder credentials or a CA file; any supplied fields must still have
the correct types. Guest sign-in remains available regardless of these providers.

Enabled `google` and `github` providers require `clientId`, `clientSecret` and
`callbackUrl`. The callback origin must appear in `app.publicOrigins`. With a
nonempty `basePath`, an enabled provider's URL must end with
`<basePath>/api/auth/google/callback` or `<basePath>/api/auth/github/callback`,
respectively, without a query or fragment. Register the same URL with the
provider. At the root, the existing origin check is preserved, including
installations with a separate callback redirect on the reverse proxy.

Enabled LDAP requires:

| Field | Purpose |
| --- | --- |
| `url` | `ldaps://directory.example.invalid:636` or an existing `ldap://` connection without TLS |
| `bindDn` | Search account DN |
| `bindPassword` | Search account password |
| `searchBase` | Search root DN |
| `searchFilter` | Filter containing the username template, such as `(uid={{username}})` |
| `tls.rejectUnauthorized` | LDAPS certificate verification, default `true` |
| `tls.caFile` | Optional CA PEM bundle filename in `certs/` |

StartTLS and client certificates are not added automatically. A CA file does
not turn `ldap://` into TLS: use `ldaps://` for TLS.

### TLS certificates

`caFile` takes only a filename, such as `directory-ca.pem`. The file must contain
one or more PEM certificates for a trusted CA/chain; private keys are not needed.
The filename may contain up to 128 ASCII characters: Latin letters, digits,
dots, hyphens and underscores; its first character must be a letter or digit.
The bundle limit is 256 KiB and no more than 64 certificates. Paths outside
`certs/` and symbolic links are not allowed. For an active setting, a missing,
unreadable or invalid file stops startup; verification is never disabled
automatically.

Without `caFile`, Node.js uses its built-in standard root CA set. With `caFile`,
trust is determined solely by the specified bundle. Environment variables do
not replace the selected CA set. Combining `rejectUnauthorized: false` with
`caFile` on an active TLS connection is considered a contradictory configuration.

### boards

| Field | Purpose and default |
| --- | --- |
| `maxConcurrent` | Maximum number of simultaneously occupied board slots; default `20` |
| `maxConnectionsPerBoard` | Maximum Socket.IO connections per board; default `50` |
| `trashRetentionDays` | Retention period for regular boards in the trash, in days; default `14`, allowed integers `1–3650` |

Both capacity values are positive integers. Slot and displacement rules are
described in the [hardware recommendations](hardware-requirements_EN.md). Increasing
the limits does not automatically increase the server's available resources.

Only the owner can restore a board from the trash or permanently delete it.
Retention starts at deletion: a day means 24 hours regardless of the time zone.
Changing the setting affects subsequent deletions; an already deleted board
keeps its existing deadline. After the deadline, restoration is unavailable and
background cleanup permanently removes the data. The trash does not replace a
database backup. Guest boards are deleted without using the trash under the
existing rules.

## integrations.proxy

Optional outgoing proxy shared by integrations. Set `type` (`http`, `https`,
or `socks5`), `host`, and `port`. `auth` takes `username` and `password`.
`allowPublicAddresses` defaults to `false` and `allowedCidrs` to `[]` for the
proxy itself. Supply either explicit proxy addresses or allow public addresses.
Authentication over HTTP or SOCKS5 requires `allowInsecureAuth: true` and
explicit proxy CIDRs. Each integration sets its own `egress.requireProxy` and
list of allowed service endpoints.

Existing `ai.summary.proxy` settings still work if `integrations.proxy` is
omitted. A configured `integrations.proxy` takes precedence in full. An explicit
`null` selects no proxy and also takes precedence. Loading the legacy key logs
`[WARN] ai.summary.proxy is deprecated. Move the proxy configuration to integrations.proxy.`
once per process.

## ai.summary

This section is optional: AI summaries are disabled without it. Normal installation,
sign-in, boards and export settings do not require AI provider keys. Viewing a
saved result and cancelling a pending job do not require available encryption keys.

AI requests are handled by a separate worker from the same application image.
Starting it does not create jobs by itself: generation must be explicitly
confirmed by the owner of a completed non-guest board. This section describes
server configuration; user actions are covered in the [AI summary guide](ai-summary_EN.md).

| Field | Purpose |
| --- | --- |
| `enabled` | Default `false`; global permission for new generations |
| `quotas.systemDailyLimit` | Default `1`; integer 1–1000 new shared-provider generations per calendar day per owner across all boards. Zero does not disable the quota |
| `encryption.activeKeyId` | Name of the active encryption key |
| `encryption.keys` | Up to 8 keys in the form `k1: BASE64`; each contains 32 random bytes |
| `encryption.identityKey` | Separate 32 random bytes in Base64, a stable key for confirmations and internal route identifiers |
| `default` | Optional shared provider: `provider`, `model`, `baseUrl`, `auth`, `transport`; also `accountId` for Cloudflare |
| `trustProfiles` | Named sets of trusted CAs; default `public: {systemRoots: true}`. Profile fields: `systemRoots`, `caFile` from `/config/certs` |
| `egress.requireProxy` | Default `false`; prohibits selecting a direct connection when `true` |
| `egress.rules` | Allowed API endpoints: `id`, exact `endpointOrigin`, path prefix `basePath`, `allowPublicAddresses` and `allowedCidrs`. Default `[]` prohibits new routes |
| `egress.rules[].chatTokenParameter` | `max_tokens` (default) or `max_completion_tokens` for an OpenAI-compatible route; selected explicitly, without resending with another parameter after an error |
| `worker.attemptTimeoutSeconds` | Default 120, range 1–600 seconds; other initial limits are set by the application |

Enabling the feature requires a complete keyring and `identityKey`. If
`requireProxy: true`, a shared proxy is required. Keys reside only in the
read-only configuration, separately from PostgreSQL. Do not publish the working
file, and preserve it when moving the installation. Generate each secret
independently, for example with `openssl rand -base64 32`; do not reuse the JWT secret.

The quota uses `app.displayTimeZone`, including daylight saving transitions.
Reservations and consumed generations both count toward the limit. Personal
provider settings are exempt. Changing the limit requires restarting the application
and worker with the same configuration. Existing reservations and consumed quota
remain valid: lowering the limit blocks new reservations until capacity is available;
raising it allows additional reservations. Internal retries keep the original charge.

Migration 022 preserves existing quota records as slot 1 and allows multiple daily
reservations. Upgrade the application and all workers together: binaries using the
old quota schema cannot write after this migration. The worker requires schema 22.

`provider` accepts `openai-compatible`, `anthropic` or `cloudflare-workers-ai`.
`auth` contains `mode` and `apiKey`: OpenAI-compatible uses `bearer`, or `none`
for a local model without a key; Anthropic uses `api_key`, and Cloudflare uses
`bearer`. With `none`, `apiKey` must be absent. The Cloudflare endpoint is derived
from `accountId`; arbitrary replacement of its address is not allowed. Other
endpoints are HTTP/HTTPS URLs without credentials, queries, fragments, URL
encoding or path traversal.

`transport` contains `mode: direct|global_proxy` and `apiTrustProfile` (default
`public`). Personal settings cannot define their own proxy, CA file or arbitrary
headers, or disable certificate verification. Selecting the shared proxy alone
does not turn use of the system AI provider key into a personal route.

The egress path prefix respects segment boundaries: `/v1` permits `/v1` and
`/v1/...`, but not `/v1-other`. `/` covers every path on the specified origin.
For Cloudflare, a shared `/client/v4/accounts` rule can permit personal accounts
without a separate entry for every `accountId`.

CA files are validated before startup when AI is enabled. A set containing
`caFile` trusts only that file by default; explicit `systemRoots: true` adds the
standard CAs. A set without a file must use the standard CAs. A TLS proxy uses
its `trustProfile`; the API connection uses `transport.apiTrustProfile`.

### Addresses and proxies

Permission applies to a specific origin and path prefix. Before each attempt,
the worker checks every resolved DNS address and connects to one verified IP;
the original server name is preserved for Host and TLS verification. Redirects
are not followed. Public addresses require `allowPublicAddresses`, and private
addresses require explicit `allowedCidrs`. Metadata service addresses and unsafe
ranges remain blocked even by broad CIDRs. `[]` does not mean “any network”.

The proxy address policy is independent of the API policy. CONNECT and SOCKS5
pass the verified model IP rather than asking the proxy to resolve its DNS name
again. This does not replace trust in the proxy administrator, who controls the
intermediate network. Basic authentication is supported for HTTP/HTTPS CONNECT,
and username/password for SOCKS5; PAC, NTLM/Kerberos and automatic authentication
schemes are not supported. A SOCKS5 username and password are each limited to
255 UTF-8 bytes. A Basic username cannot contain a colon.

For HTTP and SOCKS5, proxy credentials are not protected by TLS on the first
hop. For such connections, the administrator must explicitly set
`allowInsecureAuth: true` and permit the specific network in `proxy.allowedCidrs`;
every actual proxy IP must fall within it. Allowing public addresses alone is
insufficient. An HTTPS proxy is preferred. API keys are sent only to the API,
and proxy credentials only to the proxy. If the proxy fails, there is no direct
fallback connection. `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` do not select the AI route.

An HTTP endpoint without TLS is allowed only for an explicitly permitted local
model with `auth.mode: none`. Use HTTPS in all other cases. Example local route
(add it to the main section containing your own encryption keys):

```yaml
default:
  provider: openai-compatible
  model: MODEL_ID
  baseUrl: http://local-model:11434/v1
  auth: {mode: none}
  transport: {mode: direct}
egress:
  rules:
    - id: local-model
      endpointOrigin: http://local-model:11434
      basePath: /v1
      allowedCidrs: ["172.30.0.10/32"]
```

Replace the hostname and IP with your own model's addresses. A shared HTTPS
proxy with a separate corporate CA can be configured at the root of the file:

```yaml
integrations:
  proxy:
    type: https
    host: proxy.example.invalid
    port: 8443
    auth: {username: USERNAME, password: REPLACE_ME}
    trustProfile: corporate
    allowedCidrs: ["10.20.0.5/32"]
ai:
  summary:
    trustProfiles:
      public: {systemRoots: true}
      corporate: {caFile: corporate-ca.pem}
```

Add the first snippet to `ai.summary` for the direct route example. Merge the
second snippet into the root configuration for the proxy example. To require the
proxy for summaries, set `ai.summary.egress.requireProxy: true` and, for the
shared summary provider, select `ai.summary.default.transport.mode: global_proxy`.

### Model protocols and limitations

OpenAI-compatible uses a `baseUrl` such as `https://model.example.invalid/v1`
and appends `/chat/completions`. Anthropic uses the base path `/v1` and appends
`/messages`; an API key for the selected workspace is supported with a fixed
protocol version. Additional workspace headers for keys with broader access are
not accepted. Cloudflare uses the native Workers AI endpoint
`/client/v4/accounts/ACCOUNT_ID/ai/run/MODEL_ID`, without silently switching to another API.

The application sends one text request without streaming or tools. It requests
`Accept-Encoding: identity` for the response; compressed responses are not
accepted. The request, including instructions, is limited to 2 MiB, the response
to 1 MiB, and the final text to 128K characters; requested output is limited to
10K tokens. These are application limits, not a promise of compatibility with
every model. For native OpenAI, select `chatTokenParameter: max_completion_tokens`
in the relevant egress rule; compatible gateways may expect `max_tokens`. A
format error does not cause an automatic paid retry with another parameter.
Models with smaller contexts may reject large requests; board content is never
silently truncated.

Responses with an explicit truncation indicator are rejected. Some Cloudflare
models' native API does not return a reliable completion indicator: a single
response cannot prove the absence of truncation for those models. Assess the
selected model's actual quality separately, considering your own limits and costs.

### Keys and quota

The API and worker must share the same encryption keys and `identityKey`. After
changing `activeKeyId`, new records use the new key, but old keys remain necessary
to read existing records. There is no automatic bulk rotation: do not remove a
key while profiles or active jobs are encrypted with it. Preserve `identityKey`;
routine wrapping key changes do not change it or revoke confirmations. Changing
the AI route or policy requires coordinated worker shutdown, configuration
updates and restarts of the API and worker; there is no silent fallback.

The system quota defaults to one new generation per day per owner across all their
boards, in `app.displayTimeZone`. Set `ai.summary.quotas.systemDailyLimit` in YAML
to an integer from 1 to 1000. Using a personal provider/endpoint removes this
quota while preserving the other limits. The
debugging exception is described in the [development guide](development_EN.md).

## ai.analytics

Series analytics is optional and disabled by default. It requires the
`vector` extension and the analytics schema in the application database.
If these are unavailable, startup reports analytics as unavailable. The same
AI worker container runs the separate analytics and summary queues. Prepare the
database as described in [Deployment](deployment_EN.md#optional-ai-worker).

| Field | Purpose |
| --- | --- |
| `enabled` | Enables series analytics after the database is ready |
| `embedding.default` | Optional system OpenAI-compatible embedding route with `provider`, `model`, `baseUrl`, `auth` and `transport` |
| `embedding.quotas.systemDailyLimit` | Default 1. Integer 1–1000 embedding stage runs per owner per calendar day |
| `egress.requireProxy`, `egress.rules` | Analytics connection policy for both stages. Uses `integrations.proxy` and the trust profiles configured under `ai.summary` |

Set `ai.summary.default.allowForAnalytics: true` to offer the system
generation route in series analytics. Its daily quota is shared with summaries.
Personal routes use the configured AI keyring. A confirmed stage can use several
bounded requests and counts once toward its applicable quota when its first
request is authorised. A fully cached embedding stage makes no external request.

## Migrating from the previous ENV configuration

Move values from the previous configuration into the corresponding YAML sections:
split `DATABASE_URL` into `database` fields, preserve `JWT_SECRET` in
`auth.jwtSecret`, move origins/proxies into `app`, limits into `boards`, and
provider settings into `auth`. Do not leave an active secret in the public
example. Configure the directory mount, remove the application's `env_file`,
and retain a protected copy of the old configuration for recovery. This change
does not alter the SQL schema. Startup details are in the [operations guide](deployment_EN.md).
