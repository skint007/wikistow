#!/bin/bash
# Runs CI's Apple silicon jobs on a Mac of one's own when GitHub had no
# runner for them (docs/testing.md#a-mac-of-your-own). Each job gets a macOS
# VM made for it and deleted after it, which reaches the internet but not
# this Mac or its network.
#
#   mac-runner.sh prepare    make the VM each job's is cloned from, or make it again
#   mac-runner.sh install    wait for jobs and run them, one at a time, from login on
#   mac-runner.sh uninstall  stop that, and delete its VMs
#   mac-runner.sh waiting    name the run it would take a job of now, and start nothing
#
# It needs Apple silicon, `tart` and `gh` (signed in as an owner of the
# repository), and a copy of `softnet` that root owns in $SOFTNET_DIR.
#
# The repository is public, and a pull request may change the workflow, so
# what decides which jobs run here is here: only CI on a push to main, and a
# release of a `v*` tag, both of a commit on main (`approved`, below). GitHub
# matches a runner to a job by its label alone, which any workflow can ask for,
# so the VM asks once more which run its job is of, before any of the job runs,
# and halts at any but the one checked here (`job-started.sh`, below).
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
# How long a runner waits for its job, which may have been cancelled meanwhile.
IDLE_MINUTES=5
# Softnet lets a VM reach public addresses and this Mac's end of its network:
# that end too is refused, with every private and carrier (Tailscale) address.
BLOCKED=10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,100.64.0.0/10,169.254.0.0/16
export PATH=$SOFTNET_DIR:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
export TART_NO_AUTO_PRUNE=1

say() { echo "$(date '+%F %T') $*"; }
die() { say "$*" >&2; exit 1; }

# GitHub's answer, or none within half a minute: a request the Mac slept
# through would otherwise hold everything up.
api() { timeout 30 gh api "$@" 2>/dev/null; }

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
  trap 'drop_vm "$GOLDEN.new"; exit 1' TERM INT HUP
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
mkdir -p ~/actions-runner
cd ~/actions-runner
curl -fsSL --retry 5 -o runner.tar.gz \
  "https://github.com/actions/runner/releases/download/v$1/actions-runner-osx-arm64-$1.tar.gz"
echo "$2  runner.tar.gz" | shasum -a 256 -c -
tar xzf runner.tar.gz
rm runner.tar.gz
[ -x bin/Runner.Listener ] && [ -x run.sh ] || exit 1
# The runner starts this before a job's first step, with nothing of the
# workflow's own in its environment, and waits for it. It never returns to a
# job of another run: a failed one would still run its `if: always()` steps.
cat >job-started.sh <<'HOOK'
#!/bin/bash
# The runner starts it with `bash -e`: nothing that fails here may end it.
set +e
if [ -s "$HOME/approved-run" ] && [ "${GITHUB_RUN_ID:-}" = "$(<"$HOME/approved-run")" ]; then
  exit 0
fi
echo 'This runner is for another run.'
while :; do
  sudo -n /sbin/halt -q
  sleep 20
done
HOOK
chmod 755 job-started.sh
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
  # Whole from here on, whatever stops this: `settle` ends it, now or later.
  tart delete "$GOLDEN.ready" >/dev/null 2>&1
  tart rename "$GOLDEN.new" "$GOLDEN.ready" || die "couldn't keep the VM"
  alone settle || die "couldn't put the VM in place"
  say "ready, with runner $version"
}

# `settle` or `take`, one at a time: `prepare` runs beside the agent.
alone() { mkdir -p "$LOGS" && lockf -k -t 300 "$LOGS/golden.lock" /bin/bash "$0" "$1"; }

# Clones the VM for a job.
take() { settle && tart clone "$GOLDEN" "$JOB_VM"; }

# Puts a VM that `prepare` finished in place of the one before it.
settle() {
  if has local "$GOLDEN.ready"; then
    tart delete "$GOLDEN" >/dev/null 2>&1
    tart rename "$GOLDEN.ready" "$GOLDEN" || return 1
  fi
  has local "$GOLDEN"
}

