#!/bin/bash
# Retry one caption download every N seconds until it works; log when the 429s stop.
# ./probe.sh <videoId> <outdir> [everySec] [tries]
id=$1; out=$2; every=${3:-60}; tries=${4:-40}; mkdir -p "$out"
start=$(date +%s)
for i in $(seq 1 "$tries"); do
  r=$(yt-dlp --no-warnings --skip-download --write-subs --write-auto-subs --sub-langs en --sub-format json3 -o "$out/%(id)s.%(ext)s" "https://www.youtube.com/watch?v=$id" 2>&1)
  now=$(date +%s)
  if echo "$r" | grep -q "429"; then echo "$(date +%T) +$((now-start))s try $i: 429"; else echo "$(date +%T) +$((now-start))s try $i: ok"; ls "$out"; exit 0; fi
  sleep "$every"
done
echo "still blocked after $tries tries"
