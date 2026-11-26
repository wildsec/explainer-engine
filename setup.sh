#!/usr/bin/env bash
# One-time setup (idempotent): Node deps (puppeteer-core, three), Kokoro TTS (voice bm_george) in .venv + model files.
# Needs ffmpeg and Chromium (CHROME=/path/to/chrome to override). Everything is free and licensed for commercial use.
set -euo pipefail
cd "$(dirname "$0")"
command -v ffmpeg >/dev/null || { echo "need ffmpeg"; exit 1; }
[ -x "${CHROME:-/usr/bin/chromium}" ] || command -v chromium >/dev/null || { echo "need chromium (or set CHROME)"; exit 1; }
npm ci --no-fund --no-audit                        # exact versions from package-lock.json
[ -x .venv/bin/python ] || python3 -m venv .venv
.venv/bin/python -m pip install -q -r requirements.lock   # exact versions: a different phonemizer would move every word time
mkdir -p voices
KOKORO="https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"
for f in kokoro-v1.0.onnx voices-v1.0.bin; do
  [ -s "voices/$f" ] || curl -fL "$KOKORO/$f" -o "voices/$f"
done
sha256sum -c --quiet <<'SUMS' || { echo "Kokoro model files do not match the expected checksums"; exit 1; }
7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5  voices/kokoro-v1.0.onnx
bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d  voices/voices-v1.0.bin
SUMS
echo "ready. voice: kokoro bm_george · try: python3 engine/tts.py examples/last-programmers && node engine/render.mjs examples/last-programmers --stills"
