#!/usr/bin/env bash
# hot stepper — take everything offline
pkill -f "cloudflared tunnel" 2>/dev/null && echo "■ tunnel stopped"
pkill -f "uvicorn server.main" 2>/dev/null && echo "■ app server stopped"
acemusic service stop 2>/dev/null
echo "■ acemusic service stopped"
