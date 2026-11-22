// Lasteast Cut — core: state, project model, keyframes, undo/redo, helpers
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const uid = (p = 'id') => p + '_' + Math.random().toString(36).slice(2, 9);
export const deep = (o) => JSON.parse(JSON.stringify(o));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(9)) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
  return el;
}

export function fmtTC(t, fps = 30) {
  t = Math.max(0, Math.round((t || 0) * fps) / fps);
  const f = Math.round(t * fps) % Math.round(fps), s = Math.floor(t + 1e-6) % 60, m = Math.floor((t + 1e-6) / 60) % 60, hh = Math.floor((t + 1e-6) / 3600);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(hh)}:${p(m)}:${p(s)}:${p(f)}`;
}
export function fmtSec(t) {
  const m = Math.floor(t / 60), s = (t % 60).toFixed(1);
  return m ? `${m}:${s.padStart(4, '0')}` : `${s}s`;
}

// ---------- event bus ----------
const handlers = {};
export const bus = {
  on(e, f) { (handlers[e] ||= []).push(f); return () => (handlers[e] = handlers[e].filter((x) => x !== f)); },
  emit(e, d) { for (const f of handlers[e] || []) try { f(d); } catch (err) { console.error(e, err); } },
};

// ---------- toasts & dialogs ----------
export function toast(msg, kind = 'info', ms = 3800) {
  const host = $('#toasts');
  if (!host) return console.log(msg);
  const el = h('div', { class: 'toast ' + kind }, msg);
  host.append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 400); }, ms);
}
export function modal(title, body, buttons = [{ label: 'Close' }], opts = {}) {
  return new Promise((resolve) => {
    const close = (v) => { wrap.remove(); resolve(v); };
    const wrap = h('div', { class: 'modal-wrap', onmousedown: (e) => { if (e.target === wrap && !opts.sticky) close(null); } },
      h('div', { class: 'modal' + (opts.wide ? ' wide' : '') },
        h('div', { class: 'modal-h' }, h('span', {}, title), h('button', { class: 'ib', title: 'Close', onclick: () => close(null) }, '✕')),
        h('div', { class: 'modal-b' }, body),
        h('div', { class: 'modal-f' }, buttons.map((b) => h('button', { class: 'btn ' + (b.primary ? 'primary' : ''), onclick: () => close(b.value ?? b.label) }, b.label)))));
    document.body.append(wrap);
    const first = wrap.querySelector('input,select,textarea');
    if (first) setTimeout(() => first.focus(), 30);
  });
}
export async function promptText(title, value = '', label = '') {
  const inp = h('input', { class: 'inp', value, style: { width: '100%' } });
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') wrapBtn.click(); });
  let wrapBtn;
  const p = modal(title, h('div', {}, label ? h('div', { class: 'muted', style: { marginBottom: '6px' } }, label) : null, inp), [{ label: 'Cancel', value: null }, { label: 'OK', primary: true, value: 'ok' }]);
  setTimeout(() => { wrapBtn = [...document.querySelectorAll('.modal-f .btn.primary')].pop(); }, 0);
  const r = await p;
  return r === 'ok' ? inp.value : null;
}

// ---------- defaults ----------
export const defaultColor = () => ({
  exposure: 0, contrast: 0, brightness: 0, saturation: 0, vibrance: 0, temperature: 0, tint: 0,
  highlights: 0, shadows: 0, whites: 0, blacks: 0, gamma: 1,
  lift: [0, 0, 0], gammaW: [0, 0, 0], gain: [0, 0, 0],
  curves: { m: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] },
  hsl: Array.from({ length: 8 }, () => ({ h: 0, s: 0, l: 0 })),
  lut: null, lutMix: 1, on: true,
});
export const defaultProps = () => ({
  x: 0, y: 0, scale: 1, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, flipH: false, flipV: false,
  cropL: 0, cropR: 0, cropT: 0, cropB: 0, blend: 'normal', fit: 'contain',
  volume: 1, pan: 0, width: 1, fadeIn: 0, fadeOut: 0,
});
export const defaultAudio = () => ({
  eq: [0, 0, 0, 0, 0], comp: false, compThr: -24, compRatio: 3, reverb: 0, reverbSize: 2, echo: 0, echoTime: 0.3, echoFb: 0.35,
  denoise: 0, isolate: false, enhance: false, pitch: 0, keepPitch: true, normalize: null,
});
export const defaultText = () => ({
  content: 'Your Title', font: 'Inter', size: 96, weight: 700, italic: false, color: '#ffffff',
  gradient: false, grad1: '#c4a4ff', grad2: '#7c3aed', gradAngle: 90,
  stroke: false, strokeColor: '#000000', strokeWidth: 6,
  shadow: true, shadowColor: 'rgba(0,0,0,0.6)', shadowBlur: 12, shadowX: 0, shadowY: 4,
  bg: false, bgColor: 'rgba(15,10,30,0.75)', bgPad: 24, bgRadius: 14,
  align: 'center', letterSpacing: 0, lineHeight: 1.2, dir: 'auto', boxWidth: 1600,
  karaokeColor: '#a78bfa', words: null,
});
export const defaultAnim = () => ({ in: 'none', inDur: 0.5, out: 'none', outDur: 0.5 });

export function newTrack(kind, name) {
  return { id: uid('trk'), kind, name: name || kind[0].toUpperCase() + kind.slice(1), locked: false, hidden: false, muted: false, solo: false, volume: 1, pan: 0, eq: [0, 0, 0, 0, 0], comp: false, duckSource: false, duckTarget: false, h: kind === 'audio' ? 56 : 58 };
}
export function newSequence(name = 'Sequence 1') {
  return {
    id: uid('seq'), name,
    tracks: [newTrack('text', 'T1'), newTrack('overlay', 'V2'), newTrack('video', 'V1'), newTrack('audio', 'A1'), newTrack('audio', 'A2')],
    clips: [], markers: [],
  };
}
export function newProject(name = 'Untitled Project') {
  const seq = newSequence('Main');
  return {
    v: 1, id: uid('prj'), name,
    settings: { width: 1920, height: 1080, fps: 30, bg: '#000000', sampleRate: 48000, masterVolume: 1, limiter: true },
    media: {}, luts: {}, sequences: { [seq.id]: seq }, root: seq.id, fonts: [],
  };
}
export function newClip(o) {
  return Object.assign({
    id: uid('clp'), trackId: null, type: 'video', name: '', mediaId: null, start: 0, dur: 5, in: 0, speed: 1, reverse: false,
    locked: false, groupId: null, props: defaultProps(), color: defaultColor(), effects: [], kf: {}, audio: defaultAudio(),
    anim: defaultAnim(), trans: null, label: null,
  }, o);
}

// ---------- global state ----------
export const S = {
  project: newProject(),
  seqId: null,
  sel: new Set(),
  selTrack: null,
  playhead: 0,
  playing: false,
  zoom: 80, // px per second
  scrollX: 0,
  tool: 'select',
  snapping: true,
  ripple: false,
  linkAV: true,
  useProxies: false,
  previewScale: 0.5,
  loop: false,
  inPoint: null, outPoint: null,
  compare: false,
  kfPath: null,
  rt: { files: new Map(), urls: new Map(), proxies: new Map(), buffers: new Map(), peaks: new Map(), thumbs: new Map(), images: new Map(), frames: new Map(), analysis: new Map() },
};
S.seqId = S.project.root;

export const seq = (id = S.seqId) => S.project.sequences[id];
export const fps = () => S.project.settings.fps;
export const frame = () => 1 / S.project.settings.fps;
export const snapT = (t) => Math.round(t * fps()) / fps();
export function findClip(id) {
  for (const sq of Object.values(S.project.sequences)) {
    const c = sq.clips.find((c) => c.id === id);
    if (c) return { clip: c, seq: sq, track: sq.tracks.find((t) => t.id === c.trackId) };
  }
  return null;
}
export const trackOf = (clip, sq = seq()) => sq.tracks.find((t) => t.id === clip.trackId);
export const clipsOn = (trackId, sq = seq()) => sq.clips.filter((c) => c.trackId === trackId).sort((a, b) => a.start - b.start);
export const seqDuration = (sq = seq()) => sq.clips.reduce((m, c) => Math.max(m, c.start + c.dur), 0);
export const selected = () => seq().clips.filter((c) => S.sel.has(c.id));
export const isVisualKind = (k) => k === 'video' || k === 'overlay' || k === 'text';
export const clipHasAudio = (c) => c.type === 'audio' || ((c.type === 'video' || c.type === 'multicam') && S.project.media[mediaIdFor(c)]?.hasAudio) || c.type === 'nested';
export function mediaIdFor(c) {
  if (c.type === 'multicam') return c.angles?.[c.audioAngle ?? 0]?.mediaId;
  return c.mediaId;
}
export function srcTime(c, t) {
  // source time (seconds into the media) at timeline time t
  const local = t - c.start;
  return c.reverse ? c.in + (c.dur - local) * c.speed : c.in + local * c.speed;
}

// ---------- path get/set (arrays of {id} resolvable by id) ----------
export function getPath(o, path) {
  for (const seg of path.split('.')) {
    if (o == null) return undefined;
    o = Array.isArray(o) && isNaN(+seg) ? o.find((e) => e.id === seg) : o[seg];
  }
  return o;
}
export function setPath(o, path, v) {
  const segs = path.split('.');
  const last = segs.pop();
  for (const seg of segs) o = Array.isArray(o) && isNaN(+seg) ? o.find((e) => e.id === seg) : o[seg];
  if (o) o[last] = v;
}

// ---------- easing ----------
export const EASES = { linear: 'Linear', hold: 'Hold', easeIn: 'Ease In', easeOut: 'Ease Out', easeInOut: 'Ease In-Out', backOut: 'Back Out', bounce: 'Bounce', elastic: 'Elastic', bezier: 'Custom Bézier' };
function cubicBezier(x1, y1, x2, y2, x) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const sx = (t) => ((ax * t + bx) * t + cx) * t;
  let t = x;
  for (let i = 0; i < 8; i++) {
    const d = (3 * ax * t + 2 * bx) * t + cx;
    const e = sx(t) - x;
    if (Math.abs(e) < 1e-5) break;
    if (Math.abs(d) < 1e-6) break;
    t -= e / d;
  }
  if (t < 0 || t > 1) { let lo = 0, hi = 1; t = x; for (let i = 0; i < 30; i++) { const v = sx(t); if (v < x) lo = t; else hi = t; t = (lo + hi) / 2; } }
  return ((ay * t + by) * t + cy) * t;
}
export function ease(kind, p, bz) {
  switch (kind) {
    case 'hold': return 0;
    case 'easeIn': return cubicBezier(0.42, 0, 1, 1, p);
    case 'easeOut': return cubicBezier(0, 0, 0.58, 1, p);
    case 'easeInOut': return cubicBezier(0.42, 0, 0.58, 1, p);
    case 'backOut': { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2); }
    case 'bounce': { const n = 7.5625, d = 2.75; if (p < 1 / d) return n * p * p; if (p < 2 / d) return n * (p -= 1.5 / d) * p + 0.75; if (p < 2.5 / d) return n * (p -= 2.25 / d) * p + 0.9375; return n * (p -= 2.625 / d) * p + 0.984375; }
    case 'elastic': return p === 0 || p === 1 ? p : Math.pow(2, -10 * p) * Math.sin((p * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1;
    case 'bezier': return cubicBezier(...(bz || [0.25, 0.1, 0.25, 1]), p);
    default: return p;
  }
}
const mix = (a, b, p) => (Array.isArray(a) ? a.map((x, i) => x + (b[i] - x) * p) : typeof a === 'number' ? a + (b - a) * p : p < 1 ? a : b);
// value of an animatable property at clip-local time
export function val(clip, path, local) {
  const k = clip.kf?.[path];
  if (!k || !k.length) return getPath(clip, path);
  if (local <= k[0].t) return k[0].v;
  const last = k[k.length - 1];
  if (local >= last.t) return last.v;
  let i = 0;
  while (i < k.length - 1 && k[i + 1].t < local) i++;
  const a = k[i], b = k[i + 1];
  const p = (local - a.t) / Math.max(1e-6, b.t - a.t);
  return mix(a.v, b.v, ease(a.e || 'linear', p, a.bz));
}
export function setKey(clip, path, local, v) {
  const k = (clip.kf[path] ||= []);
  const f = frame() / 2;
  const ex = k.find((x) => Math.abs(x.t - local) < f);
  if (ex) ex.v = deep(v);
  else { k.push({ t: local, v: deep(v), e: 'easeInOut' }); k.sort((a, b) => a.t - b.t); }
}
export function hasKeyAt(clip, path, local) {
  return !!clip.kf?.[path]?.some((x) => Math.abs(x.t - local) < frame() / 2);
}
// set a property: if animated, writes a keyframe at playhead; else static value
export function setProp(clip, path, v) {
  const local = S.playhead - clip.start;
  if (clip.kf?.[path]?.length) setKey(clip, path, clamp(local, 0, clip.dur), v);
  else setPath(clip, path, v);
}

// ---------- undo/redo ----------
let snap = null;
const undoS = [], redoS = [];
const serial = () => JSON.stringify({ p: S.project, s: S.seqId });
export function resetHistory() { snap = serial(); undoS.length = 0; redoS.length = 0; }
export function commit(label = 'Edit') {
  const now = serial();
  if (now === snap) { bus.emit('change'); return; }
  if (snap) undoS.push({ label, s: snap });
  if (undoS.length > 150) undoS.shift();
  redoS.length = 0;
  snap = now;
  S.dirty = true;
  bus.emit('change');
}
function restore(str) {
  const o = JSON.parse(str);
  S.project = o.p;
  S.seqId = S.project.sequences[o.s] ? o.s : S.project.root;
  for (const id of [...S.sel]) if (!findClip(id)) S.sel.delete(id);
  snap = str;
  bus.emit('change');
  bus.emit('project');
}
export function undo() { const u = undoS.pop(); if (!u) return toast('Nothing to undo'); redoS.push({ label: u.label, s: snap }); restore(u.s); toast('Undo: ' + u.label, 'info', 1500); }
export function redo() { const r = redoS.pop(); if (!r) return toast('Nothing to redo'); undoS.push({ label: r.label, s: snap }); restore(r.s); toast('Redo: ' + r.label, 'info', 1500); }
export const canUndo = () => undoS.length > 0;

// ---------- storage helpers ----------
export const store = {
  get(k, d) { try { const v = localStorage.getItem('lc.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('lc.' + k, JSON.stringify(v)); } catch {} },
};

// ---------- file save (artifact downloads capability or anchor fallback) ----------
let dl = null, dlTried = false;
export async function saveFile(filename, data, mime = 'application/octet-stream') {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  if (!dlTried) {
    dlTried = true;
    try { dl = window.claude?.use ? await Promise.race([window.claude.use('downloads'), sleep(4000).then(() => null)]) : null; } catch { dl = null; }
  }
  if (dl) {
    try { await dl.save({ filename, data: blob }); toast('Saved ' + filename, 'ok'); return true; }
    catch (e) { if (e?.code === 'declined' || e?.code === 'viewer_declined') { toast('Download declined'); return false; } console.warn('downloads.save failed, falling back', e); }
  }
  try {
    const a = h('a', { href: URL.createObjectURL(blob), download: filename });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    toast('Downloading ' + filename, 'ok');
    return true;
  } catch (e) { toast('Could not save file: ' + e.message, 'err'); return false; }
}
export function pickFiles(accept = '*/*', multiple = true) {
  return new Promise((res) => {
    const i = h('input', { type: 'file', accept, multiple, style: { display: 'none' } });
    i.onchange = () => { res([...i.files]); i.remove(); };
    document.body.append(i); i.click();
  });
}
