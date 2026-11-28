#!/usr/bin/env bash
# Get a sandbox key without the panel (its "Anahtar oluştur" button answers "Cross-site request refused").
#
# What it does:
#   1. asks for your panel e-mail and password (the password is not shown and is sent only to the
#      organizers' API over HTTPS; it is never written to disk and never appears in the process list);
#   2. signs in through POST /auth/login, which returns a session key (valid about 12 hours);
#   3. uses that key to create a lasting agent key through POST /auth/keys;
#   4. writes the agent key into .env as GC_API_KEY (falls back to the session key if step 3 fails).
# It prints only the first characters of the key.
#
# Run it yourself in a terminal:   bash scripts/gc-login.sh
set -euo pipefail
cd "$(dirname "$0")/.."
BASE="${GC_API_BASE_URL:-https://hackathon.girisimciler.co/api/v1}"
NAME="${1:-agent-$(hostname -s 2>/dev/null || echo mac)}"

read -r -p "Panel e-mail: " GC_EMAIL
read -r -s -p "Panel password (hidden): " GC_PASS; echo
export GC_EMAIL GC_PASS

# Find the first sandbox key anywhere in a JSON answer; print it, or nothing.
pick_key() { python3 -c '
import sys, json
def walk(o):
    if isinstance(o, str): return o if o.startswith("sbx_") else None
    if isinstance(o, dict): o = list(o.values())
    if isinstance(o, list):
        for v in o:
            k = walk(v)
            if k: return k
    return None
try: print(walk(json.load(sys.stdin)) or "", end="")
except Exception: pass'; }
err_code() { python3 -c '
import sys, json
try: e = json.load(sys.stdin).get("error", {}); print(e.get("code", "?"), "-", e.get("message", ""))
except Exception: print("unreadable answer")'; }

LOGIN="$(python3 -c 'import json, os; print(json.dumps({"email": os.environ["GC_EMAIL"], "password": os.environ["GC_PASS"]}))' \
  | curl -sS -m 30 -X POST "$BASE/auth/login" -H 'content-type: application/json' --data-binary @-)"
unset GC_PASS
SESSION_KEY="$(printf '%s' "$LOGIN" | pick_key)"
if [ -z "$SESSION_KEY" ]; then echo "Sign-in failed: $(printf '%s' "$LOGIN" | err_code)"; exit 1; fi
echo "Signed in."

CREATED="$(python3 -c 'import json, sys; print(json.dumps({"name": sys.argv[1]}))' "$NAME" \
  | curl -sS -m 30 -X POST "$BASE/auth/keys" -H "authorization: Bearer $SESSION_KEY" -H 'content-type: application/json' --data-binary @-)"
AGENT_KEY="$(printf '%s' "$CREATED" | pick_key)"
if [ -n "$AGENT_KEY" ]; then KEY="$AGENT_KEY"; KIND="agent key \"$NAME\""
else KEY="$SESSION_KEY"; KIND="session key (about 12 hours); agent key was refused: $(printf '%s' "$CREATED" | err_code)"; fi

touch .env
GC_KEY_VALUE="$KEY" python3 - <<'PY'
import os, re
key = os.environ["GC_KEY_VALUE"]
text = open(".env", encoding="utf-8").read()
line = "GC_API_KEY=" + key
text = re.sub(r"(?m)^GC_API_KEY=.*$", lambda m: line, text) if re.search(r"(?m)^GC_API_KEY=", text) else text.rstrip("\n") + "\n" + line + "\n"
if not re.search(r"(?m)^GC_API_BASE_URL=.+", text):
    text = re.sub(r"(?m)^GC_API_BASE_URL=.*$", "", text).rstrip("\n") + "\nGC_API_BASE_URL=https://hackathon.girisimciler.co/api/v1\n"
open(".env", "w", encoding="utf-8").write(text)
PY
echo "Saved to .env as GC_API_KEY: ${KEY:0:13}… ($KIND)"

ME="$(curl -sS -m 20 "$BASE/me" -H "authorization: Bearer $KEY" || true)"
printf '%s' "$ME" | python3 -c '
import sys, json
try:
    j = json.load(sys.stdin)
    if "error" in j: print("Check failed:", j["error"].get("code"))
    else: print("Key works. Team:", j.get("team_name") or j.get("team", {}).get("name") or "?", "| role:", j.get("role", "?"))
except Exception: print("Could not verify the key.")'
