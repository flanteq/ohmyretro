#!/bin/sh
set -eu

: "${DATABASE_URL:?DATABASE_URL must be set}"

for migration in migrations/*.sql; do
  printf 'Applying %s\n' "$migration"
  psql --no-psqlrc --set=ON_ERROR_STOP=1 --single-transaction "$DATABASE_URL" --file="$migration"
done
