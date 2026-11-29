#!/bin/zsh
# Copies the system's documents into mockup/docs/ for the frontend work (the mockup is developed from its own folder).
# The originals stay the source of truth: edit them, then run this again. mockup/docs/SYSTEM-FOR-FRONTEND-RU.md and
# mockup/docs/README.md are written by hand and are not touched.
ROOT="${0:A:h:h}"
cd "$ROOT" || exit 1
OUT=mockup/docs/system
mkdir -p "$OUT/evidence"
for f in HOW-IT-WORKS-RU ARCHITECTURE ONE-PAGER COMPLIANCE EXPLAINED-RU PITCH DEMO STATUS RUNBOOK; do cp "docs/$f.md" "$OUT/$f.md"; done
cp src/gc/kairos/README.md "$OUT/KAIROS-README.md"
cp src/gc/kairos/SIGNALS.md "$OUT/KAIROS-SIGNALS.md"
cp docs/case/03_CHALLENGE_PAGE.md "$OUT/CHALLENGE-PAGE.md"
for f in night-report kairos-signals kairos-calibration kairos-what-matters kairos-policy-comparison fuzz-report; do cp "docs/evidence/$f.md" "$OUT/evidence/$f.md"; done
# The numbers a screen may show, as data (read-only copies).
mkdir -p mockup/docs/data
cp src/gc/kairos/weights.json src/gc/kairos/lessons.json mockup/docs/data/
echo "copied $(ls "$OUT" "$OUT/evidence" | grep -c '\.md$') documents to $OUT at $(date '+%d.%m %H:%M') from $(git rev-parse --short HEAD)"
