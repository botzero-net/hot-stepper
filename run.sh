#!/usr/bin/env sh
# Hot Stepper launcher — starts acemusic (if needed) and the jukebox server.
set -e
cd "$(dirname "$0")"

if [ ! -d .venv ]; then
  python3 -m venv .venv
  .venv/bin/pip install -q -r requirements.txt
fi

# start the acemusic model service if it isn't up
if ! curl -s -m 2 http://127.0.0.1:23765/api/info >/dev/null 2>&1; then
  echo "starting acemusic service (first run downloads/loads models)…"
  acemusic service start || echo "hint: if models are missing, run: acemusic download"
fi

echo "Hot Stepper spinning at http://127.0.0.1:8500"
exec .venv/bin/uvicorn server.main:app --host 127.0.0.1 --port 8500
