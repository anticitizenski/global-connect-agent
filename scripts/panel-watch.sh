#!/bin/zsh
# Waits for the organizers' web panel (the pages, not the API) to answer again, then looks at it once and exits.
# 29.11 from about 12:44 the panel pages answered HTTP 503 while the API worked. One GET every 30 s, nothing is written
# to the server. When the panel is back: its public page and scripts are saved to /tmp/gc-panel-back and searched for a
# submission form (teslim / submission / repo link), the open scenarios are scored once, and the script exits, so that
# the dispatcher wakes the chat that started it.   Log: .runs/night/panel-watch.log
ROOT="${0:A:h:h}"; cd "$ROOT" || exit 1
LOG=.runs/night/panel-watch.log; mkdir -p .runs/night
BASE=https://hackathon.girisimciler.co
say() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*" | tee -a "$LOG"; }
n=0
while true; do
  code=$(curl -s -o /dev/null -m 15 -w '%{http_code}' "$BASE/login")
  api=$(curl -s -o /dev/null -m 15 -w '%{http_code}' "$BASE/api/v1/openapi.json")
  n=$((n+1))
  if [ "$code" = "200" ]; then say "panel is BACK (login 200, api $api)"; break; fi
  [ $((n % 10)) = 1 ] && say "panel pages $code, api $api: waiting"
  [ "$api" != "200" ] && say "API answered $api"
  sleep 30
done
OUT=/tmp/gc-panel-back; rm -rf "$OUT"; mkdir -p "$OUT"
curl -s -m 20 -o "$OUT/login.html" "$BASE/login"
i=0
for f in $(grep -o -E '/_next/static/[^"]+\.js' "$OUT/login.html" | sort -u); do
  i=$((i+1)); enc=$(printf '%s' "$f" | sed 's/(/%28/g; s/)/%29/g')
  curl -s -m 20 -o "$OUT/c$i.js" "$BASE$enc"; sleep 0.5
done
say "saved $i scripts to $OUT"
hits=$(grep -o -h -i -E '.{0,80}(teslim|submission|submit your|repo_url|repository url|github\.com|demo_url|video_url).{0,100}' "$OUT"/*.js "$OUT/login.html" 2>/dev/null | head -20)
if [ -n "$hits" ]; then say "possible submission texts in the public scripts:"; echo "$hits" | tee -a "$LOG"; else say "no submission text in the public (not logged in) scripts"; fi
say "links in the public scripts: $(grep -o -h -E 'href:"/[a-zA-Z0-9/_-]+"' "$OUT"/*.js 2>/dev/null | sort -u | tr '\n' ' ')"
/opt/homebrew/bin/node scripts/evaluate-watch.js --once 2>&1 | tail -1 | tee -a "$LOG"
