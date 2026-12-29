// Media reading, frame drawing, audio analysis and MP4 export.
// Nothing here touches the page's controls: app.js owns those.
import {
  Input, Output, BlobSource, ALL_FORMATS, CanvasSink, AudioBufferSink,
  CanvasSource, AudioBufferSource, Mp4OutputFormat, StreamTarget,
  getFirstEncodableVideoCodec, canEncodeAudio,
} from 'mediabunny';

export const RATE = 48000;      // audio sample rate of every export
export const ENV_HZ = 20;       // loudness readings per second
const FADE = 0.35;              // seconds of dip to black on each side of a fade

export const clipLen = c => (c.out - c.in) / c.speed;
export const totalLen = clips => clips.reduce((s, c) => s + clipLen(c), 0);

/** Which clip is on screen at time t, and where it starts. */
export function locate(clips, t) {
  let start = 0;
  for (let i = 0; i < clips.length; i++) {
    const len = clipLen(clips[i]);
    if (t < start + len || i === clips.length - 1) return { i, clip: clips[i], start, local: Math.min(Math.max(t - start, 0), len) };
    start += len;
  }
  return null;
}

/* ---------- reading files ---------- */

export async function openVideo(file) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const video = await input.getPrimaryVideoTrack();
  if (!video) throw new Error('no video track found');
  if (!await video.canDecode()) {
    const codec = await video.getCodec();
    throw new Error(`this browser can't play its format${codec ? ` (${codec.toUpperCase()})` : ''}`);
  }
  // Phones can store a second, spatial audio track that browsers can't read, so take the first readable one.
  let audio = null;
  for (const a of await input.getAudioTracks()) if (await a.canDecode()) { audio = a; break; }
  const dur = (await input.getDurationFromMetadata()) || (await input.computeDuration());
  return { input, video, audio, dur, w: await video.getDisplayWidth(), h: await video.getDisplayHeight() };
}

export async function makeThumbs(rt, dur, onThumb) {
  const n = Math.max(1, Math.min(40, Math.ceil(dur / 2)));
  const times = Array.from({ length: n }, (_, i) => (i + 0.5) * dur / n);
  const sink = new CanvasSink(rt.video, { height: 112 });
  let i = 0;
  for await (const f of sink.canvasesAtTimestamps(times)) {
    if (f) rt.thumbs.push({ t: times[i], c: f.canvas });
    if (++i % 6 === 0) onThumb();
  }
  onThumb();
}

/** Loudness over time, used for the waveform, pause removal and the auto short. */
export async function makeEnvelope(rt, dur) {
  const n = Math.ceil(dur * ENV_HZ) + 1, sum = new Float64Array(n), cnt = new Float64Array(n);
  for await (const { buffer, timestamp } of new AudioBufferSink(rt.audio).buffers()) {
    const d = buffer.getChannelData(0), sr = buffer.sampleRate;
    for (let i = 0; i < d.length; i += 4) {
      const k = Math.floor((timestamp + i / sr) * ENV_HZ);
      if (k >= 0 && k < n) { sum[k] += d[i] * d[i]; cnt[k]++; }
    }
  }
  return Float32Array.from(sum, (s, i) => cnt[i] ? Math.sqrt(s / cnt[i]) : 0);
}

const dB = v => 20 * Math.log10(Math.max(v, 1e-5));

/** Level that separates talking from background, or null when there is no clear difference. */
export function talkLevel(env) {
  if (!env || env.length < ENV_HZ) return null;
  const s = Float32Array.from(env).sort();
  const quiet = dB(s[Math.floor(s.length * 0.08)]), loud = dB(s[Math.floor(s.length * 0.95)]);
  if (loud - quiet < 12 || loud < -55) return null;
  return 10 ** (Math.max(quiet + 7, loud - 26) / 20);
}

