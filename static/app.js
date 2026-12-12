/* Hot Stepper — jukebox front-end logic */
"use strict";

const $ = (id) => document.getElementById(id);
/* ================= create-form persistence =================
 * every create field is mirrored to localStorage on change and restored on
 * load — transcribed lyrics (and everything else) survive reloads, crashes
 * and tunnel reconnects. the trash button is the only thing that clears them. */
const PERSIST_KEY = "hotstepper-create";
const PERSIST_TEXT = ["caption", "lyrics", "duration", "seed", "bpm", "keyscale", "timesignature", "batch", "temperature", "top_k", "top_p", "steps", "cfg_scale"];
const PERSIST_CHECK = ["opt-instrumental", "opt-abc"];

function saveCreateForm() {
  const state = {};
  for (const id of PERSIST_TEXT) {
    const el = $(id);
    if (el) state[id] = el.value;
  }
  for (const id of PERSIST_CHECK) {
    const el = $(id);
    if (el) state[id] = el.checked;
  }
  state["cover-keep"] = $("cover-keep").value;
  try { localStorage.setItem(PERSIST_KEY, JSON.stringify(state)); } catch { /* quota/private mode */ }
}

function restoreCreateForm() {
  let state;
  try { state = JSON.parse(localStorage.getItem(PERSIST_KEY) || "null"); } catch { state = null; }
  if (!state) return;
  for (const id of PERSIST_TEXT) {
    const el = $(id);
    if (el && state[id] !== undefined) el.value = state[id];
  }
  for (const id of PERSIST_CHECK) {
    const el = $(id);
    if (el && state[id] !== undefined) el.checked = !!state[id];
  }
  if (state["cover-keep"] !== undefined) {
    $("cover-keep").value = state["cover-keep"];
    $("keep-label").textContent = `${Math.round(state["cover-keep"] * 100)}%`;
  }
}

function wireCreatePersistence() {
  restoreCreateForm();
  for (const id of [...PERSIST_TEXT, ...PERSIST_CHECK, "cover-keep"]) {
    const el = $(id);
    if (!el) continue;
    el.addEventListener("input", saveCreateForm);
    el.addEventListener("change", saveCreateForm);
  }
}
wireCreatePersistence();

const api = async (path, opts = {}) => {
  const resp = await fetch(path, opts);
  const ct = resp.headers.get("content-type") || "";
  const data = ct.includes("json") ? await resp.json() : await resp.text();
  if (!resp.ok) throw new Error((data && data.error) || resp.statusText);
  return data;
};

function toast(msg, isError = false) {
  const t = $("toast");
  t.textContent = msg;
  t.className = "toast show" + (isError ? " error" : "");
  setTimeout(() => t.classList.remove("show"), 3500);
}

function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/* ================= arch lights ================= */
(() => {
  const box = $("arch-lights");
  for (let i = 0; i < 9; i++) {
    const b = document.createElement("div");
    b.className = "bulb";
    b.style.animationDelay = `${i * 0.18}s`;
    box.appendChild(b);
  }
})();

/* ================= tabs ================= */
document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    tab.classList.add("active");
    $(`tab-${tab.dataset.tab}`).classList.add("active");
    if (tab.dataset.tab === "library") loadLibrary();
  });
});

/* ================= service status ================= */
async function checkService() {
  const el = $("service-status");
  try {
    await api("/jukebox/health");
    el.className = "service-status up";
    el.querySelector(".label").textContent = "service up";
  } catch {
    el.className = "service-status down";
    el.querySelector(".label").textContent = "service down";
  }
}
checkService();
setInterval(checkService, 15000);

/* ================= presets — slot machine reel ================= */
// PRESETS loaded from presets.js

const ITEM_H = 44; // px, must match CSS .reel-item height
const reel = $("reel");

PRESETS.forEach((p, i) => {
  const item = document.createElement("div");
  item.className = "reel-item";
  item.textContent = p.name;
  item.dataset.index = i;
  item.addEventListener("click", () => scrollReelTo(i, true));
  reel.appendChild(item);
});
// padding so first/last items can reach center
reel.prepend(Object.assign(document.createElement("div"), { className: "reel-pad" }));
reel.appendChild(Object.assign(document.createElement("div"), { className: "reel-pad" }));

