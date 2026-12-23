#!/bin/bash
# Runs CI's Apple silicon jobs on a Mac of one's own when GitHub had no
# runner for them (docs/testing.md#a-mac-of-your-own). Each job gets a macOS
# VM made for it and deleted after it, which reaches the internet but not
# this Mac or its network.
#
#   mac-runner.sh prepare    make the VM each job's is cloned from, or make it again
#   mac-runner.sh serve      wait for jobs and run them, one at a time (launchd)
#   mac-runner.sh once       run the job waiting now, if there is one
#   mac-runner.sh install    keep `serve` running at login
#   mac-runner.sh uninstall  stop it, and delete its VMs
#
# It needs Apple silicon, `tart` and `gh` (signed in as an owner of the
# repository), and a copy of `softnet` that root owns in $SOFTNET_DIR.
#
# The repository is public, and a pull request may change the workflow, so
# what decides which jobs run here is here: only a pull request's CI run from
# a branch of the repository itself. Each run's jobs ask for a label with the
# run's own ID, and a runner exists only for a run checked here, for one job.
set -uo pipefail

REPO=${MAC_RUNNER_REPO:-skint007/wikistow}
LABEL=${MAC_RUNNER_LABEL:-wikistow-mac}
IMAGE=${MAC_RUNNER_IMAGE:-ghcr.io/cirruslabs/macos-sequoia-base:latest}
SOFTNET_DIR=/usr/local/libexec/mac-runner
GOLDEN=mac-runner-golden
JOB_VM=mac-runner-job
AGENT=dev.wikistow.mac-runner
LOGS=$HOME/Library/Logs/mac-runner
MIN_FREE_GB=10
JOB_MINUTES=30
# Softnet lets a VM reach public addresses and this Mac's end of its network:
# that end too is refused, with every private and carrier (Tailscale) address.
BLOCKED=10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,100.64.0.0/10,169.254.0.0/16
export PATH=$SOFTNET_DIR:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
export TART_NO_AUTO_PRUNE=1

say() { echo "$(date '+%F %T') $*"; }
die() { say "$*" >&2; exit 1; }

has() { grep -qx -- "$2" <<<"$(tart list --quiet --source "$1")"; }

vm_pid=
start_vm() {
  # Never without the filter: Tart fails if softnet isn't root's or is missing.
  [ -u "$SOFTNET_DIR/softnet" ] || die "$SOFTNET_DIR/softnet isn't installed with root's rights"
  caffeinate -i tart run "$1" --no-graphics --no-audio --no-clipboard \
    --net-softnet --net-softnet-block="$BLOCKED" >>"$LOGS/vm.log" 2>&1 &
  vm_pid=$!
  for _ in $(seq 1 90); do
    tart exec "$1" true >/dev/null 2>&1 && return 0
    kill -0 "$vm_pid" 2>/dev/null || return 1
    sleep 2
  done
  return 1
}

drop_vm() {
  tart stop "$1" >/dev/null 2>&1
  [ -n "$vm_pid" ] && wait "$vm_pid" 2>/dev/null
  vm_pid=
  tart delete "$1" >/dev/null 2>&1
}

