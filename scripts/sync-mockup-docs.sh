#!/bin/zsh
# Copies the system's documents into mockup/docs/ for the frontend work (the mockup is developed from its own folder).
# The originals stay the source of truth: edit them, then run this again. mockup/docs/SYSTEM-FOR-FRONTEND-RU.md and
# mockup/docs/README.md are written by hand and are not touched.
ROOT="${0:A:h:h}"
cd "$ROOT" || exit 1
OUT=mockup/docs/system
mkdir -p "$OUT/evidence"
for f in HOW-IT-WORKS-RU ARCHITECTURE ONE-PAGER COMPLIANCE EXPLAINED-RU PITCH DEMO STATUS RUNBOOK; do cp "docs/$f.md" "$OUT/$f.md"; done
cp src/gc/minion/README.md "$OUT/MINION-README.md"
cp src/gc/minion/SIGNALS.md "$OUT/MINION-SIGNALS.md"
cp docs/case/03_CHALLENGE_PAGE.md "$OUT/CHALLENGE-PAGE.md"
for f in night-report minion-signals minion-calibration minion-what-matters minion-policy-comparison fuzz-report; do cp "docs/evidence/$f.md" "$OUT/evidence/$f.md"; done
# The numbers a screen may show, as data (read-only copies).
mkdir -p mockup/docs/data
cp src/gc/minion/weights.json src/gc/minion/lessons.json mockup/docs/data/
echo "copied $(ls "$OUT" "$OUT/evidence" | grep -c '\.md$') documents to $OUT at $(date '+%d.%m %H:%M') from $(git rev-parse --short HEAD)"
