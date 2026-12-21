#!/usr/bin/env bash
# usage: bash run.sh <out.mp4>    (storyboard.json must be in ~/lessonvideo)
# RESUMABLE: one call works for ~4.4 min (BUDGET seconds; the sandbox stops a call at 5 min), then prints "CONTINUE" and exits with code 3. Run the exact same command again
# until it prints the REPORT line; audio, video segments and scene clips are cached, so nothing is done twice.
set -eo pipefail; cd ~/lessonvideo; OUT=${1:-lesson_part.mp4}; export MODELS=~/lessonvideo/models
S=$(date +%s); BUDGET=${BUDGET:-265}; export RUN_DEADLINE=$((S+BUDGET))
if [ -d ext ]; then python3 align.py || true; fi
SBH=$( { cat storyboard.json; if [ -d ext ]; then find ext -type f -printf '%p %s %T@\n' | sort; fi; } | sha1sum | cut -c1-12)   # a changed voice-over file re-renders
cont() { echo "CONTINUE: not finished yet (this is normal for a long part). Run the same command again: ${LV_CONTINUE_CMD:-bash ~/lessonvideo/run.sh $OUT}"; exit 3; }
fail() { echo "FAILED at: $1"; exit 1; }
OUTDIR=${LV_OUT:-/mnt/user-data/outputs}
# a 4x3 contact sheet (12 frames spread over the video, taken at the middle of each twelfth): text running off the board or an empty board
# shows up without watching the video
contact() {
  SHEET="${OUT%.mp4}_contact.jpg"
  D=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$OUT" 2>/dev/null || echo 0)
  if ffmpeg -loglevel error -y -ss "$(awk -v d="$D" 'BEGIN{printf "%.2f", d/24}')" -i "$OUT" -vf "fps=$(awk -v d="$D" 'BEGIN{printf "%.5f", (d>0?12/d:1)}'),scale=320:-2,tile=4x3:padding=2:margin=2" -frames:v 1 "$SHEET" 2>/dev/null; then
    [ -d "$OUTDIR" ] && [ -w "$OUTDIR" ] && cp -f "$SHEET" "$OUTDIR/$SHEET"
    echo "CONTACT: $SHEET (open it once to check the layout)"
  fi
  return 0
}
# YouTube mode: keep this part's storyboard and timeline (run.sh overwrites storyboard.json / timeline.json for every part); youtube.mjs reads storyboard_<i>.json + timeline_<i>.json
keep() {
  I=$(python3 -c "import json;print(json.load(open('storyboard.json'))['part']['i'])" 2>/dev/null) || return 0
  [ -n "$I" ] || return 0
  [ storyboard.json -ef "storyboard_$I.json" ] || cp -f storyboard.json "storyboard_$I.json"
  cp -f timeline.json "timeline_$I.json"; return 0
}
finish() {
  keep
  report
  if [ -d "$OUTDIR" ] && [ -w "$OUTDIR" ] && cp -f "$OUT" "$OUTDIR/$OUT"; then echo "OUTPUT: $OUTDIR/$OUT"; else echo "OUTPUT: ~/lessonvideo/$OUT"; fi
  contact
}
report() { echo "REPORT: $OUT $(ffprobe -v error -show_entries format=duration -of csv=p=0 $OUT)s in $(( $(date +%s) - S ))s (this call); renderer=$B; voice=$(python3 -c "import json;print(json.load(open('timeline.json'))['voice'])")"; }
B=$(grep -o '"backend":"[a-z]*"' storyboard.json | head -1 | cut -d'"' -f4); B=${B:-chromium}
if [ -f "$OUT" ] && [ "$(cat .done 2>/dev/null)" = "$SBH $OUT" ]; then echo "[run] already rendered"; finish; exit 0; fi
if [ "$B" = chromium ] && ! node layout.mjs | tail -1; then
  echo "[run] Chromium could not start -> using the Manim backend instead (one-time setup, ~2 min)"; B=manim
fi
if [ "$B" = manim ]; then
  BACKEND=manim bash setup.sh | grep -E "FAILED|manim" || true
  MP=~/mamba/envs/m/bin   # Manim lives in its own env; audio.py keeps using the system python3
  node prep_manim.mjs
  PYTHONPATH=. $MP/python layout_manim.py | tail -1
fi
rc=0; python3 audio.py > audio.log 2>&1 || rc=$?
grep -E "WARNING|^audio " audio.log | grep WARNING || true
[ $rc = 75 ] && { tail -1 audio.log; cont; }
[ $rc = 0 ] || { tail -20 audio.log; fail audio.py; }
if [ "$B" = manim ]; then
  mkdir -p clips
  RES=$(python3 -c "import json;v=json.load(open('storyboard.json'))['video'];print('%d,%d %d'%(v['w'],v['h'],v['fps']))"); WH=${RES% *}; FPS=${RES#* }
  for ID in $(python3 -c "import json;print(' '.join(s['id'] for s in json.load(open('timeline.json'))['scenes']))"); do
    KEY=$(python3 -c "import json,hashlib;sb=json.load(open('storyboard.json'));t=json.load(open('timeline.json'));print(hashlib.sha1(json.dumps([[s for s in sb['scenes'] if s['id']=='$ID'],[s for s in t['scenes'] if s['id']=='$ID'],sb['video']],sort_keys=True).encode()).hexdigest()[:16])")
    [ -f clips/$ID.mp4 ] && [ "$(cat clips/$ID.key 2>/dev/null)" = "$KEY" ] && { echo "scene $ID: cached"; continue; }
    [ $(date +%s) -gt $((RUN_DEADLINE-60)) ] && [ -n "$DONE_ONE" ] && cont
    CLIP=$(python3 -c "import json;print([s['clip'] for s in json.load(open('timeline.json'))['scenes'] if s['id']=='$ID'][0])")
    rm -rf mmedia
    SID=$ID PYTHONPATH=. $MP/manim -r $WH --fps $FPS --disable_caching --media_dir mmedia render_manim.py Sc -o $ID.mp4 > manim_$ID.log 2>&1 || { tail -15 manim_$ID.log; fail "manim scene $ID"; }
    F=$(find mmedia -name "$ID.mp4" | head -1)
    ffmpeg -loglevel error -y -i $F -vf tpad=stop_mode=clone:stop_duration=3 -t $CLIP -c:v libx264 -preset veryfast -crf 16 -pix_fmt yuv420p clips/_tmp_$ID.mp4 && mv clips/_tmp_$ID.mp4 clips/$ID.mp4 && echo $KEY > clips/$ID.key
    DONE_ONE=1; echo "scene $ID: $CLIP s"
  done
  TOT=$(python3 -c "import json;print(int(sum(s['clip'] for s in json.load(open('timeline.json'))['scenes'])))")
  [ $(date +%s) -gt $((RUN_DEADLINE-TOT*35/100)) ] && cont   # the final join needs ~0.35 x video length (1 CPU)
  node join.mjs "$OUT" | tail -1
else
  rc=0; node render.mjs "$OUT" > render.log 2>&1 || rc=$?
  grep -E '^\[bg\]|^\{"out"|^scene ' render.log || true
  [ $rc = 75 ] && cont
  [ $rc = 0 ] || { tail -20 render.log; fail render.mjs; }
fi
echo "$SBH $OUT" > .done
finish
