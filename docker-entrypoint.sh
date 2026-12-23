#!/bin/sh
# 9Router Pro container entrypoint.
#
# Memory cap: without --max-old-space-size V8 sizes its heap from host RAM
# and collects lazily, so on a big host the container RSS climbs to
# 2-3GB and stays there (peak retention, reported by Docker users).
# Cap the heap from the cgroup limit when one is set (55% of it, leaving
# room for buffers/native/SQLite), else default 512MB — the router idles
# at ~150-200MB RSS. Override with NINEROUTER_MAX_OLD_SPACE_MB, or set
# NODE_OPTIONS yourself and it is respected as-is.
mkdir -p "${DATA_DIR:-/app/data}" /app/data-home 2>/dev/null
chown -R node:node "${DATA_DIR:-/app/data}" /app/data-home 2>/dev/null

if [ -z "${NODE_OPTIONS:-}" ] || ! printf '%s' "$NODE_OPTIONS" | grep -q "max-old-space-size"; then
  HEAP_MB="${NINEROUTER_MAX_OLD_SPACE_MB:-}"
  if [ -z "$HEAP_MB" ]; then
    LIMIT=""
    if [ -r /sys/fs/cgroup/memory.max ]; then
      LIMIT=$(cat /sys/fs/cgroup/memory.max 2>/dev/null)
    elif [ -r /sys/fs/cgroup/memory/memory.limit_in_bytes ]; then
      LIMIT=$(cat /sys/fs/cgroup/memory/memory.limit_in_bytes 2>/dev/null)
    fi
    case "$LIMIT" in
      ''|max|*[!0-9]*) HEAP_MB=512 ;;
      *)
        # cgroup v1 "unlimited" is a huge sentinel; treat >64GB as unset.
        if [ "$LIMIT" -gt 68719476736 ]; then
          HEAP_MB=512
        else
          HEAP_MB=$((LIMIT * 55 / 100 / 1048576))
          [ "$HEAP_MB" -lt 256 ] && HEAP_MB=256
          [ "$HEAP_MB" -gt 1536 ] && HEAP_MB=1536
        fi
        ;;
    esac
  fi
  NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=${HEAP_MB} --max-semi-space-size=4"
  export NODE_OPTIONS
fi

# glibc arenas retain freed blocks per thread; 2 arenas + aggressive trim
# keeps RSS close to live heap instead of peak.
: "${MALLOC_ARENA_MAX:=2}"
: "${MALLOC_TRIM_THRESHOLD_:=131072}"
export MALLOC_ARENA_MAX MALLOC_TRIM_THRESHOLD_

exec gosu node "$@"
