#!/usr/bin/env bash
# Makes the Safari/iOS copies (.mov, HEVC with transparency) of Linko's clips.
# Safari cannot show WebM transparency, so each clip needs a .mov next to its .webm.
# Run on a Mac (it needs Apple's hardware encoder): brew install ffmpeg, then
#   bash scripts/linko-mov.sh
# It only converts clips that have no .mov yet. Afterwards add the new names to MOV
# in app/app/components/LinkoAssistant.tsx so Safari uses them.
set -euo pipefail
cd "$(dirname "$0")/../public/linko"
for webm in linko-*.webm; do
  mov="${webm%.webm}.mov"
  [ -f "$mov" ] && continue
  echo "→ $mov"
  # libvpx decodes the WebM alpha channel; videotoolbox writes HEVC with alpha that Safari plays.
  ffmpeg -v error -y -c:v libvpx -i "$webm" -c:v hevc_videotoolbox -allow_sw 1 -alpha_quality 0.75 -vtag hvc1 -pix_fmt bgra "$mov"
done
echo "Feito. Acrescente os nomes novos (sem 'linko-' nem '.mov') ao conjunto MOV em LinkoAssistant.tsx."