# Whether the run `$1` may run here: CI on a push to main, or a release of a
# `v*` tag, of this repository and of a commit on main, so its workflow is
# main's own. The jobs of a workflow it calls have its ID too. Anything
# unclear, or no answer, is a no.
approved() {
  local run facts sha tag main
  run=$(api "repos/$REPO/actions/runs/$1") || return 1
  # The commit, and a release's tag.
  facts=$(jq -er --arg repo "$REPO" --arg id "$1" '
    select((.id | tostring) == $id and .event == "push"
      and .repository.full_name == $repo and .head_repository.full_name == $repo
      and (.head_sha | test("\\A[0-9a-f]{40}\\z")))
    | if .path == ".github/workflows/ci.yml" and .head_branch == "main" then .head_sha
      elif .path == ".github/workflows/release.yml"
        and (.head_branch | test("\\Av[0-9][0-9A-Za-z.-]*\\z")) then "\(.head_sha) \(.head_branch)"
      else empty end' <<<"$run") || return 1
  read -r sha tag <<<"$facts"
  if [ -n "$tag" ]; then
    [ "$(api "repos/$REPO/commits/refs/tags/$tag" --jq .sha)" = "$sha" ] || return 1
  fi
  main=$(api "repos/$REPO/git/ref/heads/main" --jq .object.sha) || return 1
  [[ $main =~ ^[0-9a-f]{40}$ ]] || return 1
  # From the commit, main is only ahead: nothing of the commit's is missing there.
  case $(api "repos/$REPO/compare/$sha...$main?per_page=1" --jq .status) in
    ahead | identical) ;;
    *) return 1 ;;
  esac
}

# The first run with a job waiting for this Mac that may run here: its ID, or
# nothing. A first try never asks for this Mac.
waiting() {
  local status run
  for status in queued in_progress; do
    api "repos/$REPO/actions/runs?event=push&status=$status&per_page=50" |
      jq -r '.workflow_runs[] | select(.run_attempt > 1) | .id'
  done | while read -r run; do
    api "repos/$REPO/actions/runs/$run/jobs?per_page=100" |
      jq -e --arg label "$LABEL-$run" \
        'any(.jobs[]; .status == "queued" and (.labels | index($label)))' >/dev/null &&
      approved "$run" &&
      echo "$run" && break
  done
}

# How the runner `$2` of the run `$1` stands: `waiting` for its job,
# `running` it, `over`, once GitHub ended the job or the run, or `unknown`.
standing() {
  local jobs state
  state=$(api "repos/$REPO/actions/runs/$1" --jq .status) || { echo unknown; return; }
  jobs=$(api "repos/$REPO/actions/runs/$1/jobs?per_page=100") || { echo unknown; return; }
  jq -r --arg name "$2" --arg state "$state" '
    [.jobs[] | select(.runner_name == $name) | .status] as $own
    | if ($own | length) > 0 then (if $own[0] == "completed" then "over" else "running" end)
      elif $state == "completed" then "over"
      else "waiting" end' <<<"$jobs"
}

# Runners of ours whose VM is gone, which GitHub wouldn't take away while it
# still counted their job as running.
sweep() {
  api "repos/$REPO/actions/runners?per_page=100" |
    jq -r --arg label "$LABEL-" '.runners[]
      | select(.status == "offline" and (.name | test("^mac-[0-9]+-[0-9]+$"))
          and any(.labels[]; .name | startswith($label))) | .id' |
    while read -r each; do
      api -X DELETE "repos/$REPO/actions/runners/$each" >/dev/null
    done
}

