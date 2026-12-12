/* Hot Stepper — jukebox front-end logic */
"use strict";

const $ = (id) => document.getElementById(id);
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

/* ================= presets ================= */
const PRESETS = [
  { name: "🎷 Swing Jazz", caption: "Upbeat swing jazz, brass band, walking bass, sultry female vocal, 128 BPM" },
  { name: "🎸 Rockabilly", caption: "Rockabilly, slap upright bass, twangy electric guitar, energetic male vocal, 170 BPM" },
  { name: "🎹 Doo-Wop", caption: "1950s doo-wop, vocal harmony group, finger snaps, slow romantic, 72 BPM" },
  { name: "🎺 Soul", caption: "Classic Motown soul, horn section, tambourine, powerful female lead vocal, 112 BPM" },
  { name: "🤠 Country", caption: "Classic country western, pedal steel guitar, fiddle, heartfelt male vocal, 96 BPM" },
  { name: "🌊 Surf Rock", caption: "1960s surf rock instrumental, reverb-drenched guitar, driving drums, 150 BPM" },
  { name: "🎤 Blues", caption: "Chicago electric blues, harmonica, shuffle groove, gritty male vocal, 90 BPM" },
  { name: "💃 Disco", caption: "1970s disco, four-on-the-floor, string section, falsetto vocal, 118 BPM" },
  { name: "🛸 Synthwave", caption: "Synthwave, retro analog synths, gated reverb drums, neon night drive mood, 100 BPM" },
  { name: "🎻 Bluegrass", caption: "Bluegrass, fast banjo and mandolin, high lonesome vocal harmony, 140 BPM" },
];
PRESETS.forEach((p) => {
  const chip = document.createElement("button");
  chip.className = "preset-chip";
  chip.textContent = p.name;
  chip.addEventListener("click", () => {
    $("caption").value = p.caption;
    toast(`${p.name} loaded into the request slip`);
  });
  $("presets").appendChild(chip);
});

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
    await startGeneration(gatherOptions());
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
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
        refreshCoverSources();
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
async function refreshCoverSources() {
  try {
    const data = await api("/api/sessions?sort=newest&offset=0");
    const sel = $("cover-source");
    sel.innerHTML = "";
    (data.sessions || [])
      .filter((s) => s.status === "complete")
      .forEach((s) => {
        const opt = document.createElement("option");
        opt.value = s.id;
        opt.textContent = `${s.title || "untitled"} (${fmtTime(s.seconds)})`;
        sel.appendChild(opt);
      });
  } catch { /* service down */ }
}
refreshCoverSources();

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

async function generateCover(sourceId) {
  const opts = gatherOptions();
  opts.source_id = sourceId;
  opts.keep = coverKeep();
  const resp = await api("/jukebox/cover", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(opts),
  });
  const ids = resp.batch || [resp.id];
  ids.forEach((id) => trackJob(id));
  toast("Cover pressing started — transcribing & re-cutting!");
}

$("btn-cover").addEventListener("click", async () => {
  const id = $("cover-source").value;
  if (!id) return toast("Pick a song to cover first", true);
  try {
    await generateCover(id);
  } catch (e) {
    toast(e.message, true);
  }
});

$("btn-upload-cover").addEventListener("click", async () => {
  const file = $("upload-file").files[0];
  if (!file) return toast("Choose an audio file first", true);
  try {
    toast("Uploading to the stacks…");
    const uploaded = await api("/api/library/upload", {
      method: "POST",
      headers: { "X-Filename": encodeURIComponent(file.name), "Content-Type": file.type || "application/octet-stream" },
      body: file,
    });
    const id = uploaded.id || (uploaded.song && uploaded.song.id);
    if (!id) throw new Error("upload response missing id");
    toast("Uploaded! Transcribing score & cutting cover — this can take a minute…");
    await generateCover(id);
  } catch (e) {
    toast(e.message, true);
  }
});

/* ================= library ================= */
async function loadLibrary(offset = 0, append = false) {
  const q = encodeURIComponent($("search").value.trim());
  const sort = $("sort").value;
  try {
    const data = await api(`/api/sessions?q=${q}&sort=${sort}&offset=${offset}`);
    renderLibrary(data.sessions || [], append);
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
$("btn-refresh").addEventListener("click", () => { loadLibrary(); refreshCoverSources(); });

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

document.querySelector(".progress").addEventListener("click", (e) => {
  if (!player.duration) return;
  const rect = e.currentTarget.getBoundingClientRect();
  player.currentTime = ((e.clientX - rect.left) / rect.width) * player.duration;
});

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
