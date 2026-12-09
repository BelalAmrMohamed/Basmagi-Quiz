#!/usr/bin/env bash
# Do not conclude that something cannot be installed. Follow this recipe; a failed `pip install manim`
# or a missing browser is expected and has a fix below. Idempotent: a step is skipped if its marker exists.
set -u
W=~/lessonvideo; mkdir -p $W/.ok && cd $W
ok(){ [ -f .ok/$1 ]; }; done_(){ touch .ok/$1; echo "[setup] $1 ok"; }
echo "[setup] probe: node $(node -v 2>&1) | $(python3 -V 2>&1) | $(ffmpeg -version 2>&1 | head -1 | cut -c1-30)"
[ -n "$(ls /opt/pw-browsers/chromium-*/chrome-linux*/chrome 2>/dev/null | head -1)" ] && echo "[setup] preinstalled Chromium found" || echo "[setup] no preinstalled Chromium: will use @sparticuz/chromium"
if ! ok node; then
  [ -f package.json ] || npm init -y >/dev/null
  PK="katex@0.16.9 @fontsource/playpen-sans-arabic @fontsource/aref-ruqaa playwright-core"
  ls /opt/pw-browsers/chromium-*/chrome-linux*/chrome >/dev/null 2>&1 || PK="$PK @sparticuz/chromium"
  npm i --no-audit --no-fund $PK 2>&1 | tail -1 && mkdir -p fonts \
   && cp node_modules/@fontsource/playpen-sans-arabic/files/playpen-sans-arabic-{arabic,latin}-{400,600}-normal.woff2 fonts/ \
   && cp node_modules/@fontsource/aref-ruqaa/files/aref-ruqaa-{arabic,latin}-700-normal.woff2 fonts/ && done_ node
fi
if [ "${VOICE:-offline}" = "offline" ] && ! ok voice; then
  # NOTE: sherpa-onnx must be 1.12.40 (2.x fails with "Failed to convert text to token IDs")
  pip install --break-system-packages -q sherpa-onnx==1.12.40 soundfile numpy mishkal 2>&1 | tail -1
  mkdir -p models && cd models
  R=https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models
  for m in vits-piper-ar_JO-kareem-medium kokoro-en-v0_19; do
    [ -d $m ] || { curl -sL --retry 3 -o $m.tar.bz2 $R/$m.tar.bz2 && tar xjf $m.tar.bz2 && rm $m.tar.bz2; }
  done; cd ..
  [ -d models/kokoro-en-v0_19 ] && [ -d models/vits-piper-ar_JO-kareem-medium ] && done_ voice || echo "[setup] FAILED: voice models (is github.com reachable?)"
fi
# Manim backend only (backend="manim" in storyboard.json, or run.sh fell back because Chromium cannot start). ~2 min the first time.
BK=$(grep -o '"backend":"[a-z]*"' storyboard.json 2>/dev/null | head -1 | cut -d'"' -f4)
if [ "${BACKEND:-$BK}" = manim ] && ! ok manim; then
  npm i --no-audit --no-fund mathjax-full@3.2.2 @fontsource/cairo 2>&1 | tail -1
  pip install --break-system-packages -q fonttools brotli 2>&1 | tail -1
  python3 mkfont.py
  if [ ! -x ~/mamba/envs/m/bin/manim ]; then
    # `pip install manim` fails (manimpango build error): use micromamba. It may print "unknown MAMBA_EXE" - the env is still created.
    [ -x micromamba ] || { curl -sL --retry 3 -o micromamba https://github.com/mamba-org/micromamba-releases/releases/latest/download/micromamba-linux-64 && chmod +x micromamba; }
    MAMBA_ROOT_PREFIX=~/mamba ./micromamba create -y -n m -c conda-forge manim 2>&1 | tail -2
  fi
  [ -x ~/mamba/envs/m/bin/manim ] && [ -f Cairo-400.ttf ] && done_ manim || echo "[setup] FAILED: manim env (check ~/mamba/envs/m/bin/manim and that conda.anaconda.org is reachable)"
fi
echo "[setup] finished"