run_job() {
  local run=$1 free made name runner jit watch code began idle
  drop_vm "$JOB_VM"
  sweep
  free=$(df -g "$HOME" | awk 'NR == 2 { print $4 }')
  [ "$free" -ge "$MIN_FREE_GB" ] || { say "only $free GB free, not starting"; return 1; }
  [[ $(pmset -g batt) == *'AC Power'* ]] || { say 'on battery, not starting'; return 1; }
  alone take || return 1
  if ! start_vm "$JOB_VM"; then
    say "the VM didn't start"
    drop_vm "$JOB_VM"
    return 1
  fi
  # What its check before the job goes by, there before GitHub can give it one.
  if ! tart exec "$JOB_VM" /bin/bash -c \
    "printf %s '$run' >~/approved-run && [ -x ~/actions-runner/job-started.sh ]"; then
    drop_vm "$JOB_VM"
    return 1
  fi
  # A runner for one job, whose sign-in works once.
  name=mac-$run-$(date +%s)
  made=$(api -X POST "repos/$REPO/actions/runners/generate-jitconfig" \
    -f name="$name" -F runner_group_id=1 -f work_folder=_work \
    -f "labels[]=$LABEL-$run") || { drop_vm "$JOB_VM"; return 1; }
  runner=$(jq -r .runner.id <<<"$made")
  jit=$(jq -r .encoded_jit_config <<<"$made")
  say "run $run: started"
  tart exec -i "$JOB_VM" /bin/bash -lc \
    'read -r jit; cd ~/actions-runner || exit 1
     export ACTIONS_RUNNER_HOOK_JOB_STARTED=$PWD/job-started.sh
     exec ./run.sh --jitconfig "$jit"' \
    <<<"$jit" >>"$LOGS/jobs.log" 2>&1 &
  watch=$!
  # Until its job is over: by itself, or as GitHub has it, when what the job
  # left running keeps the VM busy. By the clock, which goes on in sleep.
  code="out of time"
  began=$(date +%s)
  idle=$began
  while :; do
    for _ in 1 2 3; do
      kill -0 "$watch" 2>/dev/null || { wait "$watch"; code=$?; break 2; }
      sleep 5
    done
    # Before asking GitHub anything: the Mac may have slept past it.
    [ $(($(date +%s) - began)) -lt $((JOB_MINUTES * 60)) ] || break
    case $(standing "$run" "$name") in
      over) sleep 15; code='ended by GitHub'; break ;;
      running) idle=$(date +%s) ;;
      # No job yet, or no word from GitHub.
      *)
        [ $(($(date +%s) - idle)) -lt $((IDLE_MINUTES * 60)) ] || { code='nothing heard'; break; }
        ;;
    esac
  done
  kill "$watch" 2>/dev/null
  drop_vm "$JOB_VM"
  # Gone by itself once it ran its job; left over if it never got one.
  api -X DELETE "repos/$REPO/actions/runners/$runner" >/dev/null
  say "run $run: over ($code)"
}

once() {
  local run
  run=$(waiting)
  [ -n "$run" ] || return 0
  run_job "$run"
}

serve() {
  # One only: another would take the VM from under the first's job.
  [ "${XPC_SERVICE_NAME:-}" = "$AGENT" ] || die 'launchd starts this: mac-runner.sh install'
  mkdir -p "$LOGS"
  trap 'drop_vm "$JOB_VM"; exit 0' TERM INT
  # Left by a restart mid-job.
  drop_vm "$JOB_VM"
  alone settle || die "no VM yet: mac-runner.sh prepare"
  say "waiting for $REPO's jobs"
  while :; do
    once || sleep 120
    sleep 30 &
    wait $!
  done
}

# Stops the agent, and waits until it has: it ends its VM first, and launchd
# refuses another of its name until then.
stop_agent() {
  launchctl bootout "gui/$(id -u)/$AGENT" 2>/dev/null
  for _ in $(seq 1 60); do
    launchctl print "gui/$(id -u)/$AGENT" >/dev/null 2>&1 || return 0
    sleep 1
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
  stop_agent
  launchctl bootstrap "gui/$(id -u)" "$plist" || die "launchd didn't take it"
  say "installed: $own"
}

uninstall() {
  stop_agent
  rm -f "$HOME/Library/LaunchAgents/$AGENT.plist" "$HOME/.local/libexec/mac-runner.sh"
  drop_vm "$JOB_VM"
  tart delete "$GOLDEN" 2>/dev/null
  tart delete "$GOLDEN.ready" 2>/dev/null
  tart delete "$GOLDEN.new" 2>/dev/null
  tart delete "$IMAGE" 2>/dev/null
  say "gone, but for tart, and softnet in $SOFTNET_DIR"
}

case "${1:-}" in
  prepare) prepare ;;
  serve) serve ;; # launchd's
  install) install_agent ;;
  uninstall) uninstall ;;
  waiting) waiting ;;
  settle | take) "$1" ;; # for itself, by `alone`
  *) sed -n '2,12p' "$0"; exit 2 ;;
esac