function scrollReelTo(i, smooth = true) {
  reel.scrollTo({ top: i * ITEM_H, behavior: smooth ? "smooth" : "instant" });
}

function currentReelIndex() {
  return Math.max(0, Math.min(PRESETS.length - 1, Math.round(reel.scrollTop / ITEM_H)));
}

function applyReelTilt() {
  const center = reel.scrollTop + reel.clientHeight / 2;
  reel.querySelectorAll(".reel-item").forEach((el) => {
    const itemCenter = el.offsetTop + ITEM_H / 2;
    const dist = (itemCenter - center) / ITEM_H; // in item units
    const clamped = Math.max(-3, Math.min(3, dist));
    el.style.transform = `rotateX(${clamped * -22}deg) scale(${1 - Math.min(0.35, Math.abs(clamped) * 0.1)})`;
    el.style.opacity = String(1 - Math.min(0.75, Math.abs(clamped) * 0.3));
  });
}

let reelTimer;
function settleReel() {
  const i = currentReelIndex();
  // snap exactly and load the caption
  if (Math.abs(reel.scrollTop - i * ITEM_H) > 1) reel.scrollTop = i * ITEM_H;
  reel.querySelectorAll(".reel-item").forEach((el) => el.classList.toggle("selected", Number(el.dataset.index) === i));
  const p = PRESETS[i];
  if (p && $("caption").value !== p.caption) {
    $("caption").value = p.caption;
    saveCreateForm();
    toast(`${p.name} on the slip`);
  }
}

reel.addEventListener("scroll", () => {
  applyReelTilt();
  clearTimeout(reelTimer);
  reelTimer = setTimeout(settleReel, 140);
}, { passive: true });

// strict ratchet: exactly one item per wheel notch, locked until the reel
// arrives so fast scrolling can never skip past intermediate styles
let reelLocked = false;
reel.addEventListener("wheel", (e) => {
  e.preventDefault();
  if (reelLocked) return;
  const dir = e.deltaY > 0 ? 1 : -1;
  const target = Math.max(0, Math.min(PRESETS.length - 1, currentReelIndex() + dir));
  if (target === currentReelIndex()) return;
  reelLocked = true;
  scrollReelTo(target);
}, { passive: false });

// unlock when the snap settles
const origSettle = settleReel;
settleReel = function () {
  origSettle();
  reelLocked = false;
};

$("btn-spin").addEventListener("click", () => {
  const spins = 12 + Math.floor(Math.random() * PRESETS.length);
  const target = (currentReelIndex() + spins) % PRESETS.length;
  scrollReelTo(target, true);
});

// start on the first item
scrollReelTo(0, false);
applyReelTilt();
reel.querySelectorAll(".reel-item")[0]?.classList.add("selected");

/* ================= generation ================= */
function gatherOptions() {
  const opts = { caption: $("caption").value.trim() };
  if (!opts.caption) throw new Error("Describe your song first!");
  const lyrics = $("opt-instrumental").checked ? "" : $("lyrics").value;
  if (lyrics.trim()) opts.lyrics = lyrics;
  else if ($("opt-instrumental").checked) opts.lyrics = "";

  const num = (id) => {
    const v = $(id).value.trim();
    return v === "" ? null : Number(v);
  };
  if (num("duration")) opts.duration = num("duration");
  if (num("seed") !== null) opts.seed = num("seed");
  if (num("bpm")) opts.bpm = num("bpm");
  if ($("keyscale").value.trim()) opts.keyscale = $("keyscale").value.trim();
  if (num("timesignature")) opts.timesignature = num("timesignature");
  if ($("opt-abc").checked) opts.abc = true;
  const batch = num("batch");
  if (batch && batch > 1) opts.batch = batch;

  const sampling = {};
  if (num("temperature") !== null) sampling.temperature = num("temperature");
  if (num("top_k") !== null) sampling.top_k = num("top_k");
  if (num("top_p") !== null) sampling.top_p = num("top_p");
  if (Object.keys(sampling).length) opts.sampling = { music: sampling };
  if (num("steps")) opts.steps = num("steps");
  if (num("cfg_scale") !== null) opts.cfg_scale = num("cfg_scale");
  return opts;
}

