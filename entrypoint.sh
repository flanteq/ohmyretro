#!/bin/sh
set -e

echo "Running migrations..."
pnpm run migrate

echo "Starting application..."
exec node dist/main.js
