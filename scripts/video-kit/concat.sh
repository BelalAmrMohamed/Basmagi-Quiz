#!/usr/bin/env bash
# usage: bash concat.sh [out.mp4] [N]   joins lesson_part_1.mp4 ... lesson_part_N.mp4 into one file, no re-encoding (N = number of parts of THIS lesson;
# without N every lesson_part_*.mp4 in the folder is joined, which includes leftovers of an earlier lesson)
set -eo pipefail; cd ~/lessonvideo; OUT=${1:-lesson_full.mp4}; NMAX=${2:-}; OUTDIR=${LV_OUT:-/mnt/user-data/outputs}
LIST=$(ls lesson_part_*.mp4 2>/dev/null | sed -E 's/^lesson_part_([0-9]+)\.mp4$/\1/' | grep -E '^[0-9]+$' | sort -n) || true
[ -z "$NMAX" ] || LIST=$(echo "$LIST" | awk -v n="$NMAX" '$1<=n')
[ -n "$LIST" ] || { echo "ERROR: no lesson_part_N.mp4 in ~/lessonvideo"; exit 1; }
[ -z "$NMAX" ] || MAXWANT=$NMAX
MAX=${MAXWANT:-$(echo "$LIST" | tail -1)}; MISSING=""
for i in $(seq 1 "$MAX"); do echo "$LIST" | grep -qx "$i" || MISSING="$MISSING $i"; done
[ -z "$MISSING" ] || { echo "ERROR: part(s)$MISSING not rendered yet (render them with run.sh lesson_part_N.mp4, then run this again)"; exit 1; }
for i in $LIST; do echo "file 'lesson_part_$i.mp4'"; done > concat.txt
ffmpeg -loglevel error -y -f concat -safe 0 -i concat.txt -c copy "tmp_$OUT" && mv "tmp_$OUT" "$OUT" || { echo "ERROR: ffmpeg could not join the parts"; exit 1; }
echo "JOINED: $(echo "$LIST" | wc -l) parts, $(ffprobe -v error -show_entries format=duration -of csv=p=0 "$OUT")s"
if [ -d "$OUTDIR" ] && [ -w "$OUTDIR" ] && cp -f "$OUT" "$OUTDIR/$OUT"; then echo "OUTPUT: $OUTDIR/$OUT"; else echo "OUTPUT: ~/lessonvideo/$OUT"; fi