async function startGeneration(opts) {
  const resp = await api("/api/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(opts),
  });
  const ids = resp.batch || [resp.id];
  ids.forEach((id) => trackJob(id));
  toast(ids.length > 1 ? `${ids.length} songs spinning up!` : "Needle dropped — writing your song!");
  return resp;
}

$("btn-generate").addEventListener("click", async () => {
  const btn = $("btn-generate");
  try {
    btn.disabled = true;
    const file = $("upload-file").files[0];
    if (file) {
      // cover mode: the file was already uploaded when it was picked;
      // wait for that upload if it's still in flight, then generate
      toast("Transcribing & re-cutting — the cover spins up…");
      if (uploadState.promise) await uploadState.promise;
      if (!uploadState.ready || uploadState.file !== file) throw new Error("cover upload failed — re-pick the file");
      await generateCover(uploadState.id, file.name.replace(/\.[^.]+$/, ""));
      // the file stays armed on purpose: cutting several cover variants of the
      // same source should not mean re-picking it every time
    } else {
      await startGeneration(gatherOptions());
    }
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
});

/* trash: reset every Create field after confirmation */
$("btn-trash").addEventListener("click", () => {
  if (!confirm("Are you sure you want to clear all fields?")) return;
  $("caption").value = "";
  $("lyrics").value = "";
  $("opt-instrumental").checked = false;
  for (const id of ["duration", "seed", "bpm", "keyscale", "timesignature", "batch", "temperature", "top_k", "top_p", "steps", "cfg_scale"]) {
    const el = $(id);
    if (el) el.value = id === "batch" ? "1" : "";
  }
  $("opt-abc").checked = false;
  $("upload-file").value = "";
  updateAttachedFile();
  $("cover-keep").value = 1;
  $("keep-label").textContent = "100%";
  try { localStorage.removeItem("hotstepper-create"); } catch { /* ignore */ }
  toast("Request slip cleared — fresh sheet.");
});

/* upload-once cover flow: picking a file uploads it immediately, transcribes
 * its vocals in the background and fills the lyrics box (when empty) — all
 * before the needle drops. The stored upload id is reused on every cover. */
let uploadState = { file: null, id: null, ready: false, promise: null };

function updateAttachedFile() {
  const file = $("upload-file").files[0];
  if (!file) {
    $("attached-file").textContent = "";
    uploadState = { file: null, id: null, ready: false, promise: null };
  }
}

async function armCoverFile(file) {
  $("attached-file").textContent = `⏫ uploading ${file.name}…`;
  const uploaded = await api("/api/library/upload", {
    method: "POST",
    headers: { "X-Filename": encodeURIComponent(file.name), "Content-Type": file.type || "application/octet-stream" },
    body: file,
  });
  const id = uploaded.id || (uploaded.song && uploaded.song.id);
  if (!id) throw new Error("upload response missing id");
  uploadState.id = id;
  uploadState.ready = true;
  $("attached-file").textContent = `🎷 armed: ${file.name} — DROP THE NEEDLE cuts a cover`;
  // transcribe vocals in the background and ALWAYS drop them into the lyrics
  // box — no conditions, no guards. they stay until the user clears them.
  $("attached-file").textContent = `🎷 armed: ${file.name} — transcribing vocals…`;
  try {
    const resp = await api("/jukebox/transcribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source_id: id }),
    });
    if (resp.lyrics && resp.lyrics.trim()) {
      $("lyrics").value = resp.lyrics.trim();
      saveCreateForm();
      toast("Lyrics transcribed into the box — they're yours until you clear them!");
    } else {
      toast("No vocals found in that track", true);
    }
  } catch (e) {
    toast(`lyric transcription failed: ${e.message}`, true);
  }
  $("attached-file").textContent = `🎷 armed: ${file.name} — DROP THE NEEDLE cuts a cover`;
}

