#!/usr/bin/env bash
# usage: bash run_all.sh <N>   renders lesson_part_1.mp4 ... lesson_part_N.mp4 from storyboard_1.json ... storyboard_N.json, one after another, then joins
# them into lesson_full.mp4. RESUMABLE like run.sh: one call works ~4.4 min, then prints CONTINUE and exits with code 3; run the same command again.
set -u; cd ~/lessonvideo; N=${1:?usage: bash run_all.sh <number of parts>}
TOTAL=${BUDGET:-265}; T0=$(date +%s); export LV_CONTINUE_CMD="bash ~/lessonvideo/run_all.sh $N"
for i in $(seq 1 "$N"); do
  [ -f ".part_$i.ok" ] && [ -f "lesson_part_$i.mp4" ] && continue
  [ -f "storyboard_$i.json" ] || { echo "ERROR: storyboard_$i.json is missing (run the install block of create_lesson_video all_parts=true first)"; exit 1; }
  LEFT=$((TOTAL - ($(date +%s) - T0)))
  [ "$LEFT" -ge 45 ] || { echo "CONTINUE: part $i of $N is next. Run the same command again: $LV_CONTINUE_CMD"; exit 3; }
  cp -f "storyboard_$i.json" storyboard.json
  echo "=== part $i of $N ==="
  BUDGET=$LEFT bash run.sh "lesson_part_$i.mp4"; rc=$?
  [ "$rc" = 0 ] || exit "$rc"        # 3 = CONTINUE (already printed by run.sh), anything else = failure (already printed)
  touch ".part_$i.ok"
done
bash concat.sh lesson_full.mp4 "$N" && echo "ALL DONE: $N parts"
