#!/usr/bin/env bash
# Run a throwaway graph clone as a project of its own, so a mutating eval can
# run without touching the live corpus.
#
# The sandbox is a project: a directory ($WS/kg-project) holding an
# aperas.config.json whose one mirror is the clone, with its own projectId, its
# own httpPort and its own runtimeDir. Every `aperas` call of this script starts
# from that directory (APERAS_CWD, set for that call only), so its service is the
# sandbox's, found by the project id, and never the live project's: the two
# services run side by side and neither meets the other's lock or port.
#
#   ./graph-sandbox.sh enter    reset clone to baseline, start the sandbox service
#   ./graph-sandbox.sh reset    reset clone + reload, between rounds
#   ./graph-sandbox.sh exit     stop the sandbox service, make sure the live one runs
#   ./graph-sandbox.sh where    print what the sandbox service is bound to
#
# Calls outside this script reach the live project, because the sandbox is only
# reached through APERAS_CWD. `exit` is still the way to end a round: it stops
# the sandbox service, which would otherwise idle until its own timeout.

set -euo pipefail

WS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLONE="$WS/kg-clone"
MONOREPO="$(cd "$WS/../../monorepo" && pwd)"
LIVE_KG="$(cd "$WS/../../AperasKG" && pwd -P)"
LIVE_PROJECT="$(cd "$WS/../.." && pwd)"   # Aperas/, which holds the live aperas.config.json
SANDBOX="$WS/kg-project"
BASELINE_TAG="eval-baseline"
SANDBOX_PORT=52981

# Runs the CLI from the monorepo, for the project in $CALLER (APERAS_CWD, for this call only).
CALLER="$SANDBOX"
aperas() { (cd "$MONOREPO" && APERAS_CWD="$CALLER" npm run --silent aperas -- "$@"); }

write_sandbox_project() {
  mkdir -p "$SANDBOX"
  cat > "$SANDBOX/aperas.config.json" <<EOF
{
  "projectId": "aperas-sandbox.prj",
  "name": "Aperas sandbox",
  "graphs": [{ "apeiron": "../kg-clone/Apeiron", "artifacts": "../kg-clone/artifacts" }],
  "httpPort": $SANDBOX_PORT,
  "runtimeDir": "$SANDBOX/run"
}
EOF
}

reset_clone() {
  git -C "$CLONE" reset --hard -q "$BASELINE_TAG"
  git -C "$CLONE" clean -qfd
  echo "clone reset to $BASELINE_TAG"
}

bind_sandbox() {
  write_sandbox_project
  CALLER="$SANDBOX"
  aperas service stop >/dev/null 2>&1 || true
  aperas service start 2>&1 | grep -E "Started|Failed"
  # Confirm rather than trust: a silent mis-bind is the one failure that
  # corrupts real data, so verify the bound path is the clone's.
  aperas service status 2>/dev/null | grep -q "$CLONE/Apeiron" || { echo "the sandbox service is not bound to the clone" >&2; exit 1; }
  echo "bound: SANDBOX (clone)"
}

case "${1:-}" in
  enter)
    [ -d "$CLONE/.git" ] || { echo "no clone at $CLONE — create it with: cp -a $LIVE_KG $CLONE && git -C $CLONE add -A && git -C $CLONE commit -m baseline && git -C $CLONE tag $BASELINE_TAG" >&2; exit 1; }
    reset_clone
    bind_sandbox
    ;;
  reset)
    reset_clone
    aperas reload -- --discard 2>&1 | grep -E "Reloaded|Failed"
    ;;
  exit)
    aperas service stop >/dev/null 2>&1 || true
    CALLER="$LIVE_PROJECT"
    aperas service start 2>&1 | grep -E "Started|Already running|Failed"
    echo "bound: LIVE corpus ($LIVE_KG)"
    ;;
  where)
    aperas service status 2>&1 | head -8 || true
    ;;
  *)
    sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \?//'
    exit 1
    ;;
esac