$("upload-file").addEventListener("change", () => {
  const file = $("upload-file").files[0];
  if (!file) return updateAttachedFile();
  uploadState = { file, id: null, ready: false, promise: null };
  uploadState.promise = armCoverFile(file).catch((e) => {
    toast(e.message, true);
    $("attached-file").textContent = "";
  });
});

/* ================= job tracking ================= */
const jobs = new Map();

function trackJob(id) {
  if (jobs.has(id)) return;
  const card = document.createElement("div");
  card.className = "job-card";
  card.innerHTML = `
    <div class="job-head">
      <span class="job-title">✎ writing…</span>
      <span class="job-stage">queued</span>
    </div>
    <div class="job-bar"><div class="job-bar-fill"></div></div>
    <div class="job-actions"></div>`;
  $("active-jobs").prepend(card);
  jobs.set(id, { card, since: 0, audioSec: 0, totalSec: 0 });
  pollJob(id);
}

async function pollJob(id) {
  const job = jobs.get(id);
  if (!job) return;
  try {
    const data = await api(`/api/sessions/${id}/events?since=${job.since}`);
    for (const ev of data.events || []) {
      job.since = ev.seq;
      if (ev.event === "metadata" && ev.metadata) {
        job.totalSec = ev.metadata.duration || 0;
        const title = ev.metadata.caption || "";
        job.card.querySelector(".job-title").textContent =
          title.length > 60 ? title.slice(0, 60) + "…" : title || "untitled";
      }
      if (ev.event === "audio") {
        job.audioSec = ev.end / (ev.sample_rate || 48000);
      }
      if (ev.event === "lm_progress") {
        job.card.querySelector(".job-stage").textContent = `${ev.stage}: ${ev.tokens} tokens`;
      }
      if (ev.event === "error") {
        job.card.querySelector(".job-stage").textContent = `⚠ ${ev.message}`;
      }
    }
    const status = data.status;
    job.card.className = `job-card ${status}`;
    const fill = job.card.querySelector(".job-bar-fill");
    if (job.totalSec > 0) fill.style.width = `${Math.min(100, (job.audioSec / job.totalSec) * 100)}%`;
    else if (job.audioSec > 0) fill.style.width = "50%";

    if (["complete", "failed", "stopped"].includes(status)) {
      const stageEl = job.card.querySelector(".job-stage");
      stageEl.textContent = status === "complete" ? `✔ done — ${fmtTime(job.audioSec)}` : status;
      if (status === "complete") {
        fill.style.width = "100%";
        const actions = job.card.querySelector(".job-actions");
        const playBtn = document.createElement("button");
        playBtn.className = "small-btn";
        playBtn.textContent = "▶ play";
        playBtn.addEventListener("click", () => playSong(id));
        actions.appendChild(playBtn);
        toast("Your song is pressed and ready!");
      }
      setTimeout(() => { jobs.delete(id); card.remove(); }, 60000);
      return;
    }
    if (status === "running" || status === "queued" || status === "pausing" || status === "paused") {
      if (status === "paused") job.card.querySelector(".job-stage").textContent = "paused";
      setTimeout(() => pollJob(id), 2000);
    } else {
      setTimeout(() => pollJob(id), 3000);
    }
  } catch (e) {
    setTimeout(() => pollJob(id), 5000);
  }
}

/* ================= covers ================= */
async function checkSheetSage() {
  try {
    const st = await api("/api/cover");
    $("sheetstatus").textContent = st.ready
      ? `✔ SheetSage2 ready (${st.device || "?"})`
      : "⚠ SheetSage2 not set up — covers of your own songs still work if they were generated with a score";
  } catch {
    $("sheetstatus").textContent = "";
  }
}
checkSheetSage();

function coverKeep() {
  return Number($("cover-keep").value);
}

async function generateCover(sourceId, sourceName) {
  const opts = gatherOptions();
  opts.source_id = sourceId;
  opts.keep = coverKeep();
  if (sourceName) opts.source_name = sourceName;
  const resp = await api("/jukebox/cover", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(opts),
  });
  const ids = resp.batch || [resp.id];
  ids.forEach((id) => trackJob(id));
  toast("Cover pressing started — transcribing & re-cutting!");
}