/** Split one clip into the parts that have sound. Returns null when nothing should change. */
export function cutPauses(clip, env, minPause = 0.7, pad = 0.15) {
  const level = talkLevel(env);
  if (level == null) return null;
  const a = Math.floor(clip.in * ENV_HZ), b = Math.min(env.length, Math.ceil(clip.out * ENV_HZ));
  const parts = []; let from = clip.in, quiet = -1;
  const close = (qs, qe) => {
    if ((qe - qs) / ENV_HZ < minPause) return;
    const end = qs === a ? clip.in : qs / ENV_HZ + pad, next = qe === b ? clip.out : qe / ENV_HZ - pad;
    if (end - from > 0.2) parts.push([from, end]);
    from = next;
  };
  for (let k = a; k < b; k++) {
    if (env[k] < level) { if (quiet < 0) quiet = k; }
    else if (quiet >= 0) { close(quiet, k); quiet = -1; }
  }
  if (quiet >= 0) close(quiet, b);
  if (clip.out - from > 0.2) parts.push([from, clip.out]);
  const kept = parts.reduce((s, [x, y]) => s + y - x, 0);
  return parts.length && clip.out - clip.in - kept > 0.3 ? parts : null;
}

/** Pick the liveliest stretches, spread over the footage, in their original order. */
export function pickHighlights(clips, envOf, target) {
  const total = totalLen(clips);
  if (total <= target) return clips.map(c => ({ ...c }));
  const piece = Math.min(5, Math.max(2.5, target / 8)), cands = [];
  clips.forEach((c, ci) => {
    const env = envOf(c), span = piece * c.speed;
    let loud = 0;
    if (env) { const s = Float32Array.from(env).sort(); loud = s[Math.floor(s.length * 0.95)] || 0; }
    for (let t = c.in; t < c.out - 0.8; t += span / 2) {
      const end = Math.min(c.out, t + span);
      let score = 0.35;
      if (env && loud > 0.003) {
        const a = Math.floor(t * ENV_HZ), b = Math.max(a + 1, Math.floor(end * ENV_HZ));
        let m = 0, v = 0;
        for (let k = a; k < b; k++) { const x = Math.min(1.5, (env[k] || 0) / loud); m += x; v += Math.abs(x - (env[k - 1] || 0) / loud); }
        score = (m + v * 0.5) / (b - a);
      }
      cands.push({ ci, in: t, out: end, score });
    }
  });
  const picked = [], used = clips.map(() => 0); let sum = 0;
  while (sum < target - 0.05) {
    let best = null, bs = -1;
    for (const k of cands) {
      if (picked.some(p => p.ci === k.ci && k.in < p.out - 0.01 && k.out > p.in + 0.01)) continue;
      const s = k.score / (1 + used[k.ci] * 0.35);   // favour clips not used yet
      if (s > bs) { bs = s; best = k; }
    }
    if (!best) break;
    const p = { ...best }, sp = clips[p.ci].speed;
    p.out = Math.min(p.out, p.in + (target - sum) * sp);
    if ((p.out - p.in) / sp < 0.4) break;
    sum += (p.out - p.in) / sp; used[p.ci]++; picked.push(p);
  }
  picked.sort((x, y) => x.ci - y.ci || x.in - y.in);
  const out = [];
  for (const p of picked) {
    const last = out.at(-1);
    if (last && last._ci === p.ci && Math.abs(last.out - p.in) < 0.02) last.out = p.out;
    else out.push({ ...clips[p.ci], in: p.in, out: p.out, _ci: p.ci });
  }
  out.forEach(c => delete c._ci);
  return out;
}

/* ---------- drawing (preview and export share this) ---------- */

export const LOOKS = {
  none: ['Natural', []],
  warm: ['Warm', [['soft-light', '#ff9a3c', 0.42]]],
  cool: ['Cool', [['soft-light', '#3c8dff', 0.42]]],
  vivid: ['Vivid', [['saturation', '#ff0000', 0.28], ['soft-light', '#ffffff', 0.1]]],
  film: ['Faded film', [['lighten', '#2c2a38', 0.9], ['soft-light', '#d9a066', 0.35]]],
  bw: ['Black & white', [['saturation', '#808080', 1]]],
};
const tiny = document.createElement('canvas'), tctx = tiny.getContext('2d');

