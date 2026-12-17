#!/bin/sh
set -eu
: "${RELEASE_IMAGE:?Set RELEASE_IMAGE to the built local image}"
cd -- "$(dirname -- "$0")/../.."

export SMOKE_BASE_PATH="${1-}"
mount_label=${SMOKE_BASE_PATH#/}
mount_label=$(printf '%s' "${mount_label:-root}" | tr -c 'a-zA-Z0-9' '-')
parent="${TMPDIR:-$PWD/.work}"
mkdir -p "$parent"
SMOKE_RUN_DIR=$(mktemp -d "$parent/ohmyretro-smoke.XXXXXX")
project="ohmyretro-smoke-$(basename "$SMOKE_RUN_DIR" | cut -d. -f2 | tr '[:upper:]' '[:lower:]')"
SMOKE_ARTIFACTS="${IMAGE_SMOKE_ARTIFACTS:-$PWD/test-results/image-smoke}/$mount_label"
mkdir -p "$SMOKE_ARTIFACTS"
SMOKE_ARTIFACTS=$(cd "$SMOKE_ARTIFACTS" && pwd)
export SMOKE_RUN_DIR SMOKE_ARTIFACTS
umask 077
mkdir -p "$SMOKE_RUN_DIR/config/certs" "$SMOKE_RUN_DIR/tls" \
  "$SMOKE_RUN_DIR/avatars" "$SMOKE_RUN_DIR/backup"

compose() {
  docker compose --env-file /dev/null --project-name "$project" \
    -f docker-compose.example.yml -f scripts/ci/smoke-compose.yml \
    -f "$SMOKE_RUN_DIR/networks.yml" "$@"
}
cleanup() {
  result=$?
  if [ -n "${stack_started-}" ]; then
    compose --profile ai logs --no-color >"$SMOKE_ARTIFACTS/compose.log" 2>&1 || true
    if [ "$result" -ne 0 ]; then tail -n 60 "$SMOKE_ARTIFACTS/compose.log"; fi
    if ! compose --profile ai down --volumes --timeout 5 >&2; then
      printf 'Smoke cleanup failed. Project: %s. Temporary files: %s\n' "$project" "$SMOKE_RUN_DIR" >&2
      exit 1
    fi
    # The app or CLI may own files beneath the test bind mounts.
    if ! docker run --rm --network none --entrypoint sh \
      --mount "type=bind,source=$SMOKE_RUN_DIR/avatars,target=/smoke-avatars" \
      --mount "type=bind,source=$SMOKE_RUN_DIR/backup,target=/smoke-backup" \
      "$IMAGE_SMOKE_IMAGE" -ec 'find /smoke-avatars /smoke-backup -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +'
    then
      printf 'Smoke data cleanup failed. Temporary files: %s\n' "$SMOKE_RUN_DIR" >&2
      exit 1
    fi
  fi
  rm -rf -- "$SMOKE_RUN_DIR"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

IMAGE_SMOKE_IMAGE=$(docker image inspect --format '{{.Id}}' "$RELEASE_IMAGE")
export IMAGE_SMOKE_IMAGE
[ "$(docker image inspect "$IMAGE_SMOKE_IMAGE" --format '{{.Os}}/{{.Architecture}}')" = linux/amd64 ]
printf 'SMOKE_IMAGE_ID=%s\n' "$IMAGE_SMOKE_IMAGE"

# Optional test-harness-only subnets for hosts with exhausted Docker pools.
{
  printf 'networks:\n'
  if [ -n "${IMAGE_SMOKE_SUBNET:-}" ]; then
    printf '  default:\n    ipam:\n      config: [{subnet: "%s"}]\n' "$IMAGE_SMOKE_SUBNET"
  else
    printf '  default: {}\n'
  fi
  if [ -n "${IMAGE_SMOKE_EDGE_SUBNET:-}" ]; then
    printf '  edge:\n    ipam:\n      config: [{subnet: "%s"}]\n' "$IMAGE_SMOKE_EDGE_SUBNET"
  fi
} >"$SMOKE_RUN_DIR/networks.yml"

check_context() {
  context="$SMOKE_RUN_DIR/context"
  exported="$SMOKE_RUN_DIR/context-export"
  mkdir "$context"
  cp .dockerignore "$context"
  for path in package.json frontend/public/icon.png migrations/001_initial.sql scripts/backup/cli.cjs; do
    mkdir -p "$context/$(dirname "$path")"
    printf 'synthetic public build input\n' >"$context/$path"
  done
  for path in \
    docker-compose.yml docker-compose.override.yml compose.override.yaml \
    .env .env.local config.yml config.local.yml config/certs/fixture.pem \
    docs-internal/fixture.md static/avatars/fixture.png .work/fixture.log \
    frontend/public/.env.local frontend/public/config.local.yml \
    scripts/ci/docker-compose.override.yaml scripts/backup/config.yml
  do
    mkdir -p "$context/$(dirname "$path")"
    printf 'synthetic private build input\n' >"$context/$path"
  done
  docker build --quiet --output "type=local,dest=$exported" --file - "$context" <<'DOCKERFILE'
FROM scratch
COPY . /context/
DOCKERFILE
  [ -f "$exported/context/package.json" ]
  [ -f "$exported/context/frontend/public/icon.png" ]
  [ -f "$exported/context/migrations/001_initial.sql" ]
  [ -f "$exported/context/scripts/backup/cli.cjs" ]
  if grep -R -l 'synthetic private build input' "$exported/context"; then
    echo 'Private fixture escaped .dockerignore' >&2
    exit 1
  fi
  echo 'SMOKE_CONTEXT_PASS: allowlisted inputs present, local markers excluded'
}
if [ -z "$SMOKE_BASE_PATH" ]; then check_context; fi

make_cert() {
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -sha256 -subj "/CN=$2" \
    -addext "subjectAltName=$3" -keyout "$SMOKE_RUN_DIR/tls/$1.key" \
    -out "$SMOKE_RUN_DIR/tls/$1.crt" >/dev/null 2>&1
}
make_cert proxy 127.0.0.1 IP:127.0.0.1
make_cert upstream upstream DNS:upstream
cp "$SMOKE_RUN_DIR/tls/upstream.crt" "$SMOKE_RUN_DIR/config/certs/"
SMOKE_PROXY_SPKI=$(openssl x509 -in "$SMOKE_RUN_DIR/tls/proxy.crt" -noout -pubkey |
  openssl pkey -pubin -outform DER | openssl dgst -sha256 -binary | openssl base64 -A)
export SMOKE_PROXY_SPKI

stack_started=1
compose up --detach --wait --wait-timeout 60 db proxy upstream
SMOKE_ORIGIN="https://$(compose port proxy 443)"
export SMOKE_ORIGIN
proxy_subnet=$(docker network inspect "${project}_default" --format '{{(index .IPAM.Config 0).Subnet}}')
upstream_ip=$(docker inspect "$(compose ps -q upstream)" \
  --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')

make_config() {
  docker run --rm --network none --entrypoint node -i "$IMAGE_SMOKE_IMAGE" - \
    config "$SMOKE_BASE_PATH" "$SMOKE_ORIGIN" "$proxy_subnet" "$@" < scripts/ci/smoke-fixture.cjs
}
make_config "$upstream_ip" >"$SMOKE_RUN_DIR/config/config.yml"
make_config >"$SMOKE_RUN_DIR/config/disabled.yml"

compose up --detach --wait --wait-timeout 60 ohmyretro
[ -z "$(compose --profile ai ps --all --quiet ai-worker)" ]

assert_image() {
  [ "$(docker inspect "$(compose --profile ai ps -q "$1")" --format '{{.Image}}')" = "$IMAGE_SMOKE_IMAGE" ]
}
assert_image ohmyretro
compose exec -T ohmyretro node < scripts/ci/image-probe.cjs
compose exec -T ohmyretro node - actor < scripts/ci/smoke-fixture.cjs > "$SMOKE_RUN_DIR/session.json"

run_browser() {
  if [ -n "${IMAGE_SMOKE_BROWSER_IMAGE:-}" ]; then
    docker run --rm --network host --shm-size 256m --entrypoint node \
      -e SMOKE_ORIGIN -e SMOKE_BASE_PATH -e SMOKE_PROXY_SPKI \
      -e SMOKE_RUN_DIR=/smoke-run -e SMOKE_ARTIFACTS=/smoke-artifacts \
      -e PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="${PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH:-/usr/bin/chromium}" \
      --mount "type=bind,source=$SMOKE_RUN_DIR,target=/smoke-run" \
      --mount "type=bind,source=$SMOKE_ARTIFACTS,target=/smoke-artifacts" \
      --mount "type=bind,source=$PWD/scripts/ci/smoke-browser.cjs,target=/smoke-run/smoke-browser.cjs,readonly" \
      -e "NODE_PATH=$(docker image inspect "$IMAGE_SMOKE_BROWSER_IMAGE" --format '{{.Config.WorkingDir}}')/node_modules" \
      "$IMAGE_SMOKE_BROWSER_IMAGE" /smoke-run/smoke-browser.cjs "$1"
  else
    node scripts/ci/smoke-browser.cjs "$1"
  fi
}
run_browser before
board_id=$(docker run --rm --network none --entrypoint node -i "$IMAGE_SMOKE_IMAGE" \
  -e 'process.stdin.on("data", chunk => data += chunk).on("end", () => console.log(JSON.parse(data).boardId)); let data = "";' \
  < "$SMOKE_RUN_DIR/state.json")
compose exec -T ohmyretro node - close "$board_id" < scripts/ci/smoke-fixture.cjs
archive=$(compose exec -T ohmyretro backup image-smoke.tar.gz --non-interactive)
[ "$archive" = image-smoke.tar.gz ]

previous_app=$(compose ps -q ohmyretro)
compose up --detach --force-recreate --no-deps --wait --wait-timeout 60 ohmyretro
[ "$(compose ps -q ohmyretro)" != "$previous_app" ]
assert_image ohmyretro
compose exec -T ohmyretro node < scripts/ci/image-probe.cjs
compose exec -T ohmyretro inspect "$archive" --non-interactive
compose --profile ai up --detach --wait --wait-timeout 60 ai-worker
assert_image ai-worker
run_browser after
[ "$(compose logs --no-color upstream | grep -c 'SMOKE_UPSTREAM_GENERATION')" -eq 1 ]
printf 'RELEASE_IMAGE_SMOKE_PASS mount=%s image=%s\n' "${SMOKE_BASE_PATH:-/}" "$IMAGE_SMOKE_IMAGE"
