#!/bin/sh
set -eu
: "${RELEASE_IMAGE:?Set RELEASE_IMAGE to the built local image}"
run="ohmyretro-image-check-${GITHUB_RUN_ID:-local}-$$"
network="$run-net"
db="$run-db"
app="$run-app"
cleanup() {
  result=$?
  if [ "$result" -ne 0 ]; then docker logs "$app" 2>&1 || true; fi
  docker rm -f -v "$app" "$db" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  exit "$result"
}
trap cleanup EXIT
docker image inspect "$RELEASE_IMAGE" --format '{{.Os}}/{{.Architecture}}' | grep -qx 'linux/amd64'
docker network create --internal "$network" >/dev/null
# Disposable tmpfs: no host data, anonymous PG volume or production connection.
docker run -d --name "$db" --network "$network" --network-alias db \
  --tmpfs /var/lib/postgresql/data:rw --env POSTGRES_HOST_AUTH_METHOD=trust \
  --env POSTGRES_DB=retro_image_test postgres:16 >/dev/null
i=0
until docker exec "$db" pg_isready -U postgres >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -lt 60 ] || exit 1; sleep 1
done
docker run -d --name "$app" --network "$network" \
  --env DATABASE_URL=postgresql://postgres@db:5432/retro_image_test \
  --env JWT_SECRET=isolated-image-smoke-not-a-production-secret \
  --env NODE_ENV=production --env APP_PUBLIC_ORIGINS=https://retro.example.invalid \
  "$RELEASE_IMAGE" >/dev/null
wait_ready() {
  i=0
  until docker exec "$app" node -e 'fetch("http://127.0.0.1:3000/api/health/ready").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' >/dev/null 2>&1; do
    i=$((i + 1)); [ "$i" -lt 60 ] || return 1; sleep 1
  done
}
wait_ready
docker exec -i "$app" node < scripts/ci/image-probe.cjs
docker restart "$app" >/dev/null
wait_ready
docker exec -i "$app" node < scripts/ci/image-probe.cjs
