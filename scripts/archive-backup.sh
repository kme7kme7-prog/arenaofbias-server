#!/usr/bin/env bash
# Install archive_job.py beside this launcher or in ARCHIVE_STATE_DIR.
# Set ARCHIVE_REMOTE (or write the SSH URL to the private state file "remote").
# Pin the verified remote main with ARCHIVE_BASE_COMMIT for the first run.
# Requires Linux, Python 3, Node 22+, Git with partial clone support and restic.
set -euo pipefail
umask 077
export PATH="/usr/local/bin:$PATH"
job="$(dirname -- "$0")/archive_job.py"
if [[ ! -f "$job" ]]; then
  job="${ARCHIVE_STATE_DIR:-/root/ops-guard/daily-archive}/archive_job.py"
fi

if ionice -c 3 nice -n 15 python3 -B "$job" "$@"; then
  exit 0
else
  code=$?
  logger -p user.err -t aob-archive "Daily archive failed (exit $code); see /root/archive-backup.log" || true
  exit "$code"
fi
