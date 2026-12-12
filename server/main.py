"""Hot Stepper — a classic jukebox front-end for ACE Music V1 Flash.

Thin proxy around the local acemusic service (127.0.0.1:23765) that adds:
  - a jukebox-themed single-page UI (served from /static)
  - high-level cover / remix endpoints that chain the low-level API calls
  - SSE-free simple passthrough of the event stream
"""

from __future__ import annotations

import os
from pathlib import Path

import httpx
from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

ACE_HOST = os.environ.get("ACEMUSIC_HOST", "http://127.0.0.1:23765")
STATIC_DIR = Path(__file__).parent.parent / "static"

app = FastAPI(title="Hot Stepper", docs_url=None, redoc_url=None)
client = httpx.AsyncClient(base_url=ACE_HOST, timeout=httpx.Timeout(30.0, read=300.0))


# ---------- generic proxy ----------

async def proxy(request: Request, path: str) -> Response:
    url = f"/{path}"
    body = await request.body()
    headers = {
        k: v
        for k, v in request.headers.items()
        if k.lower() in ("content-type", "x-filename", "x-workspace")
    }
    try:
        upstream = await client.request(
            request.method,
            url,
            params=dict(request.query_params),
            content=body or None,
            headers=headers,
        )
    except httpx.ConnectError:
        return JSONResponse(
            {"error": "acemusic service is not running. Start it with: acemusic service start"},
            status_code=503,
        )
    content_type = upstream.headers.get("content-type", "application/octet-stream")
    return Response(
        content=upstream.content,
        status_code=upstream.status_code,
        media_type=content_type,
    )


@app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "DELETE", "PATCH"])
async def ace_proxy(request: Request, path: str) -> Response:
    return await proxy(request, f"api/{path}")


@app.get("/examples.json")
async def examples_proxy() -> Response:
    try:
        upstream = await client.get("/examples.json")
    except httpx.ConnectError:
        return JSONResponse({"error": "acemusic service not running"}, status_code=503)
    return Response(upstream.content, status_code=upstream.status_code, media_type="application/json")


# ---------- high-level jukebox endpoints ----------

import random
import re

CHORD_RE = re.compile(r'"[^"\n]{1,12}"')


def thin_score(abc: str, keep: float, seed: int = 0) -> str:
    """Thin an ABC score for looser covers.

    Chord symbols ("C", "Am7", …) pin the cover's harmony to the original.
    Keeping a fraction `keep` of them — deterministically, so a seed gives
    reproducible results — is a continuous lever between exact cover and
    free reinterpretation: the melody stays, the accompaniment gets freer.
    """
    if keep >= 1.0:
        return abc
    rng = random.Random(seed)

    def maybe_drop(match: re.Match) -> str:
        return match.group(0) if rng.random() < keep else ""

    return CHORD_RE.sub(maybe_drop, abc)


@app.post("/jukebox/cover")
async def make_cover(request: Request) -> JSONResponse:
    """Chain: fetch a song's score, then start a new song that follows it.

    Extra field `keep` (0..1, default 1): how much of the original harmony to
    keep. 1 = follow the score exactly, 0 = no score at all (free re-interpretation
    of caption+lyrics), values in between thin the score's chord symbols.
    """
    payload = await request.json()
    source_id = payload.pop("source_id")
    keep = float(payload.pop("keep", 1.0))
    keep = max(0.0, min(1.0, keep))
    if keep <= 0.0:
        # free reinterpretation: same caption/lyrics/duration, no score
        try:
            gen = await client.post("/api/sessions", json=payload)
        except httpx.ConnectError:
            return JSONResponse({"error": "acemusic service not running"}, status_code=503)
        return JSONResponse(gen.json(), status_code=gen.status_code)
    try:
        score_resp = await client.post(f"/api/sessions/{source_id}/score")
    except httpx.ConnectError:
        return JSONResponse({"error": "acemusic service not running"}, status_code=503)
    if score_resp.status_code != 200:
        return JSONResponse(score_resp.json(), status_code=score_resp.status_code)
    abc = score_resp.json().get("abc")
    if not abc:
        return JSONResponse({"error": "source song has no score"}, status_code=400)
    payload["score"] = thin_score(abc, keep, seed=int(payload.get("seed") or 0))
    try:
        gen = await client.post("/api/sessions", json=payload)
    except httpx.ConnectError:
        return JSONResponse({"error": "acemusic service not running"}, status_code=503)
    return JSONResponse(gen.json(), status_code=gen.status_code)


@app.get("/jukebox/health")
async def health() -> JSONResponse:
    try:
        info = await client.get("/api/info", timeout=3.0)
        return JSONResponse({"acemusic": "up", "info": info.json()})
    except Exception:
        return JSONResponse({"acemusic": "down"}, status_code=503)


# ---------- static frontend ----------

app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")