/* ================= library ================= */
async function loadLibrary(offset = 0, append = false) {
  const q = encodeURIComponent($("search").value.trim());
  const sort = $("sort").value;
  try {
    const data = await api(`/api/sessions?q=${q}&sort=${sort}&offset=${offset}`);
    renderLibrary((data.sessions || []).filter((s) => (s.caption || "").trim()), append);
  } catch (e) {
    toast(e.message, true);
  }
}

function renderLibrary(songs, append) {
  const grid = $("library-grid");
  if (!append) grid.innerHTML = "";
  if (!songs.length && !append) {
    grid.innerHTML = `<p class="hint">The stacks are empty — go cut your first record!</p>`;
    return;
  }
  songs.forEach((s) => {
    const card = document.createElement("div");
    card.className = "song-card";
    const dur = fmtTime(s.seconds || 0);
    card.innerHTML = `
      <img src="${s.cover || ""}" onerror="this.style.visibility='hidden'" alt="">
      <div class="info">
        <div class="title">${s.liked || s.rating === 1 ? '<span class="liked">❤</span> ' : ""}${escapeHtml(s.title || "untitled")}</div>
        <div class="cap">${escapeHtml(s.caption || "")}</div>
        <div class="meta"><span>${dur}</span><span class="badge ${s.status}">${s.status}</span></div>
      </div>`;
    card.addEventListener("click", () => playSong(s.id));
    grid.appendChild(card);
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

let searchTimer;
$("search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadLibrary(), 400);
});
$("sort").addEventListener("change", () => loadLibrary());
$("btn-refresh").addEventListener("click", () => loadLibrary());

/* ================= player ================= */
const player = $("player");
let currentSong = null;

async function playSong(id) {
  // start playback synchronously inside the click handler — awaiting first
  // would lose the user-gesture token and the browser would block autoplay
  player.src = `/api/sessions/${id}/mp3`;
  const playPromise = player.play();
  document.querySelector('[data-tab="nowplaying"]').click();
  try {
    const detail = await api(`/api/sessions/${id}`);
    currentSong = { id, ...detail };
    renderNowPlaying(detail);
    renderRack();
    syncCreatePlayer();
    if (playPromise) playPromise.catch(() => toast("Press \u25b6 to start playback", true));
  } catch (e) {
    toast(e.message, true);
  }
}

function renderNowPlaying(detail) {
  $("np-title").textContent = (detail.song && detail.song.title) || detail.options?.caption || "untitled";
  const opt = detail.options || {};
  $("np-meta").textContent = [opt.caption, opt.keyscale, opt.bpm ? `${opt.bpm} BPM` : null, `seed ${opt.seed}`]
    .filter(Boolean).join(" · ");
  $("np-lyrics").textContent = opt.lyrics || "(instrumental)";
  document.querySelector(".turntable").classList.add("playing");
  const likeBtn = $("np-like");
  likeBtn.classList.toggle("liked", detail.song && detail.song.rating === 1);
  updateTotal();
}

function updateTotal() {
  if (!currentSong) return;
  // total time is set once audio metadata loads
}

player.addEventListener("timeupdate", () => {
  if (!player.duration) return;
  $("np-progress").style.width = `${(player.currentTime / player.duration) * 100}%`;
  $("np-cur").textContent = fmtTime(player.currentTime);
  $("np-total").textContent = fmtTime(player.duration);
});
player.addEventListener("loadedmetadata", () => {
  $("np-total").textContent = fmtTime(player.duration);
});
player.addEventListener("play", () => {
  $("np-playpause").textContent = "⏸";
  document.querySelector(".turntable").classList.add("playing");
});
player.addEventListener("pause", () => {
  $("np-playpause").textContent = "▶";
  document.querySelector(".turntable").classList.remove("playing");
});
player.addEventListener("ended", () => document.querySelector(".turntable").classList.remove("playing"));

/* needle-drop loading animation: arm swings while the record is fetched */
const NEEDLE_MSGS = [
  "warming the tubes…",
  "the arm is swinging over…",
  "needle finding the groove…",
  "platter spinning up…",
  "pressing fresh vinyl…",
];
function needleLoading(on) {
  const tt = document.querySelector(".turntable");
  tt.classList.toggle("loading", on);
  const msgEl = $("needle-status");
  if (on) {
    msgEl.textContent = NEEDLE_MSGS[Math.floor(Math.random() * NEEDLE_MSGS.length)];
    msgEl.classList.add("show");
  } else {
    msgEl.classList.remove("show");
  }
}
player.addEventListener("waiting", () => needleLoading(true));
player.addEventListener("loadstart", () => needleLoading(true));
player.addEventListener("playing", () => needleLoading(false));
player.addEventListener("canplay", () => needleLoading(false));
player.addEventListener("error", () => needleLoading(false));

/* drag-scrubbing: grab the dot (or anywhere on the bar) and slide —
 * playback follows live, with a time bubble while scrubbing */
(() => {
  const bar = $("np-bar");
  const dot = $("np-dot");
  const bubble = $("np-bubble");
  let scrubbing = false;

  function fracAt(e) {
    const rect = bar.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  }

  function renderScrub(frac) {
    const pct = frac * 100;
    $("np-progress").style.width = `${pct}%`;
    dot.style.left = `${pct}%`;
    bubble.style.left = `${pct}%`;
    bubble.textContent = fmtTime(frac * (player.duration || 0));
  }

  bar.addEventListener("pointerdown", (e) => {
    if (!player.duration) return;
    scrubbing = true;
    bar.setPointerCapture(e.pointerId);
    bubble.classList.add("show");
    renderScrub(fracAt(e));
    player.currentTime = fracAt(e) * player.duration;
  });

  bar.addEventListener("pointermove", (e) => {
    if (!scrubbing) return;
    const frac = fracAt(e);
    renderScrub(frac);
    // live scrub: seek continuously so you hear where you are
    player.currentTime = frac * player.duration;
  });

  bar.addEventListener("pointerup", (e) => {
    if (!scrubbing) return;
    scrubbing = false;
    bubble.classList.remove("show");
    player.currentTime = fracAt(e) * player.duration;
  });

  bar.addEventListener("pointercancel", () => {
    scrubbing = false;
    bubble.classList.remove("show");
  });

  // keep the dot in sync during normal playback
  player.addEventListener("timeupdate", () => {
    if (scrubbing || !player.duration) return;
    dot.style.left = `${(player.currentTime / player.duration) * 100}%`;
  });
})();

$("np-playpause").addEventListener("click", () => {
  if (!player.src) return;
  player.paused ? player.play() : player.pause();
});

$("np-like").addEventListener("click", async () => {
  if (!currentSong) return;
  const liked = $("np-like").classList.toggle("liked");
  try {
    await api(`/api/sessions/${currentSong.id}/song`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rating: liked ? 1 : 0 }),
    });
    const entry = rackSongs.find((x) => x.id === currentSong.id);
    if (entry) entry.rating = liked ? 1 : 0;
    renderRack();
  } catch (e) { toast(e.message, true); }
});

