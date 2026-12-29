// The editor's page: project state, timeline, preview playback, panels and export dialog.
import * as E from './engine.js';

const $ = id => document.getElementById(id), body = document.body;
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const uid = () => Math.random().toString(36).slice(2, 10);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fmt = t => { t = Math.max(0, t); const m = Math.floor(t / 60); return `${m}:${String(Math.floor(t % 60)).padStart(2, '0')}`; };
const inClaude = !!window.claude?.use;

const PATHS = {
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3', redo: 'm15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
  play: 'M7 4.500v15l12-7.500z', pause: 'M7 5h3v14H7zM14 5h3v14h-3z', zout: 'M5 12h14', zin: 'M5 12h14M12 5v14',
  add: 'M4 5h16v14H4zM12 9v6M9 12h6', text: 'M5 7V5h14v2M12 5v14M9 19h6', music: 'M9 18V6l11-2v12M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  auto: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z', frame: 'M7 3v14h14M3 7h14v14', more: 'M5 12h.010M12 12h.010M19 12h.010', split: 'M12 3v18M8 7H4v10h4M16 7h4v10h-4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', speed: 'M4 17a8.500 8.500 0 1 1 16 0M12 14l4-5', vol: 'M4 10v4h4l5 4V6l-5 4zM17 9a4 4 0 0 1 0 6', look: 'M12 3a9 9 0 1 0 0 18zM12 3a9 9 0 0 1 0 18',
  left: 'M19 12H5M11 6l-6 6 6 6', right: 'M5 12h14M13 6l6 6-6 6', copy: 'M9 9h11v11H9zM5 15H4V4h11v1', fade: 'M3 6l9 6-9 6zM21 6l-9 6 9 6z', x: 'M6 6l12 12M18 6 6 18', edit: 'M4 20h4L19 9l-4-4L4 16z',
};
const ic = n => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[n]}"/></svg>`;
for (const n of ['undo', 'redo', 'play', 'zout', 'zin']) $(n).innerHTML = ic(n);

/* ---------- project ---------- */
const newCut = aspect => ({ aspect, clips: [], texts: [], music: null });
const blank = () => ({ v: 1, cur: 'long', media: {}, cuts: { long: newCut('16:9'), short: newCut('9:16') } });
let P = blank(), hist = [JSON.stringify(P)], hi = 0, sel = null, open = null, T = 0, pps = 40;
const R = new Map();                              // media id -> opened file, thumbnails, loudness
const cut = () => P.cuts[P.cur], total = () => E.totalLen(cut().clips);
const rt = c => R.get(c.media) || {}, envOf = c => { const r = rt(c); return r.env ? r : null; };
const clipSel = () => sel?.kind === 'clip' ? cut().clips.find(c => c.id === sel.id) : null;
const textSel = () => sel?.kind === 'text' ? cut().texts.find(c => c.id === sel.id) : null;
const makeClip = (id, m) => ({
  id: uid(), media: id, in: 0, out: m.kind === 'image' ? 4 : m.dur, speed: 1, vol: 1, x: 0, y: 0, zoom: 1, rot: 0, look: 'none', light: 0, fade: false,
  fit: P.cur === 'long' && m.h > m.w ? 'blur' : 'fill',
});

/** Keeps captions on the moment they were written for when clips before them are cut, moved or sped up. */
function followClips(was, now) {
  if (!was || JSON.stringify(was.clips) === JSON.stringify(now.clips) || !now.clips.length) return;
  const end = E.totalLen(now.clips);
  const move = t => {
    const L = was.clips.length && E.locate(was.clips, t); if (!L) return null;
    const src = L.clip.in + L.local * L.clip.speed; let at = 0, best = null, gap = Infinity;
    for (const c of now.clips) {
      if (c.media === L.clip.media) {
        const near = clamp(src, c.in, c.out), d = Math.abs(near - src) + (c.id === L.clip.id ? 0 : 1e-3);
        if (d < gap) { gap = d; best = at + (near - c.in) / c.speed; }
      }
      at += E.clipLen(c);
    }
    return best;
  };
  for (const t of now.texts) {
    const o = was.texts.find(x => x.id === t.id); if (!o || o.start !== t.start || o.end !== t.end) continue;
    const a = move(t.start) ?? Math.min(t.start, Math.max(0, end - 0.5)), b = move(t.end - 0.001);
    t.end = b != null && b > a + 0.3 && b - a <= (t.end - t.start) * 4 ? b : Math.min(Math.max(end, a + 0.3), a + t.end - t.start); t.start = a;
  }
}

function commit() {
  followClips(JSON.parse(hist[hi]).cuts[P.cur], cut());
  const s = JSON.stringify(P);
  if (s !== hist[hi]) { hist = hist.slice(Math.max(0, hi - 80), hi + 1); hist.push(s); hi = hist.length - 1; save(); }
  render();
}
function travel(d) {
  if (!hist[hi + d]) return;
  const cur = P.cur; hi += d; const media = P.media; P = JSON.parse(hist[hi]); P.media = { ...media, ...P.media }; P.cur = cur;
  sel = null; open = null; save(); render(); seek(Math.min(T, total()));
}

/* ---------- saving on this device ---------- */
let db = null, saveT;
const idb = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
async function openDb() {
  const r = indexedDB.open('dropcut', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('files'); r.result.createObjectStore('state'); };
  db = await idb(r);
}
const store = (n, mode = 'readwrite') => db.transaction(n, mode).objectStore(n);
function save() { clearTimeout(saveT); saveT = setTimeout(() => { if (db) idb(store('state').put(JSON.stringify(P), 'project')).catch(() => {}); }, 300); }
let warned = false;
async function keepFile(id, file) {
  if (!db) return;
  try {
    const e = await navigator.storage?.estimate?.();
    if (e?.quota && file.size > (e.quota - e.usage) * 0.6) throw 0;
    await idb(store('files').put(file, id));
  } catch { if (!warned) { warned = true; toast('Too big to keep on this device. If you reload, add the same files again to carry on.'); } }
}
async function restore() {
  try { await openDb(); } catch { return; }
  try {
    const s = await idb(store('state', 'readonly').get('project')); if (!s || R.size) return;
    const saved = JSON.parse(s); if (saved.v !== 1 || !Object.keys(saved.media).length) return;
    P = saved; hist = [JSON.stringify(P)]; hi = 0; render();
    let missing = 0;
    for (const id of Object.keys(P.media)) {
      const f = await idb(store('files', 'readonly').get(id)).catch(() => null);
      if (f) try { await load(id, f, P.media[id]); render(); } catch { missing++; } else missing++;
    }
    render(); seek(0);
    if (missing) toast(`${missing} file${missing > 1 ? 's are' : ' is'} no longer stored here. Add the same file${missing > 1 ? 's' : ''} again to carry on.`);
  } catch (e) { console.warn('Could not restore', e); }
}

