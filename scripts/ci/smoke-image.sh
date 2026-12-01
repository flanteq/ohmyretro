#!/bin/sh
set -eu
: "${RELEASE_IMAGE:?Set RELEASE_IMAGE to the built local image}"
# Optional harness argument is written into YAML; the application still reads
# only /config/config.yml, never an environment base-path override.
base_path="${1-}"
run="ohmyretro-image-check-${GITHUB_RUN_ID:-local}-$$"
network="$run-net"
db="$run-db"
app="$run-app"
configdir="${TMPDIR:-$(pwd)/.work}/$run-config"
mkdir -p "$configdir/certs"
chmod 700 "$configdir" "$configdir/certs"
cleanup() {
  result=$?
  if [ "$result" -ne 0 ]; then docker logs "$app" 2>&1 || true; fi
  docker rm -f -v "$app" "$db" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  rm -rf -- "$configdir"
  exit "$result"
}
trap cleanup EXIT
docker image inspect "$RELEASE_IMAGE" --format '{{.Os}}/{{.Architecture}}' | grep -qx 'linux/amd64'
# Optional test-harness subnet for hosts with exhausted automatic Docker pools.
# This is not application configuration; the operator checks host-route overlap.
if [ -n "${IMAGE_SMOKE_SUBNET:-}" ]; then
  docker network create --internal --subnet "$IMAGE_SMOKE_SUBNET" "$network" >/dev/null
else
  docker network create --internal "$network" >/dev/null
fi
# Disposable tmpfs: no host data, anonymous PG volume or production connection.
docker run -d --name "$db" --network "$network" --network-alias db \
  --tmpfs /var/lib/postgresql/data:rw --env POSTGRES_HOST_AUTH_METHOD=trust \
  --env POSTGRES_DB=retro_image_test postgres:16 >/dev/null
i=0
until docker exec "$db" pg_isready -U postgres >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -lt 60 ] || exit 1; sleep 1
done
# Generate a synthetic YAML-compatible JSON config outside the build context.
docker run --rm --network none --entrypoint node \
  --volume "$configdir:/config" "$RELEASE_IMAGE" -e '
const fs=require("fs");fs.writeFileSync("/config/config.yml",JSON.stringify({
version:1,app:{publicOrigins:["https://retro.example.invalid"],basePath:process.argv[1]},
database:{host:"db",port:5432,name:"retro_image_test",user:"postgres",password:""},
auth:{jwtSecret:"isolated-image-smoke-not-a-production-secret"}
}),{mode:0o600,flag:"wx"});' "$base_path"
docker run -d --name "$app" --network "$network" \
  --mount "type=bind,source=$configdir,target=/config,readonly" \
  --env NODE_ENV=production "$RELEASE_IMAGE" >/dev/null
wait_ready() {
  i=0
  until docker exec "$app" node -e 'const c=require("/app/scripts/app-config.cjs").loadConfig();fetch("http://127.0.0.1:3000"+c.app.basePath+"/api/health/ready").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' >/dev/null 2>&1; do
    i=$((i + 1)); [ "$i" -lt 60 ] || return 1; sleep 1
  done
}
wait_ready
docker exec -i "$app" node < scripts/ci/image-probe.cjs
docker restart "$app" >/dev/null
wait_ready
docker exec -i "$app" node < scripts/ci/image-probe.cjs
