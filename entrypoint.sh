#!/bin/sh
set -eu

case "${1:-}" in
  backup|inspect)
    exec "$@"
    ;;
  restore)
    OHMYRETRO_BACKUP_STANDALONE=1 exec "$@"
    ;;
esac

# The Node entry point validates one config snapshot before migrations/startup.
exec node dist/main.js "$@"
