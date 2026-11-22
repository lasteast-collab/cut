// Lasteast Cut — media import, probing, decoding, thumbnails, waveforms, proxies, transcoding
import { S, uid, toast, bus, h, commit, sleep } from './core.js';

let MB = null;
export async function mb() { return (MB ||= await import('../lib/mediabunny.min.mjs')); }

export const EXT = {
  video: ['mp4', 'mov', 'mkv', 'avi', 'webm', 'wmv', 'flv', 'mpeg', 'mpg', 'm4v', 'ts', 'mts', 'm2ts', '3gp', 'mxf', 'ogv', 'hevc', 'h264', 'h265'],
  audio: ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'oga', 'opus', 'aiff', 'aif', 'wma', 'weba', 'caf'],
  image: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'svg', 'avif', 'ico', 'psd', 'heic'],
  font: ['ttf', 'otf', 'woff', 'woff2'],
};
export const ext = (n) => (n.split('.').pop() || '').toLowerCase();
export function kindOf(file) {
  const e = ext(file.name), t = file.type || '';
  if (e === 'srt' || e === 'vtt') return 'subs';
  if (e === 'cube') return 'lut';
  if (e === 'lcut') return 'project';
  if (EXT.font.includes(e)) return 'font';
  if (t.startsWith('video/') || EXT.video.includes(e)) return 'video';
  if (t.startsWith('audio/') || EXT.audio.includes(e)) return 'audio';
  if (t.startsWith('image/') || EXT.image.includes(e)) return 'image';
  return 'unknown';
}

let actx = null;
export function audioCtx() { return (actx ||= new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000, latencyHint: 'interactive' })); }

const loadMeta = (el, url, timeout = 12000) => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('timeout')), timeout);
  el.onloadedmetadata = () => { clearTimeout(t); res(); };
  el.onerror = () => { clearTimeout(t); rej(new Error(el.error?.message || 'decode error')); };
  el.src = url;
});
export const seekEl = (el, t) => new Promise((res) => {
  if (Math.abs(el.currentTime - t) < 0.001 && el.readyState >= 2) return res();
  const done = () => { clearTimeout(to); el.removeEventListener('seeked', done); res(); };
  const to = setTimeout(done, 1500);
  el.addEventListener('seeked', done);
  el.currentTime = Math.max(0, t);
});

// ---------- import ----------
export async function importFiles(files, opts = {}) {
  const out = [];
  const images = files.filter((f) => kindOf(f) === 'image');
  if (opts.sequence && images.length > 1) {
    const m = await importImageSequence(images, opts.fps || 24);
    if (m) out.push(m);
    files = files.filter((f) => kindOf(f) !== 'image');
  }
  for (const f of files) {
    const k = kindOf(f);
    try {
      if (k === 'video' || k === 'audio' || k === 'image') { const m = await importMedia(f, k); if (m) out.push(m); }
      else if (k === 'font') await importFont(f);
      else if (k === 'lut') bus.emit('import-lut', f);
      else if (k === 'subs') bus.emit('import-srt', f);
      else if (k === 'project') bus.emit('open-project', f);
      else toast(`${f.name}: unknown file type`, 'warn');
    } catch (e) {
      console.error(e);
      toast(`${f.name}: ${e.message}`, 'err', 7000);
    }
  }
  if (out.length) commit('Import media');
  bus.emit('media');
  return out;
}

export async function importFont(f) {
  const name = f.name.replace(/\.[^.]+$/, '').replace(/[^\w\- ]/g, '');
  const ff = new FontFace(name, await f.arrayBuffer());
  await ff.load();
  document.fonts.add(ff);
  if (!S.project.fonts.includes(name)) S.project.fonts.push(name);
  S.rt.files.set('font:' + name, f);
  toast(`Font "${name}" added`, 'ok');
  bus.emit('fonts');
}