prepare() {
  mkdir -p "$LOGS"
  has oci "$IMAGE" || tart pull "$IMAGE" || die "couldn't pull $IMAGE"
  drop_vm "$GOLDEN.new"
  tart clone "$IMAGE" "$GOLDEN.new" || die "couldn't clone $IMAGE"
  tart set "$GOLDEN.new" --cpu 4 --memory 8192
  local release version sum
  release=$(gh api repos/actions/runner/releases/latest) || die "couldn't read the runner's release"
  version=$(jq -r '.tag_name | ltrimstr("v")' <<<"$release")
  sum=$(jq -r --arg name "actions-runner-osx-arm64-$version.tar.gz" \
    '.assets[] | select(.name == $name) | .digest | ltrimstr("sha256:")' <<<"$release")
  [ ${#sum} = 64 ] || die "the runner's release names no checksum"
  start_vm "$GOLDEN.new" || { drop_vm "$GOLDEN.new"; die "the VM didn't start"; }
  # Its names are looked up in public: this Mac's end of the network, which
  # DHCP names, is refused. Nobody signs in to it from outside.
  if ! tart exec -i "$GOLDEN.new" /bin/bash -s -- "$version" "$sum" <<'VM'
set -euo pipefail
sudo networksetup -listallnetworkservices | tail -n +2 | while read -r each; do
  sudo networksetup -setdnsservers "$each" 1.1.1.1 9.9.9.9
done
sudo launchctl disable system/com.openssh.sshd
mkdir -p ~/actions-runner && cd ~/actions-runner
curl -fsSL --retry 5 -o runner.tar.gz \
  "https://github.com/actions/runner/releases/download/v$1/actions-runner-osx-arm64-$1.tar.gz"
echo "$2  runner.tar.gz" | shasum -a 256 -c -
tar xzf runner.tar.gz && rm runner.tar.gz
lipo -info /bin/ls >/dev/null
sync
VM
  then
    drop_vm "$GOLDEN.new"
    die "couldn't set the VM up"
  fi
  tart stop "$GOLDEN.new"
  wait "$vm_pid" 2>/dev/null
  vm_pid=
  tart delete "$GOLDEN" >/dev/null 2>&1
  tart rename "$GOLDEN.new" "$GOLDEN" || die "couldn't keep the VM"
  say "ready, with runner $version"
}

# The first run with a job waiting for this Mac: its ID, or nothing.
waiting() {
  local status run
  for status in queued in_progress; do
    gh api "repos/$REPO/actions/runs?event=pull_request&status=$status&per_page=50" 2>/dev/null |
      jq -r --arg repo "$REPO" '.workflow_runs[]
        | select(.head_repository.full_name == $repo and .path == ".github/workflows/ci.yml"
            and .run_attempt > 1) | .id'
  done | while read -r run; do
    gh api "repos/$REPO/actions/runs/$run/jobs?per_page=100" 2>/dev/null |
      jq -e --arg label "$LABEL-$run" \
        'any(.jobs[]; .status == "queued" and (.labels | index($label)))' >/dev/null &&
      echo "$run" && break
  done
}

run_job() {
  local run=$1 free made runner jit watch code
  free=$(df -g "$HOME" | awk 'NR == 2 { print $4 }')
  [ "$free" -ge "$MIN_FREE_GB" ] || { say "only $free GB free, not starting"; return 1; }
  [[ $(pmset -g batt) == *'AC Power'* ]] || { say 'on battery, not starting'; return 1; }
  drop_vm "$JOB_VM"
  tart clone "$GOLDEN" "$JOB_VM" || return 1
  if ! start_vm "$JOB_VM"; then
    say "the VM didn't start"
    drop_vm "$JOB_VM"
    return 1
  fi
  # A runner for one job of this run, whose sign-in works once.
  made=$(gh api -X POST "repos/$REPO/actions/runners/generate-jitconfig" \
    -f name="mac-$run-$(date +%s)" -F runner_group_id=1 -f work_folder=_work \
    -f "labels[]=$LABEL-$run") || { drop_vm "$JOB_VM"; return 1; }
  runner=$(jq -r .runner.id <<<"$made")
  jit=$(jq -r .encoded_jit_config <<<"$made")
  say "run $run: started"
  tart exec -i "$JOB_VM" /bin/bash -lc \
    'read -r jit; cd ~/actions-runner && exec ./run.sh --jitconfig "$jit"' \
    <<<"$jit" >>"$LOGS/jobs.log" 2>&1 &
  watch=$!
  code="out of time"
  for _ in $(seq 1 $((JOB_MINUTES * 12))); do
    kill -0 "$watch" 2>/dev/null || { wait "$watch"; code=$?; break; }
    sleep 5
  done
  kill "$watch" 2>/dev/null
  drop_vm "$JOB_VM"
  # Gone by itself once it ran its job; left over if it never got one.
  gh api -X DELETE "repos/$REPO/actions/runners/$runner" >/dev/null 2>&1
  say "run $run: over ($code)"
}

once() {
  local run
  run=$(waiting)
  [ -n "$run" ] || return 0
  run_job "$run"
}

serve() {
  mkdir -p "$LOGS"
  trap 'drop_vm "$JOB_VM"; exit 0' TERM INT
  has local "$GOLDEN" || die "no VM yet: mac-runner.sh prepare"
  say "waiting for $REPO's jobs"
  while :; do
    once || sleep 120
    sleep 30 &
    wait $!
  done
}

install_agent() {
  local plist=$HOME/Library/LaunchAgents/$AGENT.plist own=$HOME/.local/libexec/mac-runner.sh
  mkdir -p "$LOGS" "$(dirname "$own")" "$(dirname "$plist")"
  # A copy of its own: a branch checked out here never changes what runs.
  cp "$0" "$own" && chmod 755 "$own"
  cat >"$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$AGENT</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$own</string><string>serve</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$LOGS/serve.log</string>
  <key>StandardErrorPath</key><string>$LOGS/serve.log</string>
</dict></plist>
PLIST
  launchctl bootout "gui/$(id -u)/$AGENT" 2>/dev/null
  launchctl bootstrap "gui/$(id -u)" "$plist" && say "installed: $own"
}

uninstall() {
  launchctl bootout "gui/$(id -u)/$AGENT" 2>/dev/null
  rm -f "$HOME/Library/LaunchAgents/$AGENT.plist" "$HOME/.local/libexec/mac-runner.sh"
  drop_vm "$JOB_VM"
  tart delete "$GOLDEN" 2>/dev/null
  tart delete "$IMAGE" 2>/dev/null
  say "gone, but for tart, and softnet in $SOFTNET_DIR"
}

case "${1:-}" in
  prepare) prepare ;;
  serve) serve ;;
  once) once ;;
  install) install_agent ;;
  uninstall) uninstall ;;
  *) sed -n '2,12p' "$0"; exit 2 ;;
esac
