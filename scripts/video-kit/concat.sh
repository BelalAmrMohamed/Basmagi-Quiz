#!/usr/bin/env bash
# usage: bash concat.sh [out.mp4] [N]   joins lesson_part_1.mp4 ... lesson_part_N.mp4 into one file, no re-encoding (N = number of parts of THIS lesson;
# With intro.mp4 / outro.mp4 present (node brand.mjs, YouTube mode) they are put first / last.
# without N every lesson_part_*.mp4 in the folder is joined, which includes leftovers of an earlier lesson)
set -eo pipefail; cd ~/lessonvideo; OUT=${1:-lesson_full.mp4}; NMAX=${2:-}; OUTDIR=${LV_OUT:-/mnt/user-data/outputs}
LIST=$(ls lesson_part_*.mp4 2>/dev/null | sed -E 's/^lesson_part_([0-9]+)\.mp4$/\1/' | grep -E '^[0-9]+$' | sort -n) || true
[ -z "$NMAX" ] || LIST=$(echo "$LIST" | awk -v n="$NMAX" '$1<=n')
[ -n "$LIST" ] || { echo "ERROR: no lesson_part_N.mp4 in ~/lessonvideo"; exit 1; }
[ -z "$NMAX" ] || MAXWANT=$NMAX
MAX=${MAXWANT:-$(echo "$LIST" | tail -1)}; MISSING=""
for i in $(seq 1 "$MAX"); do echo "$LIST" | grep -qx "$i" || MISSING="$MISSING $i"; done
[ -z "$MISSING" ] || { echo "ERROR: part(s)$MISSING not rendered yet (render them with run.sh lesson_part_N.mp4, then run this again)"; exit 1; }
# YouTube mode: [intro.mp4] + parts + [outro.mp4] (made by brand.mjs). They are joined with -c copy too, so every clip must have exactly the same stream specs.
CLIPS=""; [ -f intro.mp4 ] && CLIPS="intro.mp4"; for i in $LIST; do CLIPS="$CLIPS lesson_part_$i.mp4"; done; [ -f outro.mp4 ] && CLIPS="$CLIPS outro.mp4"
spec() { ffprobe -v error -show_entries stream=codec_type,codec_name,width,height,r_frame_rate,pix_fmt,sample_rate,channels -of csv=p=0 "$1" 2>/dev/null | sort | tr '\n' ' '; }
if [ -f intro.mp4 ] || [ -f outro.mp4 ]; then
  REF=$(spec "lesson_part_$(echo "$LIST" | head -1).mp4")
  for f in $CLIPS; do
    [ "$(spec "$f")" = "$REF" ] || { echo "ERROR: $f does not match the parts (cannot join without re-encoding). parts: $REF | $f: $(spec "$f"). Run node brand.mjs again (or delete intro.mp4 / outro.mp4 to join the parts alone)"; exit 1; }
  done
fi
for f in $CLIPS; do echo "file '$f'"; done > concat.txt
ffmpeg -loglevel error -y -f concat -safe 0 -i concat.txt -c copy "tmp_$OUT" && mv "tmp_$OUT" "$OUT" || { echo "ERROR: ffmpeg could not join the parts"; exit 1; }
echo "JOINED: $(echo "$LIST" | wc -l) parts$([ -f intro.mp4 ] && echo " + intro")$([ -f outro.mp4 ] && echo " + outro"), $(ffprobe -v error -show_entries format=duration -of csv=p=0 "$OUT")s"
if [ -d "$OUTDIR" ] && [ -w "$OUTDIR" ] && cp -f "$OUT" "$OUTDIR/$OUT"; then echo "OUTPUT: $OUTDIR/$OUT"; else echo "OUTPUT: ~/lessonvideo/$OUT"; fi
