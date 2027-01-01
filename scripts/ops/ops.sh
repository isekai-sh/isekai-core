#!/bin/sh
# Checks and repairs for the update to the 2027-01 release. See docs/operations.md.
#
# Run it inside the postgres container, which has all the tools it needs:
#   docker compose cp scripts/ops/. postgres:/tmp/ops
#   docker compose exec -T postgres sh /tmp/ops/ops.sh <command>
#
# The connection comes from PGHOST, PGPORT, PGUSER, PGPASSWORD and PGDATABASE. Without them it
# uses POSTGRES_USER and POSTGRES_DB of the container.
set -eu

usage() {
  cat >&2 <<'END'
Usage: ops.sh <command>

  pre-check                       Before the update: what is in the database. Changes nothing.
                                  The list for post-check goes to the standard output.
  compare <file> <file>           What changed between two lists of pre-check
  compare-workflows               Before the update: do runs with the same hash have the same
                                  workflow? Reads every copy, which takes long on a big table.
  post-check <file>               After the update: is everything in the list still there?
  convert-times <old> <new> [--apply]
                                  Move the typed times of automations to the new time zone
  cancel-runs [<id> ...]          Show the unfinished generation runs, or cancel these
  rollback [--times-in <zone>] [--hold-paused] [--apply]
                                  Back to the schema of the version before
  reapply [--apply]               After a rollback and a second update: put back what the old
                                  version could not keep
  restore <new-database> [<file>] Restore the dump on the standard input into a new database,
                                  and compare it with a list of pre-check

Without --apply nothing is changed: you see what would happen.
END
  exit 2
}

fail() {
  echo "ops: $*" >&2
  exit 1
}

here=$(cd "$(dirname "$0")" && pwd)
export PGUSER="${PGUSER:-${POSTGRES_USER:-postgres}}"
export PGDATABASE="${PGDATABASE:-${POSTGRES_DB:-$PGUSER}}"
export PGAPPNAME=isekai-ops
# The same text for the same value everywhere, and no endless wait for a lock
export PGOPTIONS='-c timezone=UTC -c datestyle=ISO,YMD -c extra_float_digits=1 -c search_path=public -c lock_timeout=15s -c client_min_messages=warning'

sql() {
  file=$1
  shift
  psql --no-psqlrc --quiet --set ON_ERROR_STOP=1 --set VERBOSITY=terse --pset footer=off \
    "$@" --file "$here/$file"
}

need_file() {
  [ -s "$1" ] || fail "there is no list in '$1'"
}

# A name that Postgres takes without quotes, so that it is the same everywhere
need_name() {
  case $1 in
    '' | [!a-z_]* | *[!a-z0-9_]*) fail "use only a-z, 0-9 and _ in the name of the new database" ;;
  esac
}

restore() {
  name=$1
  list=${2:-}
  need_name "$name"
  [ ! -t 0 ] || fail 'give the dump on the standard input: restore <new-database> < file.dump'
  if [ -n "$list" ]; then
    need_file "$list"
    # A full disk would stop the running database too
    size=$(sed -n '1s/.*"database_size": *\([0-9]*\).*/\1/p' "$list")
    if [ -n "$size" ] && [ -z "${PGHOST:-}" ] && [ -d "${PGDATA:-}" ]; then
      free=$(df -P -k "$PGDATA" | awk 'NR == 2 { print $4 }')
      [ "$free" -gt $((size / 1024 + 1048576)) ] ||
        fail "the disk has $((free / 1024)) MB left, the copy needs about $((size / 1048576)) MB and some room"
    fi
  fi

  # Fails if the name exists, so nothing below can touch a database that was there before
  createdb --maintenance-db=postgres --template=template0 "$name" ||
    fail "could not create '$name'. An existing database is never used: choose a new name"
  if ! pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname="$name"; then
    dropdb --maintenance-db=postgres "$name"
    fail "the dump could not be restored. The new database '$name' is removed again"
  fi
  psql --no-psqlrc --quiet --dbname="$name" --command=ANALYZE
  echo "Restored into the new database '$name'."
  [ -n "$list" ] || { echo 'Not compared: no list of pre-check was given.'; return; }

  copy=$(mktemp)
  trap 'rm -f "$copy"' EXIT
  PGDATABASE=$name sql pre-check.sql --tuples-only --no-align >"$copy" 2>/dev/null ||
    fail "the copy in '$name' does not pass the pre-check. Run it there to see why"
  OPS_FIRST=$list OPS_SECOND=$copy PGDATABASE=$name sql compare.sql --set strict=1
  echo "The copy is complete: every row is the same as in the list."
}

[ $# -gt 0 ] || usage
command=$1
shift

case $command in
  pre-check)
    [ $# -eq 0 ] || usage
    sql pre-check.sql --tuples-only --no-align
    ;;
  compare)
    [ $# -eq 2 ] || usage
    need_file "$1"
    need_file "$2"
    OPS_FIRST=$1 OPS_SECOND=$2 sql compare.sql --set strict=0
    ;;
  compare-workflows)
    [ $# -eq 0 ] || usage
    sql compare-workflows.sql
    ;;
  post-check)
    [ $# -eq 1 ] || usage
    need_file "$1"
    OPS_FIRST=$1 sql post-check.sql
    ;;
  convert-times)
    apply=0
    [ $# -ge 2 ] && [ $# -le 3 ] || usage
    if [ $# -eq 3 ]; then
      [ "$3" = --apply ] || usage
      apply=1
    fi
    sql convert-times.sql --set from_zone="$1" --set to_zone="$2" --set apply=$apply
    ;;
  cancel-runs)
    ids=
    for id in "$@"; do
      case $id in *[!A-Za-z0-9_-]* | -*) usage ;; esac
      ids="$ids${ids:+,}$id"
    done
    sql cancel-runs.sql --set ids="$ids"
    ;;
  rollback)
    apply=0 hold=0 zone=
    while [ $# -gt 0 ]; do
      case $1 in
        --apply) apply=1 ;;
        --hold-paused) hold=1 ;;
        --times-in)
          [ $# -ge 2 ] || usage
          zone=$2
          shift
          ;;
        *) usage ;;
      esac
      shift
    done
    sql rollback.sql --set server_zone="$zone" --set hold_paused=$hold --set apply=$apply
    ;;
  reapply)
    apply=0
    if [ $# -gt 0 ]; then
      [ "$*" = --apply ] || usage
      apply=1
    fi
    sql reapply.sql --set apply=$apply
    ;;
  restore)
    [ $# -ge 1 ] && [ $# -le 2 ] || usage
    restore "$@"
    ;;
  *) usage ;;
esac
