#!/usr/bin/env bash
# usage: bash run.sh <out.mp4>    (storyboard.json must be in ~/lessonvideo)
set -e; cd ~/lessonvideo; OUT=${1:-lesson_part.mp4}; export MODELS=~/lessonvideo/models
S=$(date +%s)
node layout.mjs | tail -1
python3 audio.py | grep -E "WARNING" || true
node render.mjs "$OUT" | tail -1
echo "REPORT: $OUT $(ffprobe -v error -show_entries format=duration -of csv=p=0 $OUT)s in $(( $(date +%s) - S ))s; voice=$(python3 -c "import json;print(json.load(open('timeline.json'))['voice'])")"