export async function importMedia(file, kind, existingId) {
  const id = existingId || uid('med');
  const m = { id, name: file.name, type: kind, size: file.size, duration: 0, width: 0, height: 0, hasAudio: false, fps: 30, added: Date.now() };
  S.rt.files.set(id, file);
  let url = URL.createObjectURL(file);
  S.rt.urls.set(id, url);
  if (kind === 'video') {
    const el = document.createElement('video');
    el.muted = true; el.preload = 'metadata'; el.playsInline = true;
    try {
      await loadMeta(el, url);
      if (!el.videoWidth) throw new Error('no video track decodable');
    } catch (e) {
      toast(`${file.name}: browser can't play this directly — transcoding…`, 'warn', 5000);
      const blob = await transcode(file, { label: file.name });
      URL.revokeObjectURL(url);
      url = URL.createObjectURL(blob);
      S.rt.urls.set(id, url);
      S.rt.files.set(id, new File([blob], file.name.replace(/\.[^.]+$/, '') + '.mp4', { type: 'video/mp4' }));
      m.transcoded = true;
      await loadMeta(el, url);
    }
    m.duration = el.duration; m.width = el.videoWidth; m.height = el.videoHeight;
    S.project.media[id] = m;
    S.rt.frames.set(id, el);
    makeThumbs(m).then(() => bus.emit('media'));
    decodeAudio(m).then(() => bus.emit('media'));
  } else if (kind === 'audio') {
    S.project.media[id] = m;
    const ok = await decodeAudio(m);
    if (!ok) throw new Error('could not decode audio (format/codec not supported by this browser)');
    m.duration = S.rt.buffers.get(id).duration;
  } else if (kind === 'image') {
    if (ext(file.name) === 'gif' && 'ImageDecoder' in window) {
      const frames = await decodeAnimated(file, 'image/gif');
      if (frames && frames.list.length > 1) {
        m.type = 'imgseq'; m.duration = frames.dur; m.width = frames.list[0].bmp.width; m.height = frames.list[0].bmp.height;
        S.rt.images.set(id, frames.list);
        m.frameTimes = frames.list.map((f) => f.t);
        S.project.media[id] = m;
        S.rt.thumbs.set(id, [thumbFrom(frames.list[0].bmp)]);
        return m;
      }
    }
    if (['psd', 'heic'].includes(ext(file.name))) throw new Error(`${ext(file.name).toUpperCase()} is not decodable in the browser build — export it as PNG/TIFF→PNG, or use the desktop FFmpeg build`);
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    try { await img.decode(); } catch { throw new Error('image format not supported by this browser'); }
    let w = img.naturalWidth || 1920, hh = img.naturalHeight || 1080;
    if (ext(file.name) === 'svg' && (!img.naturalWidth || img.naturalWidth < 512)) { const s = 1920 / Math.max(w, hh); w = Math.round(w * s); hh = Math.round(hh * s); }
    const bmp = await createImageBitmap(img, { resizeWidth: w, resizeHeight: hh }).catch(() => img);
    S.rt.images.set(id, bmp);
    m.width = w; m.height = hh; m.duration = 5;
    S.project.media[id] = m;
    S.rt.thumbs.set(id, [thumbFrom(bmp)]);
  }
  return m;
}

async function decodeAnimated(file, type) {
  try {
    const dec = new ImageDecoder({ data: file.stream(), type });
    await dec.tracks.ready;
    const n = dec.tracks.selectedTrack.frameCount;
    const list = [];
    let t = 0;
    for (let i = 0; i < Math.min(n, 1500); i++) {
      const { image } = await dec.decode({ frameIndex: i });
      const bmp = await createImageBitmap(image);
      list.push({ t, bmp });
      t += (image.duration || 100000) / 1e6;
      image.close();
    }
    return { list, dur: t };
  } catch (e) { console.warn('ImageDecoder failed', e); return null; }
}

export async function importImageSequence(files, fps = 24) {
  files = [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const id = uid('med');
  toast(`Loading image sequence (${files.length} frames)…`);
  const list = [];
  for (let i = 0; i < files.length; i++) {
    const bmp = await createImageBitmap(files[i]);
    list.push({ t: i / fps, bmp });
  }
  const m = { id, name: files[0].name.replace(/\d+(?=\.[^.]+$)/, '#'.repeat(4)) + ` [${files.length}f]`, type: 'imgseq', size: files.reduce((a, f) => a + f.size, 0), duration: files.length / fps, width: list[0].bmp.width, height: list[0].bmp.height, hasAudio: false, fps, frameTimes: list.map((f) => f.t) };
  S.rt.images.set(id, list);
  S.rt.thumbs.set(id, [thumbFrom(list[0].bmp)]);
  S.project.media[id] = m;
  return m;
}

function thumbFrom(src, w = 160) {
  const sw = src.videoWidth || src.width, sh = src.videoHeight || src.height;
  const c = document.createElement('canvas');
  c.width = w; c.height = Math.round((w * sh) / sw) || 90;
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.7);
}