/* ---------- adding files ---------- */
const kindOf = f => /\.srt$/i.test(f.name) ? 'srt' : f.type.startsWith('image/') ? 'image' : f.type.startsWith('audio/') || /\.(mp3|m4a|wav|aac|ogg|flac)$/i.test(f.name) ? 'audio' : 'video';

async function load(id, file, m) {
  const r = { file, thumbs: [] };
  if (m.kind === 'image') {
    const im = new Image(); im.src = URL.createObjectURL(file); await im.decode();
    const k = Math.min(1, 3840 / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    URL.revokeObjectURL(im.src); r.img = c; m.w = c.width; m.h = c.height; m.dur = 3600;
    const th = document.createElement('canvas'); th.height = 112; th.width = Math.max(1, Math.round(112 * c.width / c.height)); th.getContext('2d').drawImage(c, 0, 0, th.width, 112); r.thumbs = [{ t: 0, c: th }];
  } else if (m.kind === 'audio') {
    r.audioBuf = await new OfflineAudioContext(2, 1, E.RATE).decodeAudioData(await file.arrayBuffer()); m.dur = r.audioBuf.duration;
  } else {
    Object.assign(r, await E.openVideo(file)); m.dur = r.dur; m.w = r.w; m.h = r.h; m.sound = !!r.audio; r.url = URL.createObjectURL(file);
    analyse(r, m);
  }
  R.set(id, r);
}
let queue = Promise.resolve();
function analyse(r, m) {
  r.ready = queue = queue.then(async () => {
    if (r.audio) try { r.env = await E.makeEnvelope(r, m.dur); r.level = E.talkLevel(r.env); } catch (e) { console.warn('No loudness', e); }
    drawClips();
    try { await E.makeThumbs(r, m.dur, drawClips); } catch (e) { console.warn('No thumbnails', e); }
  });
}

async function addFiles(files) {
  files = [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (!files.length) return;
  stop(); toast(files.length > 1 ? `Reading ${files.length} files…` : 'Reading your file…', null, 60000);
  const bad = []; let added = 0, note = '';
  let at = cut().clips.length; const L = total() ? E.locate(cut().clips, T) : null;
  if (L && T < total() - 0.05) at = L.i + 1;
  for (const f of files) {
    const kind = kindOf(f);
    try {
      if (kind === 'srt') { note = importSrt(await f.text()); added++; continue; }
      const old = Object.entries(P.media).find(([, m]) => m.name === f.name && m.size === f.size);
      const id = old?.[0] || uid(), m = old?.[1] || { name: f.name, size: f.size, kind };
      const lost = old && !R.has(id);
      if (!R.has(id)) { await load(id, f, m); P.media[id] = m; keepFile(id, f); }
      if (lost && Object.values(P.cuts).some(c => c.clips.some(k => k.media === id) || c.music?.media === id)) { added++; continue; }
      if (kind === 'audio') { cut().music = { media: id, vol: 0.4, offset: 0, fade: true, duck: true }; note = 'Music added. It gets quieter when someone talks.'; }
      else cut().clips.splice(at++, 0, makeClip(id, m));
      added++; render();
    } catch (e) { console.warn(f.name, e); bad.push(`${f.name}: ${kind === 'video' ? (/unsupported|unrecogni/i.test(e.message) ? "this isn't a video file the browser can read" : e.message) : "can't be opened here"}`); }
  }
  commit(); if (T === 0) seek(0); else seek(T);
  if (bad.length) toast(`Skipped ${bad.join('; ')}`, null, 9000); else if (note) toast(note); else hideToast();
}

function importSrt(s) {
  const sec = x => { const [h, m, r] = x.replace(',', '.').split(':'); return h * 3600 + m * 60 + +r; }; let n = 0;
  for (const b of s.replace(/\r/g, '').split(/\n\n+/)) {
    const m = b.match(/(\d+:\d+:\d+[,.]\d+)\s*-->\s*(\d+:\d+:\d+[,.]\d+)[^\n]*\n([\s\S]+)/); if (!m) continue;
    cut().texts.push(makeText(m[3].replace(/<[^>]+>/g, '').trim(), sec(m[1]), sec(m[2]))); n++;
  }
  if (!n) throw new Error('no captions found');
  return `${n} captions added.`;
}
const makeText = (text, start, end) => ({ id: uid(), text, start, end, x: 0.5, y: P.cur === 'short' ? 0.68 : 0.86, size: P.cur === 'short' ? 8 : 7, style: 'outline' });

/* ---------- preview ---------- */
const view = $('view'), vx = view.getContext('2d', { alpha: false });
let playing = false, ac = null, musicNode = null, musicVol = null, wall = 0, boxes = [], unlocked = false;
const players = [0, 1].map(() => {
  const v = document.createElement('video'); v.playsInline = true; v.preload = 'auto'; v.setAttribute('playsinline', '');
  const p = { v, clip: null, media: null, want: null, gain: null };
  const landed = () => { if (p.want != null && Math.abs(v.currentTime - p.want) > 0.03 && !v.seeking) { const w = p.want; p.want = null; v.currentTime = w; } else if (!v.seeking) { p.want = null; if (!playing) paint(); } };
  v.addEventListener('seeked', landed); v.addEventListener('loadeddata', landed);
  return p;
});

function playerFor(clip, keep) {
  let p = players.find(p => p.clip === clip.id && p.media === clip.media);
  if (!p) {
    p = players.find(q => q !== keep && q.media === clip.media) || players.find(q => q !== keep);
    p.clip = clip.id; p.v.pause();
    if (p.media !== clip.media) { p.media = clip.media; p.want = null; p.v.src = rt(clip).url; }
    aim(p, clip.in);
  }
  p.v.defaultPlaybackRate = p.v.playbackRate = clip.speed;
  return p;
}
function aim(p, t) {
  if (Math.abs(p.v.currentTime - t) < 0.005 && !p.v.seeking && p.v.readyState > 1) return;
  if (p.v.seeking || p.v.readyState < 1) p.want = t; else { p.want = null; p.v.currentTime = t; }
}

function paint(live) {
  const c = cut(), W = view.width, H = view.height, L = c.clips.length ? E.locate(c.clips, T) : null;
  if (!L) { vx.fillStyle = '#000'; vx.fillRect(0, 0, W, H); boxes = []; return; }
  const r = rt(L.clip); let src = null, sw, sh;
  if (r.img) { src = r.img; sw = src.width; sh = src.height; }
  else if (r.url) {
    const p = players.find(p => p.clip === L.clip.id);
    if (p && p.v.readyState > 1 && !p.v.seeking) { src = p.v; sw = src.videoWidth; sh = src.videoHeight; }
    else if (live || (p && p.v.readyState > 1)) return;            // keep the last frame until the next is ready
    else { const at = L.clip.in + L.local * L.clip.speed, th = r.thumbs.reduce((b, x) => !b || Math.abs(x.t - at) < Math.abs(b.t - at) ? x : b, null); if (th) { src = th.c; sw = src.width; sh = src.height; } }
  }
  if (src) E.drawClip(vx, W, H, src, sw, sh, L.clip, E.fadeAt(c.clips, L.i, L.local)); else { vx.fillStyle = '#000'; vx.fillRect(0, 0, W, H); }
  boxes = [];
  for (const tx of c.texts) if ((T >= tx.start && T < tx.end) || (sel?.id === tx.id && !playing)) {
    const b = E.drawText(vx, W, H, tx); boxes.push([tx, b]);
    if (sel?.id === tx.id && !playing) { vx.strokeStyle = '#f0432a'; vx.lineWidth = W / 320 + 1; vx.strokeRect(b.x - 8, b.y - 4, b.w + 16, b.h + 8); }
  }
}
function tick() { $('clock').textContent = `${fmt(T)} / ${fmt(total())}`; }

function seek(t, scroll = true) {
  T = clamp(t, 0, total());
  const L = cut().clips.length ? E.locate(cut().clips, T) : null;
  if (L && rt(L.clip).url) aim(playerFor(L.clip), Math.min(L.clip.in + L.local * L.clip.speed, L.clip.out - 0.02));
  if (scroll) scrollTo(T);
  tick(); paint();
}

function startMusic() {
  stopMusic(); const m = cut().music, b = m && R.get(m.media)?.audioBuf; if (!b || !ac) return;
  musicNode = ac.createBufferSource(); musicNode.buffer = b; musicNode.loop = true; musicVol = ac.createGain(); musicVol.gain.value = 0;
  musicNode.connect(musicVol).connect(ac.destination); musicNode.start(0, (T + m.offset) % b.duration);
  musicNode.t0 = ac.currentTime - T;
}
function stopMusic() { try { musicNode?.stop(); } catch {} musicNode = null; }

async function play() {
  if (!cut().clips.length || playing) return;
  if (T > total() - 0.05) seek(0);
  if (!ac) {
    ac = new (window.AudioContext || window.webkitAudioContext)();
    for (const p of players) { p.gain = ac.createGain(); ac.createMediaElementSource(p.v).connect(p.gain).connect(ac.destination); }
  }
  ac.resume();
  playing = true; $('play').innerHTML = ic('pause'); $('play').setAttribute('aria-label', 'Pause');
  const L = E.locate(cut().clips, T), cur = rt(L.clip).url ? playerFor(L.clip) : null;
  if (!unlocked) {   // iPhones only allow sound from players that were started by a tap
    unlocked = true;
    for (const p of players) if (p !== cur && p.v.src) p.v.play().then(() => { if (p.clip !== E.locate(cut().clips, T)?.clip.id) p.v.pause(); }).catch(() => {});
  }
  cur?.v.play().catch(e => { if (e.name === 'NotAllowedError') stop(); });
  startMusic(); wall = performance.now(); requestAnimationFrame(loop);
}
function stop() {
  if (!playing) return;
  playing = false; players.forEach(p => p.v.pause()); stopMusic(); $('play').innerHTML = ic('play'); $('play').setAttribute('aria-label', 'Play'); paint();
}
function loop(now) {
  if (!playing) return;
  const clips = cut().clips, L = E.locate(clips, T), c = L.clip, len = E.clipLen(c), dt = Math.min(0.1, (now - wall) / 1000); wall = now;
  let p = null, local;
  if (rt(c).url) {
    p = playerFor(c);
    if (p.want != null && !p.v.seeking && p.v.readyState) { const w = p.want; p.want = null; p.v.currentTime = w; }
    if (p.v.paused && !p.v.ended) p.v.play().catch(() => {});
    local = p.v.seeking || p.want != null ? L.local : p.v.ended ? len : (p.v.currentTime - c.in) / c.speed;
    if (p.v.currentTime >= c.out - 0.012 && !p.v.seeking) local = len;
    p.gain.gain.value = c.vol * (1 - E.fadeAt(clips, L.i, clamp(local, 0, len)));
  } else local = L.local + dt;
  local = clamp(local, 0, len);
  const next = clips[L.i + 1];
  if (next && len - local < 1.5 && rt(next).url) playerFor(next, p);
  if (local >= len - 1e-4) {
    if (!next) { T = total(); stop(); scrollTo(T); tick(); return; }
    p?.v.pause(); T = L.start + len + 1e-4;
    if (rt(next).url) { const q = playerFor(next, p); q.gain.gain.value = next.vol; q.v.play().catch(() => {}); }
  } else T = L.start + local;
  if (musicNode && cut().music) {
    musicVol.gain.setTargetAtTime(E.musicGain(cut(), T, total(), envOf), ac.currentTime, 0.06);
    if (Math.abs(ac.currentTime - musicNode.t0 - T) > 0.2) startMusic();
  }
  paint(true); scrollTo(T); tick(); requestAnimationFrame(loop);
}

/* Drag on the picture: moves a caption, or re-centres the selected clip. */
const pt = e => { const r = view.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
let grab = null;
view.addEventListener('pointerdown', e => {
  const [x, y] = pt(e); stop();
  const hit = boxes.findLast(([, b]) => x * view.width > b.x - 20 && x * view.width < b.x + b.w + 20 && y * view.height > b.y - 15 && y * view.height < b.y + b.h + 15);
  const o = hit ? hit[0] : E.locate(cut().clips, T)?.clip; if (!o) return;
  grab = { o, text: !!hit, x, y, ox: o.x, oy: o.y, moved: false }; view.setPointerCapture(e.pointerId);
});
view.addEventListener('pointermove', e => {
  if (!grab) return; const [x, y] = pt(e), dx = x - grab.x, dy = y - grab.y, o = grab.o;
  if (!grab.moved && Math.hypot(dx * view.clientWidth, dy * view.clientHeight) < 5) return; grab.moved = true;
  if (grab.text) { o.x = clamp(grab.ox + dx, 0.05, 0.95); if (Math.abs(o.x - 0.5) < 0.02) o.x = 0.5; o.y = clamp(grab.oy + dy, 0.03, 0.97); }
  else {
    const m = P.media[o.media], turned = o.rot % 180 !== 0, ew = turned ? m.h : m.w, eh = turned ? m.w : m.h, W = view.width, H = view.height;
    const s = (o.fit === 'fill' ? Math.max(W / ew, H / eh) : Math.min(W / ew, H / eh)) * o.zoom, ax = Math.abs(ew * s - W) / 2, ay = Math.abs(eh * s - H) / 2;
    if (ax > 2) o.x = clamp(grab.ox + dx * W / ax, -1, 1); if (ay > 2) o.y = clamp(grab.oy + dy * H / ay, -1, 1);
  }
  paint();
});
const drop = () => { if (!grab) return; const g = grab; grab = null; if (g.moved) commit(); else pick(g.text ? 'text' : 'clip', g.o.id); };
view.addEventListener('pointerup', drop); view.addEventListener('pointercancel', drop);

/* ---------- timeline ---------- */
const tl = $('tl'); let pad = 200, expect = 0;
function scrollTo(t) { tl.scrollLeft = t * pps; expect = tl.scrollLeft; }
tl.addEventListener('scroll', () => { if (playing || drag || Math.abs(tl.scrollLeft - expect) < 1.5) return; expect = tl.scrollLeft; seek(tl.scrollLeft / pps, false); });
for (const ev of ['pointerdown', 'wheel']) tl.addEventListener(ev, stop, { passive: true });
tl.addEventListener('wheel', e => { e.preventDefault(); if (e.ctrlKey || e.metaKey) zoom(e.deltaY > 0 ? 0.88 : 1.14); else tl.scrollLeft += e.deltaX + e.deltaY; }, { passive: false });
function zoom(k) { const t = T; pps = clamp(pps * k, Math.min(2, (tl.clientWidth * 0.8) / Math.max(1, total())), 240); render(); scrollTo(t); }
function fitZoom() { pps = clamp(tl.clientWidth * 0.85 / Math.max(1, total()), 1, 60); }

function render() {
  const c = cut(), has = Object.keys(P.media).length > 0;
  body.classList.toggle('empty', !has);
  if (sel && !clipSel() && !textSel() && sel.kind !== 'music') { sel = null; }
  if (!sel && open && !['add', 'auto', 'frame', 'more'].includes(open)) open = null;
  for (const k of ['long', 'short']) $('tab-' + k).setAttribute('aria-selected', k === P.cur);
  const [W, H] = E.sizeFor(c.aspect, 720); if (view.width !== W || view.height !== H) { view.width = W; view.height = H; }
  layout();
  $('undo').disabled = hi === 0; $('redo').disabled = hi >= hist.length - 1; $('export').disabled = !c.clips.length;
  $('hint').textContent = !c.clips.length && has ? (P.cur === 'short' ? 'Your short is empty. Tap Auto edit to make one.' : 'Tap Add to put clips here.') : '';
  T = Math.min(T, total()); tick(); paint(); renderTimeline(); renderTools(); renderPanel();
}
function layout() {
  const s = $('stage').getBoundingClientRect(), k = Math.min((s.width) / view.width, (s.height) / view.height);
  view.style.width = view.width * k + 'px'; view.style.height = view.height * k + 'px';
  const w = Math.floor(tl.clientWidth / 2); if (w && w !== pad) { pad = w; tl.style.setProperty('--pad', w + 'px'); scrollTo(T); }
}
new ResizeObserver(() => { layout(); paint(); }).observe($('stage'));
new ResizeObserver(() => { layout(); }).observe(tl);

function renderTimeline() {
  const c = cut(), D = total();
  $('track').style.minWidth = D * pps + pad * 2 + 'px';
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find(s => s * pps >= 64) || 1200; let r = '';
  for (let t = 0; t <= D + 0.001; t += step) r += `<span style="left:${t * pps}px">${step < 1 && t % 1 ? t.toFixed(1) : fmt(t)}</span>`;
  $('ruler').innerHTML = r;
  $('clips').innerHTML = c.clips.map((k, i) => {
    const m = P.media[k.media], tag = [!R.has(k.media) && 'Missing file', k.speed !== 1 && k.speed + '×', k.vol === 0 && m.sound && 'Muted', k.fade && 'Fade'].filter(Boolean).join(', '), on = sel?.id === k.id;
    return `<div class="c${on ? ' sel' : ''}" data-id="${k.id}" role="button" tabindex="0" aria-label="Clip ${i + 1}, ${esc(m.name)}, ${E.clipLen(k).toFixed(1)} seconds" style="width:${E.clipLen(k) * pps}px"><canvas></canvas>${tag ? `<span class="tag"${on ? ' style="left:27px"' : ''}>${esc(tag)}</span>` : ''}${on ? '<i class="h l"></i><i class="h r"></i>' : ''}</div>`;
  }).join('');
  const lanes = []; let tx = '';
  for (const t of [...c.texts].sort((a, b) => a.start - b.start)) {
    let l = lanes.findIndex(e => e <= t.start + 0.001); if (l < 0) l = lanes.length; lanes[l] = t.end;
    const on = sel?.id === t.id;
    tx += `<div class="t${on ? ' sel' : ''}" data-id="${t.id}" role="button" tabindex="0" style="left:${t.start * pps}px;top:${l * 32}px;width:${Math.max(10, (t.end - t.start) * pps)}px">${on ? '<i class="h l"></i><i class="h r"></i>' : ''}${esc(t.text || 'Text')}</div>`;
  }
  $('texts').innerHTML = tx; $('texts').style.height = lanes.length ? Math.min(3, lanes.length) * 32 + 'px' : 0;
  const mu = $('music'); mu.className = sel?.kind === 'music' ? 'sel' : ''; mu.style.width = D * pps + 'px';
  mu.textContent = c.music ? (R.has(c.music.media) ? '' : 'Missing: ') + P.media[c.music.media].name : '';
  drawClips();
}
function drawClips() {
  for (const el of $('clips').children) {
    const k = cut().clips.find(c => c.id === el.dataset.id); if (!k) continue;
    const r = rt(k), cv = el.firstChild, w = E.clipLen(k) * pps, h = el.clientHeight || 64;
    cv.width = Math.max(1, Math.min(4000, Math.round(w * 1.5))); cv.height = Math.round(h * 1.5); const x = cv.getContext('2d'), sx = cv.width / w, sy = cv.height / h;
    if (r.thumbs?.length) {
      const tw = Math.max(18, h * r.thumbs[0].c.width / r.thumbs[0].c.height);
      for (let px = 0; px < w; px += tw) {
        const at = k.in + (px + tw / 2) / pps * k.speed, th = r.thumbs.reduce((b, y) => Math.abs(y.t - at) < Math.abs(b.t - at) ? y : b);
        x.drawImage(th.c, px * sx, 0, tw * sx, cv.height);
      }
    }
    if (r.env && k.vol > 0) {
      x.fillStyle = 'rgba(0,0,0,.45)'; x.fillRect(0, cv.height * 0.68, cv.width, cv.height); x.fillStyle = '#fff';
      for (let px = 0; px < w; px += 3) {
        const a = Math.floor((k.in + px / pps * k.speed) * E.ENV_HZ), b = Math.max(a + 1, Math.floor((k.in + (px + 3) / pps * k.speed) * E.ENV_HZ)); let v = 0;
        for (let i = a; i < b; i++) v = Math.max(v, r.env[i] || 0);
        const bh = Math.min(1, v * 2.6 * k.vol) * h * 0.3; x.fillRect(px * sx, cv.height - bh * sy, 2 * sx, bh * sy);
      }
    }
  }
}

function pick(kind, id) {
  if (sel?.id === id && sel?.kind === kind) { sel = null; open = null; }
  else { sel = { kind, id }; open = kind === 'clip' ? null : kind; }
  render();
}

let drag = null, hold = null, lastTap = 0;
tl.addEventListener('pointerdown', e => {
  if (e.button) return;
  const h = e.target.closest('.h'), c = e.target.closest('.c'), t = e.target.closest('.t');
  if (h) {
    const o = c ? clipSel() : textSel(); if (!o) return;
    drag = { type: 'trim', side: h.classList.contains('l') ? 'l' : 'r', o, clip: !!c, x: e.clientX, a: c ? o.in : o.start, b: c ? o.out : o.end, sl: tl.scrollLeft, el: c || t };
    tl.setPointerCapture(e.pointerId); return;
  }
  if (t && sel?.id === t.dataset.id) { drag = { type: 'text', o: textSel(), x: e.clientX, a: textSel().start, el: t, moved: false }; tl.setPointerCapture(e.pointerId); return; }
  hold = { x: e.clientX, y: e.clientY, sl: tl.scrollLeft, target: e.target, c, mouse: e.pointerType === 'mouse', id: e.pointerId, moved: false };
  if (c && !hold.mouse) hold.timer = setTimeout(() => { if (hold) lift(hold); }, 380);
});
function lift(h) { drag = { type: 'move', id: h.c.dataset.id, el: h.c, x: h.x }; h.c.classList.add('drag'); navigator.vibrate?.(12); hold = null; }
tl.addEventListener('touchmove', e => { if (drag) e.preventDefault(); }, { passive: false });
tl.addEventListener('contextmenu', e => e.preventDefault());
tl.addEventListener('pointermove', e => {
  if (hold) {
    const far = Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 6;
    if (far && !hold.moved) { hold.moved = true; clearTimeout(hold.timer); if (hold.mouse) { tl.setPointerCapture(hold.id); if (hold.c) lift(hold); } }
    if (hold?.moved && hold.mouse) tl.scrollLeft = hold.sl - (e.clientX - hold.x);
    if (hold) return;
  }
  if (!drag) return;
  const dx = (e.clientX - drag.x) / pps, o = drag.o;
  if (drag.type === 'trim' && drag.clip) {
    const m = P.media[o.media], min = 0.1 * o.speed;
    if (drag.side === 'l') { o.in = clamp(drag.a + dx * o.speed, 0, o.out - min); if (m.kind === 'image') o.in = Math.max(0, o.in); tl.scrollLeft = expect = drag.sl - (o.in - drag.a) / o.speed * pps; }
    else o.out = clamp(drag.b + dx * o.speed, o.in + min, m.dur);
    drag.el.style.width = E.clipLen(o) * pps + 'px';
    let start = 0; for (const k of cut().clips) { if (k === o) break; start += E.clipLen(k); }
    seek(drag.side === 'l' ? start : start + E.clipLen(o) - 0.03, false);
  } else if (drag.type === 'trim') {
    if (drag.side === 'l') o.start = clamp(drag.a + dx, 0, o.end - 0.2); else o.end = clamp(drag.b + dx, o.start + 0.2, Math.max(total(), o.start + 0.2));
    drag.el.style.left = o.start * pps + 'px'; drag.el.style.width = (o.end - o.start) * pps + 'px'; paint();
  } else if (drag.type === 'text') {
    if (Math.abs(e.clientX - drag.x) > 4) drag.moved = true; if (!drag.moved) return;
    const len = o.end - o.start; o.start = clamp(drag.a + dx, 0, Math.max(0, total() - len)); o.end = o.start + len; drag.el.style.left = o.start * pps + 'px';
  } else if (drag.type === 'move') {
    const r = tl.getBoundingClientRect(); if (e.clientX < r.left + 40) tl.scrollLeft -= 12; if (e.clientX > r.right - 40) tl.scrollLeft += 12;
    const els = [...$('clips').children]; els.forEach(x => x.classList.remove('before', 'after')); drag.to = null;
    let i = els.findIndex(x => { const b = x.getBoundingClientRect(); return e.clientX < b.left + b.width / 2; }); if (i < 0) i = els.length;
    drag.to = i; if (els[i]) els[i].classList.add('before'); else els.at(-1)?.classList.add('after');
  }
});
function release(e) {
  const h = hold, d = drag; hold = null; drag = null; clearTimeout(h?.timer);
  if (h && !h.moved && e.type === 'pointerup') {
    const c = h.target.closest('.c'), t = h.target.closest('.t');
    if (c) pick('clip', c.dataset.id); else if (t) pick('text', t.dataset.id); else if (h.target.closest('#music')) pick('music', 'music');
    else if (h.target.closest('#ruler')) seek((tl.scrollLeft + e.clientX - tl.getBoundingClientRect().left - pad) / pps);
    else if (sel) { sel = null; open = null; render(); }
  }
  if (!d) return;
  if (d.type === 'text' && !d.moved) { pick('text', d.o.id); return; }
  if (d.type === 'move') {
    const cs = cut().clips, from = cs.findIndex(c => c.id === d.id); let to = d.to ?? from; if (to > from) to--;
    cs.splice(to, 0, cs.splice(from, 1)[0]); sel = { kind: 'clip', id: d.id };
  }
  commit(); seek(clamp(tl.scrollLeft / pps, 0, total()));
}
tl.addEventListener('pointerup', release); tl.addEventListener('pointercancel', release);

/* ---------- tools and panels ---------- */
const setOpen = n => { open = open === n ? null : n; render(); };
const A = {
  add() { $('pick').click(); },
  auto() { setOpen('auto'); }, frame() { setOpen('frame'); }, more() { setOpen('more'); }, speed() { setOpen('speed'); }, vol() { setOpen('vol'); }, look() { setOpen('look'); }, text() { setOpen('text'); },
  close() { open = null; if (sel?.kind !== 'clip') sel = null; render(); },
  done() { sel = null; open = null; render(); },
  newtext() { const s = Math.min(T, Math.max(0, total() - 0.5)), t = makeText('Your text', s, Math.min(s + 3, Math.max(total(), s + 0.5))); cut().texts.push(t); sel = { kind: 'text', id: t.id }; open = 'text'; commit(); const a = $('f-text'); a?.focus(); a?.select(); },
  split() {
    const c = cut(), L = E.locate(c.clips, T); if (!L) return;
    const at = L.clip.in + L.local * L.clip.speed; if (at - L.clip.in < 0.1 || L.clip.out - at < 0.1) return toast('Move the playhead to the middle of a clip to split it.');
    const b = { ...L.clip, id: uid(), in: at, fade: false }; L.clip.out = at; c.clips.splice(L.i + 1, 0, b); sel = { kind: 'clip', id: b.id }; commit(); seek(T);
  },
  del() {
    const c = cut();
    if (sel?.kind === 'text') c.texts = c.texts.filter(t => t.id !== sel.id); else if (sel?.kind === 'music') c.music = null;
    else if (sel) { const at = c.clips.findIndex(k => k.id === sel.id); T = Math.min(T, E.totalLen(c.clips.slice(0, at)) + (T < E.totalLen(c.clips.slice(0, at)) ? 0 : 1e-4)); c.clips.splice(at, 1); }
    sel = null; open = null; commit(); seek(T);
  },
  copy() { const c = cut(), i = c.clips.findIndex(k => k.id === sel?.id); if (i < 0) return; const n = { ...c.clips[i], id: uid() }; c.clips.splice(i + 1, 0, n); sel = { kind: 'clip', id: n.id }; commit(); },
  left() { shift(-1); }, right() { shift(1); },
  fade() { const c = clipSel(); c.fade = !c.fade; commit(); toast(c.fade ? 'This clip now fades in from the one before.' : 'Fade removed.'); },
  mute() { const c = clipSel(); c.vol = c.vol ? 0 : 1; commit(); },
  rot() { const c = clipSel(); c.rot = (c.rot + 90) % 360; commit(); },
  center() { const c = clipSel() || E.locate(cut().clips, T).clip; c.x = c.y = 0; c.zoom = 1; commit(); },
  async pauses() {
    const c = cut(), before = total(), btn = $('b-pauses'); if (btn) btn.disabled = true;
    toast('Listening for pauses…', null, 60000); await Promise.all(c.clips.map(k => rt(k).ready));
    let n = 0; const out = [];
    for (const k of c.clips) { const e = envOf(k), parts = e && k.vol > 0 ? E.cutPauses(k, e.env) : null; if (!parts) out.push(k); else { n++; parts.forEach(([a, b], i) => out.push({ ...k, id: i ? uid() : k.id, in: a, out: b, fade: i ? false : k.fade })); } }
    if (!n) { render(); return toast('No clear pauses found. Steady background noise can hide them.'); }
    c.clips = out; sel = null; open = null; commit(); seek(0); toast(`Pauses removed. ${Math.round(before - total())} seconds shorter.`, 'Undo');
  },
  tolong() { copyCut('short', 'long'); }, toshort() { copyCut('long', 'short'); },
  async wipe() {
    stop(); if (!A.sure) { A.sure = true; $('b-wipe').firstChild.textContent = 'Tap again to clear everything'; setTimeout(() => { A.sure = false; if (open === 'more') renderPanel(); }, 4000); return; }
    A.sure = false; for (const r of R.values()) if (r.url) URL.revokeObjectURL(r.url); R.clear(); players.forEach(p => { p.v.removeAttribute('src'); p.v.load(); p.clip = p.media = null; });
    P = blank(); hist = [JSON.stringify(P)]; hi = 0; sel = null; open = null; T = 0;
    if (db) { store('files').clear(); store('state').clear(); } render();
  },
};
function shift(d) { const cs = cut().clips, i = cs.findIndex(c => c.id === sel?.id), j = i + d; if (i < 0 || j < 0 || j >= cs.length) return; [cs[i], cs[j]] = [cs[j], cs[i]]; commit(); seek(E.totalLen(cs.slice(0, j)) + 0.01); }
function reframe(c, to) { const m = P.media[c.media]; return { ...c, id: uid(), x: 0, y: 0, zoom: 1, fit: to === 'long' && m.h > m.w ? 'blur' : 'fill' }; }
function copyCut(from, to) {
  const s = P.cuts[from]; if (!s.clips.length) return toast(`The ${from} cut is empty.`);
  P.cuts[to] = { ...P.cuts[to], clips: s.clips.map(c => reframe(c, to)), texts: s.texts.map(t => ({ ...t, id: uid() })), music: s.music && { ...s.music } };
  P.cur = to; sel = null; open = null; fitZoom(); commit(); seek(0); toast(`Copied into your ${to} cut.`, 'Undo');
}
async function autoShort(sec) {
  const s = P.cuts.long.clips.length ? P.cuts.long : cut(); if (!s.clips.length) return toast('Add some videos first.');
  toast('Finding the liveliest moments…', null, 60000); await Promise.all(s.clips.map(k => rt(k).ready));
  P.cuts.short.clips = E.pickHighlights(s.clips, c => envOf(c)?.env, sec).map(c => ({ ...reframe(c, 'short'), fade: false })); P.cuts.short.texts = [];
  P.cur = 'short'; sel = null; open = null; fitZoom(); commit(); seek(0); toast(`Your ${Math.round(total())}-second short is ready to tweak.`, 'Undo');
}

const tool = (a, icon, label, off) => `<button data-a="${a}"${off ? ' disabled' : ''}${open === a ? ' class="on"' : ''}>${ic(icon)}${label}</button>`;
function renderTools() {
  const c = cut(), i = c.clips.findIndex(k => k.id === sel?.id), none = !c.clips.length; let h;
  if (sel?.kind === 'clip') h = tool('done', 'x', 'Done') + tool('split', 'split', 'Split') + tool('del', 'trash', 'Delete') + tool('speed', 'speed', 'Speed') + tool('vol', 'vol', 'Volume', !P.media[c.clips[i].media].sound) + tool('frame', 'frame', 'Frame') + tool('look', 'look', 'Look') + tool('fade', 'fade', 'Fade') + tool('left', 'left', 'Earlier', i === 0) + tool('right', 'right', 'Later', i === c.clips.length - 1) + tool('copy', 'copy', 'Duplicate');
  else if (sel?.kind === 'text') h = tool('done', 'x', 'Done') + tool('text', 'edit', 'Edit') + tool('del', 'trash', 'Delete');
  else if (sel?.kind === 'music') h = tool('done', 'x', 'Done') + tool('del', 'trash', 'Remove');
  else h = tool('add', 'add', 'Add') + tool('auto', 'auto', 'Auto edit') + tool('split', 'split', 'Split', none) + tool('newtext', 'text', 'Text', none) + tool('song', 'music', 'Music', none) + tool('frame', 'frame', 'Format') + tool('more', 'more', 'More');
  const el = $('tools'), s = el.scrollLeft; el.innerHTML = h; el.scrollLeft = s;
}
A.song = () => { const p = $('pick'), a = p.accept; p.accept = 'audio/*'; p.click(); setTimeout(() => { p.accept = a; }, 500); };

const range = (id, label, min, max, step, v, show) => `<label class="row"><span>${label}<output id="o-${id}">${show(v)}</output></span><input type="range" id="f-${id}" min="${min}" max="${max}" step="${step}" value="${v}"></label>`;
const chips = (name, opts, cur) => `<div class="chips">${opts.map(([v, l]) => `<button data-set="${name}" data-v="${esc(v)}" aria-pressed="${String(v) === String(cur)}">${l}</button>`).join('')}</div>`;
const pct = v => Math.round(v * 100) + '%', F = {};
function bind(id, fn, show) { const el = $('f-' + id); el.oninput = () => { fn(el.type === 'range' ? +el.value : el.type === 'checkbox' ? el.checked : el.value); if (show) $('o-' + id).textContent = show(+el.value); if (!playing) paint(); }; el.onchange = commit; }

function renderPanel() {
  const p = $('panel'); p.hidden = !open; if (!open) { p.dataset.k = ''; return; }
  const key = open + (sel?.id || ''), focus = p.contains(document.activeElement) ? document.activeElement.id : '', keep = p.dataset.k === key ? p.scrollTop : 0;
  const c = clipSel(), t = textSel(), cu = cut(), m = cu.music; let title = '', h = '', after = () => {};
  if (open === 'auto') {
    title = 'Auto edit';
    h = `<button class="act" data-a="pauses" id="b-pauses"${cu.clips.length ? '' : ' disabled'}>Remove pauses<small>Cuts the silent gaps out of this ${P.cur} cut</small></button>
      <div class="row"><span>Make a short</span><div class="chips">${[15, 30, 60].map(s => `<button data-short="${s}">${s} seconds</button>`).join('')}</div></div><p class="note">Picks the liveliest moments by sound and frames them tall. This replaces what is in Short.</p>
      <button class="act" data-a="${P.cur === 'long' ? 'toshort' : 'tolong'}">Copy this cut to ${P.cur === 'long' ? 'Short' : 'Long'}<small>Same clips, reframed ${P.cur === 'long' ? 'tall' : 'wide'}</small></button>`;
  } else if (open === 'frame') {
    title = c ? 'Frame' : 'Format';
    if (!c) h = chips('aspect', [['16:9', '16:9 YouTube'], ['9:16', '9:16 TikTok, Stories'], ['1:1', '1:1 Square'], ['4:5', '4:5 Feed']], cu.aspect) + '<p class="note">Tap a clip to change how it fills the frame.</p>';
    else {
      h = chips('fit', [['fill', 'Fill'], ['blur', 'Blurred sides'], ['fit', 'Black bars']], c.fit) + range('zoom', 'Zoom', 1, 3, 0.01, c.zoom, pct) + `<div class="chips"><button data-a="rot">Rotate</button><button data-a="center">Re-centre</button></div><p class="note">Drag the picture to choose what stays in view.</p>`;
      after = () => bind('zoom', v => { c.zoom = v; }, pct);
    }
  } else if (open === 'speed') {
    title = 'Speed'; const s = v => (+v).toFixed(2).replace(/\.?0+$/, '') + '×';
    h = chips('speed', [0.5, 1, 1.5, 2, 4].map(v => [v, v + '×']), c.speed) + range('speed', 'Fine tune', 0.25, 4, 0.05, c.speed, s); after = () => bind('speed', v => { c.speed = v; }, s);
  } else if (open === 'vol') {
    title = 'Volume'; h = range('vol', 'Clip sound', 0, 2, 0.01, c.vol, pct) + `<div class="chips"><button data-a="mute">${c.vol ? 'Mute' : 'Unmute'}</button></div>`; after = () => bind('vol', v => { c.vol = v; }, pct);
  } else if (open === 'look') {
    title = 'Look'; const s = v => (v > 0 ? '+' : '') + Math.round(v * 100);
    h = chips('look', Object.entries(E.LOOKS).map(([k, [l]]) => [k, l]), c.look) + range('light', 'Brightness', -0.8, 0.8, 0.02, c.light, s) + '<div class="chips"><button data-lookall>Use on every clip</button></div>'; after = () => bind('light', v => { c.light = v; }, s);
  } else if (open === 'text' && t) {
    title = 'Text'; const s = v => Math.round(v);
    h = `<label class="row"><span>Words</span><textarea id="f-text" rows="2">${esc(t.text)}</textarea></label>${chips('style', Object.entries(E.TEXT_STYLES), t.style)}${range('size', 'Size', 3, 20, 0.5, t.size, s)}<p class="note">Drag the text on the picture to place it. Drag its yellow bar to change when it shows.</p>`;
    after = () => { bind('text', v => { t.text = v; }); bind('size', v => { t.size = v; }, s); };
  } else if (open === 'music' && m) {
    title = 'Music'; const d = P.media[m.media].dur || 60;
    h = range('mvol', 'Music volume', 0, 1, 0.01, m.vol, pct) + range('off', 'Start the song at', 0, Math.floor(d), 0.5, m.offset, fmt) + `<label class="check"><input type="checkbox" id="f-duck"${m.duck ? ' checked' : ''}>Quieter when someone talks</label><label class="check"><input type="checkbox" id="f-mfade"${m.fade ? ' checked' : ''}>Fade out at the end</label>`;
    after = () => { bind('mvol', v => { m.vol = v; }, pct); bind('off', v => { m.offset = v; }, fmt); bind('duck', v => { m.duck = v; }); bind('mfade', v => { m.fade = v; }); };
  } else if (open === 'more') {
    title = 'More';
    h = `<button class="act" data-a="add">Import captions (.srt)<small>For example, the file YouTube Studio makes for you</small></button><button class="act" data-a="wipe" id="b-wipe">Start a new project<small>Clears both cuts and the copies kept on this device. Your original files are not touched.</small></button><p class="note">Keys: Space plays, S splits, Delete removes, arrows step, Ctrl or Cmd + Z undoes.</p>`;
  } else { p.hidden = true; open = null; return; }
  p.innerHTML = `<header><h2>${title}</h2><button class="ic" data-a="close" aria-label="Close">${ic('x')}</button></header>${h}`; p.dataset.k = key; p.scrollTop = keep; after(); if (focus) $(focus)?.focus();
}
const SET = { aspect: v => { cut().aspect = v; }, fit: v => { clipSel().fit = v; }, speed: v => { clipSel().speed = +v; }, look: v => { clipSel().look = v; }, style: v => { textSel().style = v; } };
document.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || b.disabled) return; const d = b.dataset;
  if (d.a) { if (!['add'].includes(d.a)) stop(); A[d.a](); }
  else if (d.set) { SET[d.set](d.v); commit(); seek(T); }
  else if (d.short) autoShort(+d.short);
  else if ('lookall' in d) { const s = clipSel(); cut().clips.forEach(c => { c.look = s.look; c.light = s.light; }); commit(); toast('Look used on every clip.'); }
  else if (d.cut && d.cut !== P.cur) { stop(); P.cur = d.cut; sel = null; open = null; T = 0; fitZoom(); save(); render(); seek(0); }
});
$('play').onclick = () => playing ? stop() : play(); $('undo').onclick = () => { stop(); travel(-1); }; $('redo').onclick = () => { stop(); travel(1); };
$('zin').onclick = () => zoom(1.5); $('zout').onclick = () => zoom(1 / 1.5);
document.addEventListener('keydown', e => {
  if (e.target.matches('textarea,input') || $('dlg').open) return; const k = e.key.toLowerCase(), cmd = e.ctrlKey || e.metaKey;
  if (cmd && k === 'z') { e.preventDefault(); stop(); travel(e.shiftKey ? 1 : -1); }
  else if (cmd) return;
  else if (e.key === 'Enter' && e.target.dataset?.id) pick(e.target.classList.contains('t') ? 'text' : 'clip', e.target.dataset.id);
  else if (e.target.matches('button') && (k === ' ' || k === 'enter')) return;
  else if (k === ' ') { e.preventDefault(); playing ? stop() : play(); } else if (k === 's') { stop(); A.split(); } else if ((k === 'delete' || k === 'backspace') && sel) { stop(); A.del(); }
  else if (k === 'arrowleft' || k === 'arrowright') { e.preventDefault(); stop(); seek(T + (k === 'arrowleft' ? -1 : 1) * (e.shiftKey ? 1 : 1 / 30)); }
});

