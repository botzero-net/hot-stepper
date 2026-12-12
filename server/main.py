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


def _load_dotenv() -> None:
    """Tiny dotenv loader - no dependency. KEY=VALUE lines, no expansion."""
    env_file = Path(__file__).parent.parent / ".env"
    if not env_file.is_file():
        return
    for line in env_file.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, _, value = line.partition("=")
            os.environ.setdefault(key.strip(), value.strip().strip(chr(34)).strip(chr(39)))


_load_dotenv()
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


NOTE_RE = re.compile(r"([a-gA-G][\',]?)(\d*)(/?\d*)")


def thin_score(abc: str, keep: float, seed: int = 0) -> str:
    """Thin an ABC score for looser covers.

    Two things pin a cover to the original: the chord symbols ("C", "Am7", …)
    and the melody notes themselves. Keeping only chord symbols barely loosens
    the result, because the full melody still drags the cover back onto the
    original tune. So `keep` scales both: chord annotations survive with
    probability `keep`, and melody notes survive with probability `keep`
    (dropped notes become rests of the same length, keeping bar durations
    intact). Deterministic for a given seed. keep=1 returns the score
    untouched; keep=0 is handled upstream by using no score at all.
    """
    if keep >= 1.0:
        return abc
    rng = random.Random(seed)

    def thin_line(line: str) -> str:
        # headers, voice markers and comments pass through untouched
        if re.match(r"^[A-Za-z]:", line) or line.startswith("%"):
            return line
        out = []
        i = 0
        for match in re.finditer(r'"[^"\n]{0,12}"', line):
            # notes before this chord symbol
            out.append(_thin_notes(line[i : match.start()], keep, rng))
            # the chord symbol itself survives with probability keep
            out.append(match.group(0) if rng.random() < keep else "")
            i = match.end()
        out.append(_thin_notes(line[i:], keep, rng))
        return "".join(out)

    return "\n".join(thin_line(line) for line in abc.splitlines())


def _thin_notes(segment: str, keep: float, rng: random.Random) -> str:
    """Replace a fraction (1 - keep) of melody notes with equal-length rests."""

    def maybe_rest(match: re.Match) -> str:
        if rng.random() < keep:
            return match.group(0)
        duration = match.group(2) + match.group(3)
        return "z" + (duration or "")

    return NOTE_RE.sub(maybe_rest, segment)


# ---------- lyrics transcription (whisper) ----------

_whisper_model = None


def _preload_cuda_libs() -> None:
    """Load the nvidia pip-package CUDA libs into the process so ctranslate2
    can resolve libcublas/libcudnn without requiring LD_LIBRARY_PATH."""
    import ctypes
    import glob
    import sysconfig

    sp = sysconfig.get_paths()["purelib"]
    for pattern in (
        f"{sp}/nvidia/cublas/lib/libcublas.so.12*",
        f"{sp}/nvidia/cublas/lib/libcublasLt.so.12*",
        f"{sp}/nvidia/cudnn/lib/libcudnn.so.9*",
    ):
        for lib in sorted(glob.glob(pattern)):
            try:
                ctypes.CDLL(lib, mode=ctypes.RTLD_GLOBAL)
            except OSError:
                pass


def _transcribe_lyrics_sync(audio_bytes: bytes) -> str:
    """Transcribe sung vocals to plain lyrics lines with faster-whisper.

    Lazy-loads the small model once; CUDA when available, CPU otherwise.
    VAD is off: it treats sustained vocals over music as non-speech and
    returns nothing. condition_on_previous_text off reduces hallucination loops.
    """
    global _whisper_model
    import io
    _preload_cuda_libs()
    from faster_whisper import WhisperModel

    if _whisper_model is None:
        # ctranslate2 speaks CUDA on its own — torch is not needed as a probe
        try:
            _whisper_model = WhisperModel("small", device="cuda", compute_type="int8_float16")
            print("[jukebox] whisper on cuda")
        except Exception as exc:
            print(f"[jukebox] whisper cuda unavailable ({exc}), using cpu")
            _whisper_model = WhisperModel("small", device="cpu", compute_type="int8")

    segments, _info = _whisper_model.transcribe(
        io.BytesIO(audio_bytes),
        vad_filter=False,
        condition_on_previous_text=False,
        no_speech_threshold=0.6,
    )
    lines = []
    for seg in segments:
        text = seg.text.strip()
        if text:
            lines.append(text)
    return "\n".join(lines)


LYRICS_PROMPT = (
    "Transcribe the sung lyrics of this song, verbatim, one line per phrase. "
    "Output ONLY the lyrics lines - no commentary, no timestamps, no translation. "
    "If a section is purely instrumental, write nothing for it. "
    "If the whole song is instrumental or the vocals are unintelligible, output exactly: [Instrumental]"
)