async function makeThumbs(m) {
  const el = document.createElement('video');
  el.muted = true; el.preload = 'auto';
  try { await loadMeta(el, S.rt.urls.get(m.id)); } catch { return; }
  const n = Math.min(12, Math.max(3, Math.ceil(m.duration / 4)));
  const arr = [];
  for (let i = 0; i < n; i++) {
    await seekEl(el, (m.duration * (i + 0.5)) / n);
    arr.push(thumbFrom(el));
  }
  S.rt.thumbs.set(m.id, arr);
  el.removeAttribute('src'); el.load();
}

export async function decodeAudio(m) {
  const file = S.rt.files.get(m.id);
  if (!file) return false;
  let buf = null;
  if (file.size < 1.6e9) {
    try { buf = await audioCtx().decodeAudioData(await file.arrayBuffer()); } catch (e) { buf = null; }
  }
  if (!buf) {
    try {
      const M = await mb();
      const input = new M.Input({ formats: M.ALL_FORMATS, source: new M.BlobSource(file) });
      const track = await input.getPrimaryAudioTrack();
      if (track && (await track.canDecode())) {
        const sink = new M.AudioBufferSink(track);
        const parts = [];
        for await (const { buffer } of sink.buffers()) parts.push(buffer);
        if (parts.length) {
          const ch = parts[0].numberOfChannels, sr = parts[0].sampleRate, len = parts.reduce((a, b) => a + b.length, 0);
          buf = audioCtx().createBuffer(ch, len, sr);
          for (let c = 0; c < ch; c++) { let o = 0; const d = buf.getChannelData(c); for (const p of parts) { d.set(p.getChannelData(Math.min(c, p.numberOfChannels - 1)), o); o += p.length; } }
        }
      }
    } catch (e) { console.warn('mediabunny audio decode failed', e); }
  }
  if (!buf) { if (m.type === 'video') m.hasAudio = false; return false; }
  S.rt.buffers.set(m.id, buf);
  m.hasAudio = true;
  m.channels = buf.numberOfChannels; m.sampleRate = buf.sampleRate;
  S.rt.peaks.set(m.id, computePeaks(buf));
  return true;
}

export function computePeaks(buf, rate = 200) {
  const n = Math.ceil(buf.duration * rate), step = buf.sampleRate / rate;
  const out = new Float32Array(n);
  const chs = [...Array(buf.numberOfChannels)].map((_, i) => buf.getChannelData(i));
  for (let i = 0; i < n; i++) {
    let mx = 0;
    const a = Math.floor(i * step), b = Math.min(buf.length, Math.floor((i + 1) * step));
    for (const d of chs) for (let j = a; j < b; j += 4) { const v = Math.abs(d[j]); if (v > mx) mx = v; }
    out[i] = mx;
  }
  return out;
}

// ---------- transcoding & proxies via mediabunny (WebCodecs) ----------
export async function transcode(file, { width, label = 'media', bitrate } = {}) {
  const M = await mb();
  const input = new M.Input({ formats: M.ALL_FORMATS, source: new M.BlobSource(file) });
  const output = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new M.BufferTarget() });
  const conv = await M.Conversion.init({
    input, output,
    video: { width, codec: 'avc', bitrate: bitrate || (width ? 2_500_000 : M.QUALITY_HIGH), forceTranscode: true, fit: width ? 'contain' : undefined },
    audio: { codec: 'aac', forceTranscode: false },
  });
  if (!conv.isValid) {
    const why = conv.discardedTracks.map((d) => `${d.track.type}: ${d.reason}`).join('; ');
    throw new Error(`can't decode in this browser (${why || 'unsupported container'}). AVI/WMV/FLV/MXF/ProRes/DNx need the desktop FFmpeg build.`);
  }
  const prog = progressToast(`Transcoding ${label}`);
  conv.onProgress = (p) => prog.set(p);
  try { await conv.execute(); } finally { prog.done(); }
  return new Blob([output.target.buffer], { type: 'video/mp4' });
}

export async function makeProxy(m) {
  if (m.type !== 'video') return;
  const file = S.rt.files.get(m.id);
  const w = Math.min(960, m.width);
  const blob = await transcode(file, { width: w - (w % 2), label: 'proxy for ' + m.name, bitrate: 1_800_000 });
  S.rt.proxies.set(m.id, URL.createObjectURL(blob));
  m.proxy = true;
  toast(`Proxy ready: ${m.name}`, 'ok');
  bus.emit('media'); bus.emit('sources');
}