/** Darkness from fades around a cut: 0 is clear, 1 is black. */
export function fadeAt(clips, i, local) {
  const c = clips[i], len = clipLen(c), f = Math.min(FADE, len / 2);
  let a = 0;
  if (c.fade && local < f) a = 1 - local / f;
  if (clips[i + 1]?.fade && local > len - f) a = Math.max(a, 1 - (len - local) / f);
  return a;
}

export function drawClip(ctx, W, H, src, sw, sh, clip, dark = 0) {
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  const turned = clip.rot % 180 !== 0, ew = turned ? sh : sw, eh = turned ? sw : sh;
  const fill = Math.max(W / ew, H / eh), fit = Math.min(W / ew, H / eh);
  const put = (c, s, cx, cy) => {
    c.save(); c.translate(cx, cy); c.rotate(clip.rot * Math.PI / 180);
    c.drawImage(src, -sw * s / 2, -sh * s / 2, sw * s, sh * s); c.restore();
  };
  if (clip.fit === 'blur' && fill / fit > 1.02) {
    // Shrinking and enlarging gives a blur that also works in Safari, which lacks canvas filters.
    const k = 28 / Math.max(W, H); tiny.width = Math.round(W * k); tiny.height = Math.round(H * k);
    tctx.imageSmoothingQuality = 'high';
    put(tctx, fill * k * 1.1, tiny.width / 2, tiny.height / 2);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(tiny, 0, 0, W, H);
    ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.fillRect(0, 0, W, H);
  }
  const s = (clip.fit === 'fill' ? fill : fit) * clip.zoom;
  put(ctx, s, W / 2 + clip.x * Math.abs(ew * s - W) / 2, H / 2 + clip.y * Math.abs(eh * s - H) / 2);
  const tint = (mode, color, a) => { ctx.globalCompositeOperation = mode; ctx.globalAlpha = a; ctx.fillStyle = color; ctx.fillRect(0, 0, W, H); };
  for (const l of LOOKS[clip.look]?.[1] || []) tint(...l);
  if (clip.light) tint('soft-light', clip.light > 0 ? '#fff' : '#000', Math.abs(clip.light));
  if (dark > 0) tint('source-over', '#000', dark);
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
}

export const TEXT_STYLES = { outline: 'Outline', box: 'Box', yellow: 'Yellow', clean: 'Clean' };

