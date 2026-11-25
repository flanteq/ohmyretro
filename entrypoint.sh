#!/bin/sh
set -eu

# The Node entry point validates one config snapshot before migrations/startup.
exec node dist/main.js "$@"
