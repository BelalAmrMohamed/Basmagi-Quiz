#!/usr/bin/env bash
# usage: bash run.sh <out.mp4>    (storyboard.json must be in ~/lessonvideo)
set -eo pipefail; cd ~/lessonvideo; OUT=${1:-lesson_part.mp4}; export MODELS=~/lessonvideo/models
S=$(date +%s)
B=$(grep -o '"backend":"[a-z]*"' storyboard.json | head -1 | cut -d'"' -f4); B=${B:-chromium}
if [ "$B" = chromium ] && ! node layout.mjs | tail -1; then
  echo "[run] Chromium could not start -> using the Manim backend instead (one-time setup, ~2 min)"; B=manim
fi
if [ "$B" = manim ]; then
  BACKEND=manim bash setup.sh | grep -E "FAILED|manim" || true
  MP=~/mamba/envs/m/bin   # Manim lives in its own env; audio.py keeps using the system python3
  node prep_manim.mjs
  PYTHONPATH=. $MP/python layout_manim.py | tail -1
fi
python3 audio.py > audio.log 2>&1 || { tail -20 audio.log; exit 1; }
grep -E "WARNING" audio.log || true
if [ "$B" = manim ]; then
  mkdir -p clips; rm -rf mmedia
  RES=$(python3 -c "import json;v=json.load(open('storyboard.json'))['video'];print('%d,%d %d'%(v['w'],v['h'],v['fps']))"); WH=${RES% *}; FPS=${RES#* }
  for ID in $(python3 -c "import json;print(' '.join(s['id'] for s in json.load(open('timeline.json'))['scenes']))"); do
    CLIP=$(python3 -c "import json;print([s['clip'] for s in json.load(open('timeline.json'))['scenes'] if s['id']=='$ID'][0])")
    SID=$ID PYTHONPATH=. $MP/manim -r $WH --fps $FPS --disable_caching --media_dir mmedia render_manim.py Sc -o $ID.mp4 > manim_$ID.log 2>&1 || { tail -15 manim_$ID.log; exit 1; }
    F=$(find mmedia -name "$ID.mp4" | head -1)
    ffmpeg -loglevel error -y -i $F -vf tpad=stop_mode=clone:stop_duration=3 -t $CLIP -c:v libx264 -preset veryfast -crf 16 -pix_fmt yuv420p clips/_tmp_$ID.mp4 && mv clips/_tmp_$ID.mp4 clips/$ID.mp4
    echo "scene $ID: $CLIP s"
  done
  node join.mjs "$OUT" | tail -1
else
  node render.mjs "$OUT" | grep -E '^\[bg\]|^\{"out"'
fi
echo "REPORT: $OUT $(ffprobe -v error -show_entries format=duration -of csv=p=0 $OUT)s in $(( $(date +%s) - S ))s; renderer=$B; voice=$(python3 -c "import json;print(json.load(open('timeline.json'))['voice'])")"
