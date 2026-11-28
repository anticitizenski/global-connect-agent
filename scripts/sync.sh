#!/usr/bin/env bash
# One safe sync pass with the team repo. Run it every 5 minutes (launchd, cron, or scripts/sync-loop.sh).
#
# What it does, in order:
#   1. fetch origin;
#   2. if nothing is running here and our changes pass `npm test`, commit them;
#   3. if teammates pushed, rebase onto their commits (only with a clean tree and nothing running);
#   4. push our commits.
# What it never does: force-push, reset, touch files while a builder or the agent is working,
# commit when tests fail, or keep going after a conflict (it stops and waits for a human).
#
# "Running" means: a `codex exec -C <this repo>` process, or any `.runs/*.busy` marker file.
# Long jobs (the hourly agent, a builder) should create `.runs/<name>.busy` and delete it when done.
#
# Events are appended to .runs/sync-events.log (one line each):
#   COMMITTED, PULLED, PUSHED, INCOMING_WAITING, LOCAL_TESTS_FAIL, TESTS_FAIL_AFTER_PULL,
#   CONFLICT, FETCH_FAILED, PUSH_FAILED.
# Pause: touch .runs/sync-paused. After a CONFLICT: fix it, then rm .runs/sync-blocked.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 0
export PATH="/usr/local/bin:/opt/homebrew/bin:$HOME/.local/gh-cli/bin:/usr/bin:/bin:$PATH"
mkdir -p .runs
EV=.runs/sync-events.log
ts() { date '+%Y-%m-%d %H:%M:%S'; }
say() { echo "$(ts) $*" >> "$EV"; }

# one pass at a time; a lock older than 10 minutes is stale
LOCK=.runs/sync.lock
if ! mkdir "$LOCK" 2>/dev/null; then
  if [ -n "$(find "$LOCK" -maxdepth 0 -mmin +10 2>/dev/null)" ]; then rmdir "$LOCK" 2>/dev/null; mkdir "$LOCK" 2>/dev/null || exit 0
  else exit 0; fi
fi
trap 'rmdir "$LOCK" 2>/dev/null' EXIT

[ -f .runs/sync-paused ] && exit 0
[ -f .runs/sync-blocked ] && exit 0
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 0
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
[ "$BRANCH" = "HEAD" ] && { say "DETACHED_HEAD skipping"; exit 0; }
# never run in the middle of a rebase/merge someone started by hand
[ -d .git/rebase-merge ] || [ -d .git/rebase-apply ] || [ -f .git/MERGE_HEAD ] && exit 0

BUSY=""
for f in .runs/*.busy; do [ -e "$f" ] && BUSY="$(basename "$f" .busy)" && break; done
pgrep -f "codex exec -C $ROOT" >/dev/null 2>&1 && BUSY="codex-builder"

# shapes of real keys (test placeholders like 'sk-test' are too short to match)
SECRET_RE='sk-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{30,}|gh[pous]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|BEGIN [A-Z ]*PRIVATE KEY'
run_tests() { npm test --silent >/dev/null 2>.runs/sync-test.err; }

if ! git fetch -q origin 2>>.runs/sync-git.err; then say "FETCH_FAILED"; exit 0; fi
git rev-parse -q --verify "origin/$BRANCH" >/dev/null || { say "NO_REMOTE_BRANCH $BRANCH"; exit 0; }

# 1) commit our work: only when idle and tests pass
DIRTY=$(git status --porcelain | wc -l | tr -d ' ')
if [ "$DIRTY" -gt 0 ] && [ -z "$BUSY" ]; then
  if run_tests; then
    rm -f .runs/sync-last-testfail
    FILES="$(git status --porcelain | awk '{print $NF}' | head -6 | tr '\n' ' ')"
    git add -A
    # never let a key or token into git history
    if git diff --cached -U0 | grep -E '^\+' | grep -qE "$SECRET_RE"; then
      git reset -q
      say "SECRET_BLOCKED a key or token was in the changes; nothing committed. Put keys only in .env"
      exit 0
    fi
    MSG="sync($(hostname -s 2>/dev/null || echo host)): ${FILES}"
    [ -n "${SYNC_COMMIT_TRAILER:-}" ] && MSG="${MSG}"$'\n\n'"${SYNC_COMMIT_TRAILER}"
    git commit -q -m "$MSG" && say "COMMITTED $(git rev-parse --short HEAD) ${FILES}"
  else
    # say it once per failing streak, not every 5 minutes
    if [ ! -f .runs/sync-last-testfail ]; then
      say "LOCAL_TESTS_FAIL not committing (${DIRTY} changed files; see .runs/sync-test.err)"
      touch .runs/sync-last-testfail
    fi
  fi
fi

# 2) teammates' commits
INCOMING=$(git rev-list --count "HEAD..origin/$BRANCH")
LAST_FILE=.runs/sync-last-incoming
if [ "$INCOMING" -gt 0 ]; then
  LIST="$(git log --format='%h %an: %s' "HEAD..origin/$BRANCH" | head -8 | tr '\n' ';')"
  if [ -n "$BUSY" ] || [ -n "$(git status --porcelain)" ]; then
    WHY="${BUSY:-uncommitted local changes}"
    if [ "$(cat "$LAST_FILE" 2>/dev/null)" != "$INCOMING" ]; then
      say "INCOMING_WAITING ${INCOMING} commits (waiting: ${WHY}) ${LIST}"
      echo "$INCOMING" > "$LAST_FILE"
    fi
  else
    OLD="$(git rev-parse --short HEAD)"
    if git pull -q --rebase origin "$BRANCH" 2>>.runs/sync-git.err; then
      rm -f "$LAST_FILE"
      say "PULLED ${OLD}..$(git rev-parse --short HEAD) ${LIST}"
      if git diff "${OLD}..HEAD" | grep -E '^\+' | grep -qE "$SECRET_RE"; then
        say "SECRET_INCOMING a pulled commit contains a key or token: rotate it and move it to .env"
      fi
      run_tests || say "TESTS_FAIL_AFTER_PULL see .runs/sync-test.err"
    else
      git rebase --abort 2>/dev/null
      touch .runs/sync-blocked
      say "CONFLICT pulling ${INCOMING} commits; sync stopped until a human fixes it and removes .runs/sync-blocked"
      exit 0
    fi
  fi
fi

# 3) push ours (only when we are not behind)
AHEAD=$(git rev-list --count "origin/$BRANCH..HEAD")
BEHIND=$(git rev-list --count "HEAD..origin/$BRANCH")
if [ "$AHEAD" -gt 0 ] && [ "$BEHIND" -eq 0 ]; then
  if git push -q origin "$BRANCH" 2>>.runs/sync-git.err; then say "PUSHED ${AHEAD} commits"
  else say "PUSH_FAILED see .runs/sync-git.err"; fi
fi
exit 0