$("np-download").addEventListener("click", () => {
  if (!currentSong) return;
  const a = document.createElement("a");
  a.href = `/api/sessions/${currentSong.id}/mp3`;
  a.download = `${($("np-title").textContent || "song").replace(/[^\w\d]+/g, "_")}.mp3`;
  a.click();
});

$("np-retake").addEventListener("click", async () => {
  if (!currentSong) return;
  const at = prompt("Keep the first N seconds and rewrite the rest:", Math.floor(player.currentTime || 30));
  if (at === null) return;
  const seconds = Number(at);
  if (!isFinite(seconds) || seconds < 1) return toast("Invalid time", true);
  try {
    const resp = await api(`/api/sessions/${currentSong.id}/retake`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ seconds }),
    });
    (resp.batch || [resp.id]).forEach((id) => trackJob(id));
    document.querySelector('[data-tab="create"]').click();
    toast("Retake spinning up!");
  } catch (e) { toast(e.message, true); }
});

$("np-cover").addEventListener("click", async () => {
  if (!currentSong) return;
  const style = prompt("Describe the cover's new style:", "Jazz trio, brushed drums, gentle vocal");
  if (!style) return;
  const opts = { caption: style };
  if (currentSong.options?.lyrics) opts.lyrics = currentSong.options.lyrics;
  if (player.duration) opts.duration = Math.round(player.duration);
  opts.source_id = currentSong.id;
  opts.source_name = ($("np-title").textContent || "song").trim();
  opts.keep = coverKeep();
  try {
    const resp = await api("/jukebox/cover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(opts),
    });
    (resp.batch || [resp.id]).forEach((id) => trackJob(id));
    document.querySelector('[data-tab="create"]').click();
    toast("Cover pressing started!");
  } catch (e) { toast(e.message, true); }
});