/* ---------- drop, pick, messages ---------- */
$('choose').onclick = () => $('pick').click();
$('pick').onchange = async e => { const f = [...e.target.files], first = !total(); e.target.value = ''; await addFiles(f); if (first) { fitZoom(); render(); } };
let depth = 0; const isFiles = e => e.dataTransfer?.types.includes('Files');
addEventListener('dragenter', e => { if (isFiles(e)) { depth++; $('veil').hidden = false; } });
addEventListener('dragleave', e => { if (isFiles(e) && --depth <= 0) { depth = 0; $('veil').hidden = true; } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', async e => { e.preventDefault(); depth = 0; $('veil').hidden = true; if ($('dlg').open) return; const first = !total(); await addFiles(e.dataTransfer.files); if (first) { fitZoom(); render(); } });
let toastT;
function toast(msg, act, ms = 5000) { const t = $('toast'); t.textContent = ''; t.append(Object.assign(document.createElement('span'), { textContent: msg })); if (act) { const b = Object.assign(document.createElement('button'), { textContent: act }); b.onclick = () => { travel(-1); hideToast(); }; t.append(b); } t.hidden = false; clearTimeout(toastT); toastT = setTimeout(hideToast, ms); }
function hideToast() { $('toast').hidden = true; }

/* ---------- export ---------- */
let saver = null; if (inClaude) claude.use('downloads').then(d => { saver = d; });
const X = { short: 1080, fps: 30 }; let job = null;
$('export').onclick = () => {
  stop(); const gone = cut().clips.filter(c => !R.has(c.media)).length; if (gone) return toast('Some files are missing. Add them again first.');
  const d = $('dlg'); d.innerHTML = '<div id="x"></div>'; d.showModal(); askExport();
};
function askExport() {
  const [W, H] = E.sizeFor(cut().aspect, X.short), mb = total() * (E.bitrateFor(W, H, X.fps) + 192000) / 8e6;
  $('x').innerHTML = `<h2>Export ${P.cur} cut</h2><p class="note">${fmt(total())} long, ${W} × ${H}, about ${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB</p>
    <div class="row"><span>Size</span><div class="chips">${[[720, '720p'], [1080, '1080p'], [2160, '4K']].map(([v, l]) => `<button data-xs="${v}" aria-pressed="${v === X.short}">${l}</button>`).join('')}</div></div>
    <div class="row"><span>Frames per second</span><div class="chips">${[24, 30, 60].map(v => `<button data-xf="${v}" aria-pressed="${v === X.fps}">${v}</button>`).join('')}</div></div>
    <div class="two"><button class="act" id="xclose">Cancel</button><button class="act main" id="xgo">Make video</button></div>`;
  $('x').onclick = e => { const b = e.target.closest('button'); if (b?.dataset.xs) { X.short = +b.dataset.xs; askExport(); } else if (b?.dataset.xf) { X.fps = +b.dataset.xf; askExport(); } };
  $('xclose').onclick = () => $('dlg').close(); $('xgo').onclick = runExport;
}
$('dlg').addEventListener('cancel', e => { if (job) { e.preventDefault(); } });
$('dlg').addEventListener('close', () => { const v = $('dlg').querySelector('video'); if (v) URL.revokeObjectURL(v.src); $('dlg').innerHTML = ''; });
async function runExport() {
  const x = $('x'), ctl = new AbortController(), t0 = performance.now(); x.onclick = null; job = ctl; let lock = null, pv = null;
  x.innerHTML = `<h2>Making your video</h2><canvas class="pv"></canvas><progress id="xp" max="1" value="0"></progress><p class="note" id="xt">Starting…</p><p class="note">Keep this page open until it finishes.</p><div class="two"><button class="act" id="xstop">Cancel</button></div>`;
  $('xstop').onclick = () => ctl.abort(); try { lock = await navigator.wakeLock?.request('screen'); } catch {}
  const name = `${P.cur === 'long' ? 'vlog' : 'short'}-${new Date().toLocaleDateString('sv')}.mp4`;
  try {
    const r = await E.exportCut({
      cut: JSON.parse(JSON.stringify(cut())), rt, envOf, short: X.short, fps: X.fps, signal: ctl.signal,
      onProgress(p, cv) {
        const el = (performance.now() - t0) / 1000; $('xp').value = p; $('xt').textContent = `${Math.round(p * 100)}%` + (p > 0.04 && el > 3 ? `, about ${fmt(el / p - el)} left` : '');
        pv ??= x.querySelector('.pv'); if (pv.width === 300) { pv.width = 360 * Math.min(1, cv.width / cv.height); pv.height = pv.width * cv.height / cv.width; } pv.getContext('2d').drawImage(cv, 0, 0, pv.width, pv.height);
      },
    });
    finished(r, name);
  } catch (e) {
    if (e.name === 'AbortError') askExport();
    else { console.error(e); x.innerHTML = `<h2>The export stopped</h2><p>${esc(e.message || 'Something went wrong.')}</p><p class="note">A smaller size often helps on phones.</p><div class="two"><button class="act" id="xb">Back</button></div>`; $('xb').onclick = askExport; }
  } finally { job = null; lock?.release?.(); }
}
function finished({ blob, W, H }, name) {
  const x = $('x'), url = URL.createObjectURL(blob), file = new File([blob], name, { type: 'video/mp4' });
  const share = !inClaude && matchMedia('(pointer:coarse)').matches && navigator.canShare?.({ files: [file] });
  x.innerHTML = `<h2>Your video is ready</h2><p class="note">${W} × ${H}, ${(blob.size / 1e6).toFixed(1)} MB</p><video controls playsinline src="${url}"></video><p class="note" id="xm" role="status"></p><div class="two"><button class="act" id="xc">Close</button>${share ? '<button class="act" id="xs">Share</button>' : ''}<button class="act main" id="xd">Save video</button></div>`;
  $('xc').onclick = () => $('dlg').close(); const say = m => { $('xm').textContent = m; };
  if (share) $('xs').onclick = () => navigator.share({ files: [file] }).catch(() => {});
  $('xd').onclick = async () => {
    if (!inClaude) { const a = Object.assign(document.createElement('a'), { href: url, download: name }); document.body.append(a); a.click(); a.remove(); return say('Saved to your downloads.'); }
    if (!saver) return say('This view can’t save files. Open this page in your browser at claude.ai and export again.');
    try { await saver.save({ filename: name, data: blob }); say('Saved.'); }
    catch (e) { say(e.code === 'declined' ? 'Not saved. Press Save video to try again.' : e.code === 'too_large' ? 'Too big for the Claude app. Export at 720p, or open this page in your browser.' : 'This view can’t save files. Open this page in your browser at claude.ai and export again.'); }
  };
}

addEventListener('beforeunload', e => { if (job) e.preventDefault(); });
document.fonts?.load('800 40px Figtree').then(() => paint()).catch(() => {});
document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
if (!inClaude && window.top === window && 'serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
render(); restore();