/** Draws one caption and returns its box so the page can tell when it is tapped. */
export function drawText(ctx, W, H, tx) {
  const base = Math.min(W, H), size = base * tx.size / 100, lh = size * 1.18, max = W * 0.88;
  ctx.font = `800 ${size}px Figtree, system-ui, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  const lines = [];
  for (const para of tx.text.split('\n')) {
    let line = '';
    for (const word of para.split(' ')) {
      const next = line ? line + ' ' + word : word;
      if (line && ctx.measureText(next).width > max) { lines.push(line); line = word; } else line = next;
    }
    lines.push(line);
  }
  const w = Math.max(...lines.map(l => ctx.measureText(l).width)), h = lines.length * lh;
  const cx = tx.x * W, cy = Math.min(Math.max(tx.y * H, h / 2), H - h / 2);
  lines.forEach((l, i) => {
    const y = cy - h / 2 + lh * (i + 0.5);
    if (tx.style === 'box' && l) {
      const lw = ctx.measureText(l).width + size * 0.6;
      ctx.fillStyle = '#111'; ctx.beginPath(); ctx.roundRect(cx - lw / 2, y - lh / 2 - 1, lw, lh + 2, size * 0.16); ctx.fill();
    }
    if (tx.style === 'outline' || tx.style === 'yellow') { ctx.strokeStyle = '#111'; ctx.lineWidth = size * 0.2; ctx.strokeText(l, cx, y); }
    if (tx.style === 'clean') { ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = size * 0.25; }
    ctx.fillStyle = tx.style === 'yellow' ? '#ffd92e' : '#fff'; ctx.fillText(l, cx, y);
    ctx.shadowBlur = 0; ctx.shadowColor = 'transparent';
  });
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

/* ---------- sound ---------- */

/** Music volume at time t: lower while someone is talking, and faded at the end. */
export function musicGain(cut, t, total, envOf) {
  const m = cut.music; let g = m.vol;
  if (m.fade) g *= Math.min(1, Math.max(0, (total - t) / 2));
  if (m.duck) {
    let talk = 0, n = 0;
    for (let d = -0.3; d <= 0.31; d += 0.1) {
      const at = t + d; if (at < 0 || at > total) continue;
      const L = locate(cut.clips, at), e = L && envOf(L.clip);
      n++;
      if (e?.level && L.clip.vol > 0 && e.env[Math.floor((L.clip.in + L.local * L.clip.speed) * ENV_HZ)] > e.level) talk++;
    }
    if (n) g *= 1 - 0.75 * Math.min(1, talk / n * 1.5);
  }
  return g;
}

/** Change length without changing pitch (overlap-add with a best-match search). */
export function stretch(chs, m) {
  const n = chs[0].length, N = 2048, hop = 1024, seek = 480, rate = n / m;
  const out = chs.map(() => new Float32Array(m)), norm = new Float32Array(m), ref = chs[0];
  let prev = 0;
  for (let k = 0; k * hop < m; k++) {
    const ideal = Math.round(k * hop * rate); let pos = ideal;
    if (k) {
      const want = prev + hop; let best = -Infinity;
      for (let o = -seek; o <= seek; o += 6) {
        const p = ideal + o; if (p < 0) continue;
        let c = 0, e = 1e-6;
        for (let i = 0; i < hop; i += 6) { const v = ref[p + i] || 0; c += v * (ref[want + i] || 0); e += v * v; }
        const s = c / Math.sqrt(e); if (s > best) { best = s; pos = p; }
      }
    }
    for (let i = 0; i < N; i++) {
      const o = k * hop + i - hop; if (o < 0 || o >= m) continue;
      const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / N), s = pos + i - hop;
      if (s < 0 || s >= n) continue;
      norm[o] += w; for (let c = 0; c < chs.length; c++) out[c][o] += chs[c][s] * w;
    }
    prev = pos;
  }
  for (const c of out) for (let i = 0; i < m; i++) if (norm[i] > 1e-3) c[i] /= norm[i];
  return out;
}

/** Stereo 48 kHz sound of a source between two times. */
async function readAudio(track, from, to, samples) {
  const PAD = 0.05, bufs = [];
  for await (const b of new AudioBufferSink(track).buffers(Math.max(0, from - PAD), to + PAD)) bufs.push(b);
  if (!bufs.length) return [new Float32Array(samples), new Float32Array(samples)];
  const sr = bufs[0].buffer.sampleRate, nch = bufs[0].buffer.numberOfChannels, t0 = bufs[0].timestamp;
  const last = bufs.at(-1), len = Math.ceil((last.timestamp + last.duration - t0) * sr) + 2;
  const joined = new AudioBuffer({ length: len, numberOfChannels: nch, sampleRate: sr });
  for (const { buffer, timestamp } of bufs) {
    const at = Math.round((timestamp - t0) * sr);
    for (let c = 0; c < Math.min(nch, buffer.numberOfChannels); c++) joined.copyToChannel(buffer.getChannelData(c), c, at);
  }
  const off = new OfflineAudioContext(2, samples, RATE), src = off.createBufferSource();
  src.buffer = joined; src.connect(off.destination);
  src.start(Math.max(0, t0 - from), Math.max(0, from - t0));
  const r = await off.startRendering();
  return [r.getChannelData(0), r.getChannelData(1)];
}

async function mixBlock({ cut, rt, L, i, a, b, sampleA, samples, total, envOf }) {
  const c = L, media = rt(c); let chs;
  if (media.audio && c.vol > 0) {
    const from = c.in + a * c.speed, to = c.in + b * c.speed;
    if (c.speed === 1) chs = await readAudio(media.audio, from, to, samples);
    else chs = stretch(await readAudio(media.audio, from, to, Math.max(1, Math.round(samples * c.speed))), samples);
  } else chs = [new Float32Array(samples), new Float32Array(samples)];
  const len = clipLen(c), edge = 0.006, music = cut.music && rt({ media: cut.music.media }).audioBuf;
  let mg = 0, mgNext = 0;
  for (let s = 0; s < samples; s++) {
    const local = a + s / RATE;
    // A few milliseconds of ramp at each cut avoids clicks.
    let g = c.vol * Math.min(1, local / edge, Math.max(0, len - local) / edge);
    if (c.fade || cut.clips[i + 1]?.fade) g *= 1 - fadeAt(cut.clips, i, local);
    let l = chs[0][s] * g, r = chs[1][s] * g;
    if (music) {
      const n = sampleA + s, step = 960;
      if (s % step === 0) { mg = s ? mgNext : musicGain(cut, n / RATE, total, envOf); mgNext = musicGain(cut, (n + step) / RATE, total, envOf); }
      const g2 = mg + (mgNext - mg) * (s % step) / step, p = (n + Math.round(cut.music.offset * RATE)) % music.length;
      const ml = music.getChannelData(0), mr = music.numberOfChannels > 1 ? music.getChannelData(1) : ml;
      l += ml[p] * g2; r += mr[p] * g2;
    }
    chs[0][s] = Math.max(-1, Math.min(1, l)); chs[1][s] = Math.max(-1, Math.min(1, r));
  }
  const buf = new AudioBuffer({ length: samples, numberOfChannels: 2, sampleRate: RATE });
  buf.copyToChannel(chs[0], 0); buf.copyToChannel(chs[1], 1);
  return buf;
}

/* ---------- export ---------- */

export const ASPECTS = { '16:9': [16, 9], '9:16': [9, 16], '1:1': [1, 1], '4:5': [4, 5] };
export function sizeFor(aspect, short) {
  const [a, b] = ASPECTS[aspect], k = short / Math.min(a, b);
  return [Math.round(a * k / 2) * 2, Math.round(b * k / 2) * 2];
}
export const bitrateFor = (w, h, fps) => Math.round(w * h * Math.sqrt(fps / 30) * 5.2);

// Lets the page repaint. Unlike setTimeout, this is not slowed down when the tab is in the background.
const chan = new MessageChannel(); let wake;
chan.port1.onmessage = () => wake();
const breathe = () => new Promise(r => { wake = r; chan.port2.postMessage(0); });

/** Collects the file as Blobs, which browsers can keep on disk, instead of one huge array in memory. */
function blobTarget() {
  let blob = new Blob([]), parts = [], end = 0; const patches = [];
  return {
    stream: new WritableStream({
      write({ data, position }) {
        if (position === end) { parts.push(new Blob([data])); end += data.byteLength; }
        else if (position > end) { parts.push(new Blob([new Uint8Array(position - end), data])); end = position + data.byteLength; }
        else {
          const inside = Math.min(data.byteLength, end - position);
          patches.push([position, data.slice(0, inside)]);
          if (inside < data.byteLength) { parts.push(new Blob([data.slice(inside)])); end += data.byteLength - inside; }
        }
      },
    }),
    finish() {
      blob = new Blob(parts);
      for (const [p, d] of patches) blob = new Blob([blob.slice(0, p), d, blob.slice(p + d.byteLength)]);
      return new Blob([blob], { type: 'video/mp4' });
    },
  };
}

export async function exportCut({ cut, rt, envOf, short, fps, onProgress, signal }) {
  if (typeof VideoEncoder === 'undefined') throw new Error('This browser can edit but not export. Use Chrome, Edge, Samsung Internet, or Safari on iOS 26 or newer.');
  const [W, H] = sizeFor(cut.aspect, short), bitrate = bitrateFor(W, H, fps), clips = cut.clips, total = totalLen(clips);
  const codec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width: W, height: H, bitrate, frameRate: fps });
  if (!codec) throw new Error(`This device can't export at ${short}p. Try a smaller size.`);

  let acodec = 'aac'; const aopt = { numberOfChannels: 2, sampleRate: RATE, bitrate: 192000 };
  if (!await canEncodeAudio('aac', aopt)) {
    try { (await import('./vendor/aac-encoder.js')).registerAacEncoder(); } catch (e) { console.warn('AAC add-on unavailable', e); }
    if (!await canEncodeAudio('aac', aopt)) acodec = 'opus';
  }

  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { alpha: false });
  const sink = blobTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new StreamTarget(sink.stream, { chunked: true, chunkSize: 4 << 20 }) });
  const vsrc = new CanvasSource(canvas, { codec, bitrate, keyFrameInterval: 2 });
  const asrc = new AudioBufferSource({ codec: acodec, bitrate: 192000 });
  output.addVideoTrack(vsrc, { frameRate: fps }); output.addAudioTrack(asrc);
  await output.start();

  const frames = Math.max(1, Math.round(total * fps)), stop = () => { if (signal.aborted) throw new DOMException('Cancelled', 'AbortError'); };
  let f = 0, start = 0, sample = 0, lastPaint = 0;
  try {
    for (let i = 0; i < clips.length; i++) {
      const c = clips[i], len = clipLen(c), end = start + len, media = rt(c);
      const last = i === clips.length - 1 ? frames : Math.min(frames, Math.ceil(end * fps - 1e-6));
      const f0 = f; let iter = null;
      if (media.video) {
        const vw = media.w, vh = media.h;
        // Decode no larger than needed; 4K sources otherwise use a lot of memory on phones.
        const turned = c.rot % 180 !== 0, need = Math.max(W / (turned ? vh : vw), H / (turned ? vw : vh)) * c.zoom, k = Math.min(1, need);
        const opt = { width: Math.max(2, Math.round(vw * k)), height: Math.max(2, Math.round(vh * k)), fit: 'fill', poolSize: 3 };
        const at = function* () { for (let n = f0; n < last; n++) yield Math.min(c.out - 0.001, Math.max(c.in, c.in + (n / fps - start) * c.speed)); };
        iter = new CanvasSink(media.video, opt).canvasesAtTimestamps(at());
      }
      let held = null;
      for (let a = 0; a < len - 1e-6; a += 5) {
        stop();
        const b = Math.min(len, a + 5), sEnd = Math.round((start + b) * RATE), samples = sEnd - sample;
        if (samples > 0) { await asrc.add(await mixBlock({ cut, rt, L: c, i, a, b, sampleA: sample, samples, total, envOf })); sample = sEnd; }
        const fEnd = b >= len - 1e-6 ? last : Math.min(last, Math.ceil((start + b) * fps - 1e-6));
        for (; f < fEnd; f++) {
          stop();
          const t = f / fps;
          if (iter) { const r = await iter.next(); if (r.value) held = r.value.canvas; }
          const src = media.video ? held : media.img;
          if (src) drawClip(ctx, W, H, src, src.width, src.height, c, fadeAt(clips, i, Math.min(len, t - start)));
          else { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); }
          for (const tx of cut.texts) if (t >= tx.start && t < tx.end) drawText(ctx, W, H, tx);
          await vsrc.add(t, 1 / fps);
          if (performance.now() - lastPaint > 120) { onProgress((f + 1) / frames, canvas); await breathe(); lastPaint = performance.now(); }
        }
      }
      await iter?.return?.();
      start = end;
    }
    vsrc.close(); asrc.close();
    await output.finalize();
  } catch (e) { try { await output.cancel(); } catch {} throw e; }
  return { blob: sink.finish(), W, H, codec, acodec };
}