export function progressToast(label) {
  const host = document.querySelector('#toasts');
  const bar = h('div', { class: 'pbar' }, h('div'));
  const txt = h('span', {}, label + ' 0%');
  const el = h('div', { class: 'toast info' }, txt, bar);
  host?.append(el);
  return {
    set(p) { bar.firstChild.style.width = (p * 100).toFixed(1) + '%'; txt.textContent = `${label} ${(p * 100).toFixed(0)}%`; },
    done() { el.classList.add('out'); setTimeout(() => el.remove(), 400); },
  };
}

// ---------- playback element pool ----------
const pool = new Map();
export function videoEl(key, mediaId, noProxy = false) {
  const url = (!noProxy && S.useProxies && S.rt.proxies.get(mediaId)) || S.rt.urls.get(mediaId);
  let e = pool.get(key);
  if (e && e.url === url) return e.el;
  if (e) { e.el.pause(); e.el.removeAttribute('src'); e.el.load(); }
  const el = document.createElement('video');
  el.muted = true; el.playsInline = true; el.preload = 'auto'; el.crossOrigin = 'anonymous';
  el.src = url;
  pool.set(key, { el, url, mediaId });
  return el;
}
export function forEachPooled(fn) { for (const [k, v] of pool) fn(v.el, k, v); }
export function dropPooled(keep) {
  for (const [k, v] of pool) if (!keep.has(k)) { v.el.pause(); v.el.removeAttribute('src'); v.el.load(); pool.delete(k); }
}
export function dropPrefix(p) { for (const [k, v] of pool) if (k.startsWith(p)) { v.el.pause(); v.el.removeAttribute('src'); v.el.load(); pool.delete(k); } }
export function resetPool() { dropPooled(new Set()); }
bus.on('sources', resetPool);

// pick image for image / imgseq media at media-time t
export function imageAt(m, t) {
  const v = S.rt.images.get(m.id);
  if (!Array.isArray(v)) return v;
  const loopT = m.loop === false ? t : ((t % m.duration) + m.duration) % m.duration;
  let lo = 0, hi = v.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (v[mid].t <= loopT) lo = mid; else hi = mid - 1; }
  return v[lo].bmp;
}

// grab single frame of a media file as canvas (for analysis, freeze frames)
export async function grabFrame(mediaId, t, w) {
  const m = S.project.media[mediaId];
  if (m.type === 'image' || m.type === 'imgseq') {
    const src = imageAt(m, t);
    const c = document.createElement('canvas');
    c.width = w || src.width; c.height = Math.round((c.width * src.height) / src.width);
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    return c;
  }
  const el = analysisEl(mediaId);
  if (el.readyState < 1) await new Promise((r) => { el.onloadedmetadata = r; setTimeout(r, 4000); });
  await seekEl(el, Math.min(t, m.duration - 0.01));
  const c = document.createElement('canvas');
  c.width = w || el.videoWidth; c.height = Math.round((c.width * el.videoHeight) / el.videoWidth);
  c.getContext('2d', { willReadFrequently: true }).drawImage(el, 0, 0, c.width, c.height);
  return c;
}
const aEls = new Map();
export function analysisEl(mediaId) {
  let el = aEls.get(mediaId);
  if (!el) { el = document.createElement('video'); el.muted = true; el.preload = 'auto'; el.src = S.rt.urls.get(mediaId); aEls.set(mediaId, el); }
  return el;
}

// Relink: re-attach files to media after reopening a saved project
export async function relink(files) {
  let n = 0;
  for (const f of files) {
    const m = Object.values(S.project.media).find((x) => !S.rt.files.has(x.id) && x.name === f.name && (!x.size || x.size === f.size));
    if (!m) continue;
    const k = m.type === 'imgseq' ? 'image' : m.type;
    try { await importMedia(f, k, m.id); n++; } catch (e) { toast(`${f.name}: ${e.message}`, 'err'); }
  }
  toast(`Relinked ${n} file(s)`, n ? 'ok' : 'warn');
  bus.emit('media'); bus.emit('sources'); bus.emit('render');
}
export const missingMedia = () => Object.values(S.project.media).filter((m) => !S.rt.files.has(m.id) && !m.generated);
