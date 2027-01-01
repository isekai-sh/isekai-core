#!/bin/sh
# Removes the waiting publish jobs from Redis, before the old version starts again. See
# docs/operations.md. Run it inside the redis container, with all app services stopped:
#   docker compose exec -T redis sh -s < scripts/ops/clear-jobs.sh              (only shows them)
#   docker compose exec -T redis sh -s -- --apply < scripts/ops/clear-jobs.sh
#
# No post is lost: the times are in the database, and the publisher makes a new job for every
# scheduled post within about 12 minutes after its time. With the old jobs, the old version would
# also publish posts that are not scheduled any more, because it does not check that.
#
# The connection comes from REDIS_HOST, REDIS_PORT and REDISCLI_AUTH. Logins and other jobs stay.
set -eu

apply=0
if [ $# -gt 0 ]; then
  [ "$*" = --apply ] || { echo 'Usage: clear-jobs.sh [--apply]' >&2; exit 2; }
  apply=1
fi

redis() {
  redis-cli -h "${REDIS_HOST:-127.0.0.1}" -p "${REDIS_PORT:-6379}" "$@" </dev/null
}

[ "$(redis ping)" = PONG ] || { echo 'clear-jobs: Redis does not answer' >&2; exit 1; }

# One connection is this one
others=$(($(redis client list | grep -c '^id=') - 1))
if [ "$others" -gt 0 ]; then
  echo "STOP: $others other connection(s) to Redis. Stop the backend, the publisher and the media worker first." >&2
  exit 1
fi

queue=bull:deviation-publisher
keys=$(redis --scan --pattern "$queue:*")
jobs=$(printf '%s\n' "$keys" | grep -c "^$queue:deviation-[^:]*$" || true)
echo "Publish jobs, also finished ones: $jobs"

if [ "$apply" = 0 ]; then
  echo 'Nothing was changed. Add --apply to remove them.'
  exit 0
fi
printf '%s\n' "$keys" | while IFS= read -r key; do
  [ -z "$key" ] || redis unlink "$key" >/dev/null
done
left=$(redis --scan --pattern "$queue:*" | grep -c . || true)
[ "$left" = 0 ] || { echo "STOP: $left key(s) are left" >&2; exit 1; }
echo 'Removed.'
