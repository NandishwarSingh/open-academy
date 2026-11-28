#!/bin/bash
# Spike A5: transcribe work/lecture.* with whisper.cpp on the Mac's GPU (Metal)
# and time it. ./transcribe.sh <model.bin> <label>
# Writes work/<label>.json (segments) and work/<label>-words.json (one word per segment).
set -euo pipefail
cd "$(dirname "$0")/work"
model=$1; label=$2
[ -f lecture.wav ] || ffmpeg -loglevel error -i lecture.* -ar 16000 -ac 1 -c:a pcm_s16le lecture.wav
dur=$(ffprobe -v error -show_entries format=duration -of csv=p=0 lecture.wav)
t0=$(python3 -c 'import time; print(time.time())')
whisper-cli -m "$model" -f lecture.wav -l en -oj -of "$label" -np 2> "$label.log"
t1=$(python3 -c 'import time; print(time.time())')
# Word timestamps: one word per segment, split on words rather than tokens.
whisper-cli -m "$model" -f lecture.wav -l en -oj -ml 1 -sow -of "$label-words" -np 2>> "$label.log"
t2=$(python3 -c 'import time; print(time.time())')
grep -m1 -E "using Metal|GPU name|MTL0" "$label.log" || true
python3 -c "
d=$dur; a=$t1-$t0; b=$t2-$t1
print(f'audio {d:.0f} s | $label: {a:.1f} s, real-time factor {a/d:.3f} ({d/a:.1f}x faster than real time) | with word timestamps: {b:.1f} s, RTF {b/d:.3f}')"
