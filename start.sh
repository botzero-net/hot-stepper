#!/usr/bin/env bash
# hot stepper — spin everything up: acemusic service, app server, tunnel
cd "$(dirname "$0")"

echo "▶ starting acemusic service…"
acemusic service start > /tmp/acemusic.log 2>&1 &
sleep 2

echo "▶ starting app server on http://127.0.0.1:8500 …"
nohup .venv/bin/uvicorn server.main:app --host 127.0.0.1 --port 8500 > /tmp/hotstepper.log 2>&1 &

echo "▶ starting cloudflare tunnel…"
setsid nohup ~/.local/bin/cloudflared tunnel --url http://127.0.0.1:8500 --no-autoupdate > /tmp/cloudflared.log 2>&1 < /dev/null &

sleep 6
URL=$(grep -oE "https://[a-z0-9-]+\.trycloudflare\.com" /tmp/cloudflared.log | head -1)
echo ""
echo "  local:  http://127.0.0.1:8500"
[ -n "$URL" ] && echo "  public: $URL" || echo "  public: (tunnel still negotiating — check /tmp/cloudflared.log)"
echo ""
echo "note: first generation takes a few minutes while models load."
