# 🎵 Hot Stepper

A classic jukebox-themed, local-first **AI song studio** powered by [ACE Music V1 Flash](https://github.com/ACE-Music/ACE-Music-V1-Flash) — full songs with vocals, generated on your own machine, streamed faster than they play.

```
 ┌─────────────────────────────┐
 │   ♪ HOT  STEPPER ♪          │
 │   drop a dime, cut a record │
 └─────────────────────────────┘
```

## Features

- **Song creation** — describe style, instruments, mood, voice & tempo; write your own lyrics with `[Verse]`/`[Chorus]` tags or go instrumental
- **Studio controls** — duration, seed, BPM, key, time signature, batch generation, temperature/top-k/top-p sampling, plus **fidelity steps** (DiT diffusion steps — raise from the default 15 to 24–32 for richer, less thin-sounding instruments) and guidance
- **Covers** — upload any song and re-cut it in a completely new style: the machine transcribes the melody & chords into a score and follows it. A **keep-original slider** (0–1) controls how much of the original harmony survives — exact cover, loose reharmonization, or free remix
- **Retakes (remixes)** — keep the first N seconds of a song and rewrite the rest from there
- **Live progress** — watch the plan/score/music stages and the audio windows arrive in real time
- **Library** — search, sort, like, play and download your records (mp3/flac/wav, loudness-matched)
- **Retro jukebox UI** — neon marquee, chasing bulbs, spinning vinyl, zero build step

## Requirements

- Linux / macOS / Windows with Python 3.10+
- GPU with 8+ GB VRAM (or Apple silicon / CPU) — see the ACE Music [install guide](https://github.com/ACE-Music/ACE-Music-V1-Flash/blob/main/docs/INSTALL.md)
- ~13 GB disk for the models
- Optional: [SheetSage2](https://github.com/ACE-Music/ACE-Music-V1-Flash/blob/main/docs/COVER.md) for transcribing covers of arbitrary audio

## Install

```sh
# 1. install the ACE Music engine
curl -fsSL https://github.com/ACE-Music/ACE-Music-V1-Flash/releases/latest/download/install.sh | sh

# 2. download the models (~13 GB, once)
acemusic download

# 3. clone & run Hot Stepper
git clone https://github.com/botzero-net/hot-stepper
cd hot-stepper
./run.sh
```

Then open **http://127.0.0.1:8500** and drop the needle. 🎶

`run.sh` creates a tiny venv (`fastapi`, `uvicorn`, `httpx` — that's all), starts the `acemusic` model service if it isn't running, and serves the jukebox.

## How it works

```
┌──────────────┐   HTTP    ┌────────────────┐   HTTP    ┌──────────────────┐
│  jukebox UI  │ ────────► │ hot-stepper    │ ────────► │ acemusic service │
│  (vanilla JS)│ ◄──────── │ FastAPI proxy  │ ◄──────── │ 127.0.0.1:23765  │
└──────────────┘           └────────────────┘           └──────────────────┘
                                                           LM → DiT → decoder
```

Hot Stepper is a thin, dependency-light layer over the ACE Music HTTP API. It proxies every endpoint verbatim (so nothing is hidden) and adds two conveniences:

- `POST /jukebox/cover` — chains `POST /api/sessions/{id}/score` (transcribe) + `POST /api/sessions` with the `score` field (generate) into one call
- `GET /jukebox/health` — service liveness for the status lamp

All heavy lifting — the looped 2B language model, DSpark speculative decoding, the DiT and the audio decoder — lives in ACE Music V1 Flash itself.

## Making covers of your own audio

Covers of songs generated *with* a score (`abc` option) work out of the box. For arbitrary audio files you need SheetSage2 (~2.7 GB, CC BY-NC weights):

```sh
mkdir sheetsage2 && cd sheetsage2
hf download m-a-p/SheetSage2 --local-dir SheetSage2
hf download m-a-p/MERT-v2-FullSong --local-dir MERT-v2-FullSong
python3.11 -m venv .venv
.venv/bin/pip install torch torchaudio -r SheetSage2/requirements.txt
acemusic sheetsage2 /path/to/sheetsage2
```

See [COVER.md](https://github.com/ACE-Music/ACE-Music-V1-Flash/blob/main/docs/COVER.md) for details.

## Configuration

| env var | default | meaning |
| --- | --- | --- |
| `ACEMUSIC_HOST` | `http://127.0.0.1:23765` | where the model service lives |

## License

MIT for Hot Stepper itself. ACE Music V1 Flash and SheetSage2 have their own licenses (SheetSage2 weights are non-commercial) — check their repos before sharing generated audio commercially.

## Covers need SheetSage2 (one-time setup)

Covers of arbitrary uploaded audio are transcribed by [SheetSage2](https://huggingface.co/m-a-p/SheetSage2)
(weights are CC BY-NC 4.0, non-commercial). Install once, from the project folder:

```bash
uv venv sheetsage2/.venv --python 3.11
uv pip install --python sheetsage2/.venv/bin/python torch==2.8.0 torchaudio==2.8.0 --index-url https://download.pytorch.org/whl/cu126
# download both models (anonymous access works)
sheetsage2/.venv/bin/python -c "from huggingface_hub import snapshot_download; snapshot_download('m-a-p/SheetSage2', local_dir='sheetsage2/SheetSage2'); snapshot_download('m-a-p/MERT-v2-FullSong', local_dir='sheetsage2/MERT-v2-FullSong')"
uv pip install --python sheetsage2/.venv/bin/python -r sheetsage2/SheetSage2/requirements.txt
acemusic sheetsage2 "$(pwd)/sheetsage2"
```

Requires FFmpeg and an NVIDIA GPU (CUDA). ~3 GB of model downloads.