/* cover-strength slider label */
$("cover-keep").addEventListener("input", () => {
  $("keep-label").textContent = `${Math.round(Number($("cover-keep").value) * 100)}%`;
});

/* ================= title rack ================= */
let rackSongs = [];
const RACK_COLS = "ABCDEFGHJKLMNP"; // jukebox strips skip I and O

async function loadRack() {
  try {
    const data = await api("/api/sessions?sort=newest&offset=0");
    // uploads have neither caption nor lyrics — they're cover source material,
    // not creations, and they must not appear as playable records
    rackSongs = (data.sessions || []).filter(
      (s) => (s.status === "complete" || s.status === "stopped") && (s.caption || "").trim()
    );
    renderRack();
  } catch { /* service down */ }
}

function renderRack() {
  const rack = $("title-rack");
  const starredOnly = $("star-filter").checked;
  rack.innerHTML = "";
  const visible = rackSongs.filter((s) => !starredOnly || s.rating === 1);
  if (!visible.length) {
    rack.innerHTML = `<p class="hint" style="padding:12px">${starredOnly ? "No starred records yet — tap the notch on a strip." : "No records pressed yet."}</p>`;
    return;
  }
  visible.forEach((s, i) => {
    const strip = document.createElement("div");
    strip.className = "title-strip" + (currentSong && currentSong.id === s.id ? " current" : "");
    const col = RACK_COLS[Math.floor(i / 9) % RACK_COLS.length];
    const row = (i % 9) + 1;
    strip.innerHTML = `
      <span class="strip-code">${col}${row}</span>
      <span class="strip-text">
        <span class="strip-title">${escapeHtml(s.title || "untitled")}</span>
        <span class="strip-caption">${escapeHtml(s.caption || "")}</span>
      </span>
      <span class="strip-time">${fmtTime(s.seconds || 0)}</span>
      <button class="strip-notch${s.rating === 1 ? " starred" : ""}" title="star this record">★</button>`;
    strip.querySelector(".strip-notch").addEventListener("click", async (e) => {
      e.stopPropagation();
      const starred = !e.currentTarget.classList.contains("starred");
      try {
        await api(`/api/sessions/${s.id}/song`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rating: starred ? 1 : 0 }),
        });
        s.rating = starred ? 1 : 0;
        renderRack();
      } catch (err) { toast(err.message, true); }
    });
    strip.addEventListener("click", () => playSong(s.id));
    rack.appendChild(strip);
  });
}

$("star-filter").addEventListener("change", renderRack);

// refresh the rack whenever the now-playing tab opens and when songs finish
document.querySelector('[data-tab="nowplaying"]').addEventListener("click", loadRack);
loadRack();

/* ================= create-tab mini player ================= */
function syncCreatePlayer() {
  const strip = $("create-playing");
  if (!currentSong || !player.src) {
    strip.classList.add("hidden");
    return;
  }
  strip.classList.remove("hidden");
  $("cp-title").textContent = $("np-title").textContent || "untitled";
  $("cp-toggle").textContent = player.paused ? "▶" : "⏸";
  strip.classList.toggle("paused", player.paused);
}
$("cp-toggle").addEventListener("click", () => {
  if (player.paused) player.play();
  else player.pause();
});
player.addEventListener("play", syncCreatePlayer);
player.addEventListener("pause", syncCreatePlayer);
player.addEventListener("ended", syncCreatePlayer);