async def transcribe_lyrics_openrouter(audio_bytes: bytes, engine_log: list) -> str:
    """Transcribe sung lyrics with an audio-capable LLM through OpenRouter.

    Far more accurate on vocals-over-music than whisper-small: it understands
    song structure and ignores instrumentation instead of hallucinating through it.
    Costs a fraction of a cent per song on gemini flash-class models.
    """
    import base64

    key = os.environ.get("OPENROUTER_API_KEY", "").strip()
    if not key:
        return ""
    model = os.environ.get("OPENROUTER_MODEL", "google/gemini-2.5-flash")
    fmt = "wav" if audio_bytes[:4] == b"RIFF" else "mp3"
    try:
        async with httpx.AsyncClient(timeout=120) as orclient:
            resp = await orclient.post(
                "https://openrouter.ai/api/v1/chat/completions",
                headers={"Authorization": f"Bearer {key}"},
                json={
                    "model": model,
                    "messages": [{
                        "role": "user",
                        "content": [
                            {"type": "text", "text": LYRICS_PROMPT},
                            {"type": "input_audio", "input_audio": {
                                "data": base64.b64encode(audio_bytes).decode(), "format": fmt}},
                        ],
                    }],
                },
            )
        if resp.status_code != 200:
            print(f"[jukebox] openrouter {resp.status_code}: {resp.text[:200]}")
            return ""
        text = (resp.json()["choices"][0]["message"]["content"] or "").strip()
        if text and text != "[Instrumental]":
            engine_log.append(f"openrouter:{model}")
            return text
        return ""
    except Exception as exc:
        print(f"[jukebox] openrouter transcription failed ({exc}), falling back to whisper")
        return ""


async def transcribe_lyrics(audio_bytes: bytes, engine_log: list | None = None) -> str:
    import asyncio
    engine_log = engine_log if engine_log is not None else []
    text = await transcribe_lyrics_openrouter(audio_bytes, engine_log)
    if text:
        return text
    loop = asyncio.get_running_loop()
    result = await loop.run_in_executor(None, _transcribe_lyrics_sync, audio_bytes)
    if result.strip():
        engine_log.append("whisper:small")
    return result


async def name_cover(payload: dict, gen: httpx.Response) -> None:
    """Title a cover "(first couple words of the style) Cover", numbered per batch.

    Naming after the source filename produced junk like "I" when the file was
    exported with a useless name — the style is what actually distinguishes
    one cover of the same song from another.
    """
    try:
        words = re.sub(r"[^\w\s'-]", "", (payload.get("caption") or "").strip()).split()
        base = " ".join(words[:2]).title() if words else "Untitled"
        title = f"{base} Cover"
        body = gen.json()
        ids = body.get("batch") or [body.get("id")]
        for n, sid in enumerate(i for i in ids if i):
            await client.post(
                f"/api/sessions/{sid}/song",
                json={"title": title if n == 0 else f"{title} {n + 1}"},
            )
    except Exception as exc:
        print(f"[jukebox] cover naming skipped: {exc}")


@app.post("/jukebox/transcribe")
async def transcribe_source(request: Request) -> JSONResponse:
    """Transcribe the vocals of a library/upload song to plain lyrics lines."""
    payload = await request.json()
    source_id = payload.get("source_id")
    if not source_id:
        return JSONResponse({"error": "source_id required"}, status_code=400)
    try:
        audio_resp = await client.get(f"/api/sessions/{source_id}/wav")
        if audio_resp.status_code != 200:
            audio_resp = await client.get(f"/api/sessions/{source_id}/mp3")
        if audio_resp.status_code != 200 or len(audio_resp.content) < 1000:
            return JSONResponse({"error": "could not fetch source audio"}, status_code=502)
        engine_log: list = []
        lyrics = await transcribe_lyrics(audio_resp.content, engine_log)
    except httpx.ConnectError:
        return JSONResponse({"error": "acemusic service not running"}, status_code=503)
    except Exception as exc:
        return JSONResponse({"error": f"transcription failed: {exc}"}, status_code=500)
    return JSONResponse({"lyrics": lyrics, "engine": engine_log[0] if engine_log else "none"})


@app.post("/jukebox/cover")
async def make_cover(request: Request) -> JSONResponse:
    """Chain: fetch a song's score, then start a new song that follows it.

    Extra field `keep` (0..1, default 1): how much of the original harmony to
    keep. 1 = follow the score exactly, 0 = no score at all (free re-interpretation
    of caption+lyrics), values in between thin the score's chord symbols.
    """
    payload = await request.json()
    source_id = payload.pop("source_id")
    source_name = (payload.pop("source_name", "") or "").strip()
    keep = float(payload.pop("keep", 1.0))
    keep = max(0.0, min(1.0, keep))
    if keep <= 0.0:
        # free reinterpretation: same caption/lyrics/duration, no score
        try:
            gen = await client.post("/api/sessions", json=payload)
        except httpx.ConnectError:
            return JSONResponse({"error": "acemusic service not running"}, status_code=503)
        if gen.status_code == 200:
            await name_cover(payload, gen)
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

    # lyrics helper: if the request slip has no lyrics, transcribe the
    # original vocals so the cover keeps the words
    if not (payload.get("lyrics") or "").strip():
        try:
            audio_resp = await client.get(f"/api/sessions/{source_id}/wav")
            if audio_resp.status_code != 200:
                audio_resp = await client.get(f"/api/sessions/{source_id}/mp3")
            if audio_resp.status_code == 200 and len(audio_resp.content) > 1000:
                lyrics = await transcribe_lyrics(audio_resp.content)
                if lyrics.strip():
                    payload["lyrics"] = lyrics
        except Exception as exc:
            print(f"[jukebox] lyrics transcription skipped: {exc}")

    try:
        gen = await client.post("/api/sessions", json=payload)
    except httpx.ConnectError:
        return JSONResponse({"error": "acemusic service not running"}, status_code=503)
    # name the cover after its style: "(first couple words of style) Cover"
    if gen.status_code == 200:
        await name_cover(payload, gen)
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
