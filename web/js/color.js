// Lasteast Cut — color science helpers: curves, LUTs (.cube), presets, scopes, wheels
import { S, h, clamp, bus, deep, defaultColor, val, uid, toast, saveFile } from './core.js';

// monotone cubic interpolation for curve points [[x,y],...]
export function curveSampler(pts) {
  pts = [...pts].sort((a, b) => a[0] - b[0]);
  const n = pts.length;
  if (n < 2) return (x) => x;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const d = [], m = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0; while (x > xs[i + 1]) i++;
    const hh = xs[i + 1] - xs[i], t = (x - xs[i]) / hh, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * hh * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * hh * m[i + 1];
  };
}
const isIdentity = (p) => p.length === 2 && p[0][0] === 0 && p[0][1] === 0 && p[1][0] === 1 && p[1][1] === 1;
const curveCache = new Map();
export function curveLut(curves) {
  const key = JSON.stringify(curves);
  if (curveCache.has(key)) return curveCache.get(key);
  const active = !(isIdentity(curves.m) && isIdentity(curves.r) && isIdentity(curves.g) && isIdentity(curves.b));
  const M = curveSampler(curves.m), Rr = curveSampler(curves.r), G = curveSampler(curves.g), B = curveSampler(curves.b);
  const lut = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const x = M(i / 255);
    lut[i * 4] = clamp(Rr(clamp(x, 0, 1)), 0, 1) * 255;
    lut[i * 4 + 1] = clamp(G(clamp(x, 0, 1)), 0, 1) * 255;
    lut[i * 4 + 2] = clamp(B(clamp(x, 0, 1)), 0, 1) * 255;
    lut[i * 4 + 3] = 255;
  }
  const r = { active, lut };
  curveCache.set(key, r);
  if (curveCache.size > 200) curveCache.delete(curveCache.keys().next().value);
  return r;
}

export const COLOR_KEYS = ['exposure', 'contrast', 'brightness', 'saturation', 'vibrance', 'temperature', 'tint', 'highlights', 'shadows', 'whites', 'blacks', 'gamma', 'lutMix'];
export function evalColor(clip, local, R) {
  const c = clip.color;
  const o = { on: c.on !== false, hsl: c.hsl, lift: val(clip, 'color.lift', local), gammaW: val(clip, 'color.gammaW', local), gain: val(clip, 'color.gain', local) };
  for (const k of COLOR_KEYS) o[k] = val(clip, 'color.' + k, local);
  const cl = curveLut(c.curves);
  o.curvesActive = cl.active; o.curveLut = cl.lut;
  if (c.lut && S.rt.luts?.get(c.lut)) o.lutTex = R.getLut3d(c.lut, S.rt.luts.get(c.lut));
  return o;
}
export const isNeutral = (c) => JSON.stringify({ ...c, on: true }) === JSON.stringify({ ...defaultColor(), on: true });

// ---------- .cube parse/export ----------
export function parseCube(txt, name) {
  let size = 0; const data = [];
  let dmin = [0, 0, 0], dmax = [1, 1, 1];
  for (const raw of txt.split(/\r?\n/)) {
    const l = raw.trim();
    if (!l || l[0] === '#') continue;
    if (l.startsWith('LUT_3D_SIZE')) size = +l.split(/\s+/)[1];
    else if (l.startsWith('DOMAIN_MIN')) dmin = l.split(/\s+/).slice(1).map(Number);
    else if (l.startsWith('DOMAIN_MAX')) dmax = l.split(/\s+/).slice(1).map(Number);
    else if (l.startsWith('LUT_1D_SIZE')) throw new Error('1D LUTs are not supported; use a 3D .cube');
    else if (/^[-\d.]/.test(l)) { const v = l.split(/\s+/).map(Number); if (v.length >= 3) data.push((v[0] - dmin[0]) / (dmax[0] - dmin[0]), (v[1] - dmin[1]) / (dmax[1] - dmin[1]), (v[2] - dmin[2]) / (dmax[2] - dmin[2])); }
  }
  if (!size || data.length !== size * size * size * 3) throw new Error('Invalid .cube file');
  return { name, size, data: Float32Array.from(data.map((x) => clamp(x, 0, 1))) };
}
export async function importLut(file) {
  const lut = parseCube(await file.text(), file.name.replace(/\.cube$/i, ''));
  const id = uid('lut');
  S.rt.luts.set(id, lut);
  S.rt.lutText = S.rt.lutText || new Map();
  S.rt.lutText.set(id, await file.text());
  S.project.luts[id] = { name: lut.name, size: lut.size };
  toast(`LUT "${lut.name}" (${lut.size}³) imported`, 'ok');
  bus.emit('luts');
  return id;
}
// export current clip grade as a 33³ .cube by rendering an identity lattice through the real shader
export async function exportCube(clip, R) {
  const N = 33, W = N * N, H = N;
  const px = new Uint8Array(W * H * 4);
  for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) {
    const x = b * N + r, y = g, i = (y * W + x) * 4;
    px[i] = (r / (N - 1)) * 255; px[i + 1] = (g / (N - 1)) * 255; px[i + 2] = (b / (N - 1)) * 255; px[i + 3] = 255;
  }
  const gl = R.gl;
  const src = R.texFrom(px, W, H);
  R.params(gl.NEAREST);
  const out = R.fbo(W, H);
  R.color(src, out, evalColor(clip, 0, R), { split: 0 });
  const res = new Uint8Array(W * H * 4);
  gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, res);
  R.free(out); gl.deleteTexture(src);
  let s = `TITLE "Lasteast Cut grade"\n# Created by Lasteast Cut\nLUT_3D_SIZE ${N}\nDOMAIN_MIN 0.0 0.0 0.0\nDOMAIN_MAX 1.0 1.0 1.0\n`;
  for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) {
    const i = (g * W + b * N + r) * 4;
    s += `${(res[i] / 255).toFixed(6)} ${(res[i + 1] / 255).toFixed(6)} ${(res[i + 2] / 255).toFixed(6)}\n`;
  }
  await saveFile((clip.name || 'grade') + '.cube', s, 'text/plain');
}

// ---------- cinematic presets (original Lasteast looks) ----------
const P = (o) => Object.assign(defaultColor(), o);
export const PRESETS = {
  'Lion Gold': P({ temperature: 22, contrast: 12, saturation: 8, highlights: -10, shadows: 6, gain: [0.04, 0.02, -0.03], lift: [0.01, 0, -0.02] }),
  'Teal & Ember': P({ contrast: 18, saturation: 10, lift: [-0.02, 0.01, 0.04], gain: [0.06, 0.02, -0.04], hsl: hslMod({ 1: { s: 0.15 }, 4: { h: 10, s: 0.1 }, 5: { h: -8 } }) }),
  'Violet Night': P({ exposure: -0.3, temperature: -25, tint: 18, contrast: 20, saturation: -10, lift: [0.02, 0, 0.05], blacks: -10 }),
  'Noir': P({ saturation: -100, contrast: 35, blacks: -12, whites: 8, curves: { m: [[0, 0], [0.25, 0.18], [0.75, 0.84], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] } }),
  'Faded Film': P({ contrast: -12, saturation: -18, curves: { m: [[0, 0.08], [0.5, 0.5], [1, 0.94]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0.03], [1, 0.97]] }, temperature: 8 }),
  'Bleach Bypass': P({ saturation: -55, contrast: 40, highlights: -8, shadows: -6 }),
  'Desert Heat': P({ temperature: 40, tint: 6, saturation: 15, contrast: 10, exposure: 0.1, gain: [0.05, 0.02, -0.06] }),
  'Arctic': P({ temperature: -38, saturation: -12, exposure: 0.15, highlights: 10, contrast: 6 }),
  'Neon Pop': P({ saturation: 35, vibrance: 30, contrast: 22, hsl: hslMod({ 6: { s: 0.3 }, 7: { s: 0.3 }, 5: { s: 0.2 } }) }),
  'Vintage 70s': P({ temperature: 26, saturation: -15, contrast: -6, curves: { m: [[0, 0.06], [1, 0.96]], r: [[0, 0.02], [1, 1]], g: [[0, 0], [1, 0.97]], b: [[0, 0.06], [1, 0.88]] } }),
  'Matte Portrait': P({ contrast: -8, shadows: 12, highlights: -15, saturation: -6, curves: { m: [[0, 0.06], [0.5, 0.52], [1, 0.97]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] } }),
  'Cyber Green': P({ tint: -30, contrast: 25, saturation: -20, gain: [-0.04, 0.05, -0.02], lift: [0, 0.03, 0.01] }),
};
function hslMod(m) { const a = Array.from({ length: 8 }, () => ({ h: 0, s: 0, l: 0 })); for (const [k, v] of Object.entries(m)) Object.assign(a[k], v); return a; }

// automatic color enhancement from pixel statistics (gray-world WB + percentile levels)
export function autoColor(px) {
  let r = 0, g = 0, b = 0, n = 0;
  const hist = new Uint32Array(256);
  for (let i = 0; i < px.length; i += 4) {
    r += px[i]; g += px[i + 1]; b += px[i + 2]; n++;
    hist[Math.round(0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2])]++;
  }
  r /= n; g /= n; b /= n;
  const pct = (p) => { let acc = 0; for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= n * p) return i / 255; } return 1; };
  const lo = pct(0.01), hi = pct(0.99), mid = pct(0.5);
  const avg = (r + g + b) / 3;
  const temperature = clamp(((b - r) / Math.max(1, avg)) * 120, -60, 60);
  const tint = clamp(((g - (r + b) / 2) / Math.max(1, avg)) * -140, -50, 50);
  return {
    temperature: Math.round(temperature), tint: Math.round(tint),
    blacks: Math.round(clamp((-lo / 0.12) * 100, -60, 0)),
    whites: Math.round(clamp(((1 - hi) / 0.12) * 100, 0, 60)),
    exposure: +clamp(Math.log2(0.45 / Math.max(0.05, mid)), -1.5, 1.5).toFixed(2),
    contrast: Math.round(clamp((0.8 - (hi - lo)) * 60, -20, 30)),
    vibrance: 15,
  };
}

// ---------- scopes ----------
export function drawScopes(px, w, h, cvs) {
  const { wave, vec, hist, parade } = cvs;
  if (wave) {
    const c = wave.getContext('2d'), W = wave.width, H = wave.height;
    const img = c.createImageData(W, H); const d = img.data;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4; const L = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      const X = Math.floor((x / w) * W), Y = H - 1 - Math.floor((L / 255) * (H - 1));
      const j = (Y * W + X) * 4; d[j] = Math.min(255, d[j] + 30); d[j + 1] = Math.min(255, d[j + 1] + 50); d[j + 2] = Math.min(255, d[j + 2] + 35); d[j + 3] = 255;
    }
    c.fillStyle = '#0a0a0f'; c.fillRect(0, 0, W, H); c.putImageData(img, 0, 0);
    grid(c, W, H);
  }
  if (parade) {
    const c = parade.getContext('2d'), W = parade.width, H = parade.height;
    const img = c.createImageData(W, H); const d = img.data; const third = W / 3;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const X = Math.floor(ch * third + (x / w) * third), Y = H - 1 - Math.floor((px[i + ch] / 255) * (H - 1));
        const j = (Y * W + X) * 4; d[j + ch] = Math.min(255, d[j + ch] + 60); d[j + 3] = 255;
      }
    }
    c.fillStyle = '#0a0a0f'; c.fillRect(0, 0, W, H); c.putImageData(img, 0, 0); grid(c, W, H);
  }
  if (vec) {
    const c = vec.getContext('2d'), W = vec.width, H = vec.height, R = Math.min(W, H) / 2 - 6;
    c.fillStyle = '#0a0a0f'; c.fillRect(0, 0, W, H);
    c.strokeStyle = '#2a2540'; c.beginPath(); c.arc(W / 2, H / 2, R, 0, 7); c.stroke();
    c.beginPath(); c.moveTo(W / 2 - R, H / 2); c.lineTo(W / 2 + R, H / 2); c.moveTo(W / 2, H / 2 - R); c.lineTo(W / 2, H / 2 + R); c.stroke();
    // skin-tone line (~123°)
    c.strokeStyle = '#5b4a2a'; c.beginPath(); c.moveTo(W / 2, H / 2); c.lineTo(W / 2 + Math.cos(-2.15) * R, H / 2 + Math.sin(-2.15) * R); c.stroke();
    const targets = { R: [0.439, -0.368], G: [-0.291, -0.439], B: [-0.148, 0.439], Y: [0.148, -0.439], C: [-0.439, 0.071], M: [0.291, 0.368] };
    c.fillStyle = '#6d5f99'; c.font = '9px sans-serif';
    for (const [k, [cr, cb]] of Object.entries(targets)) c.fillText(k, W / 2 + cb * R * 1.9 - 3, H / 2 - cr * R * 1.9 + 3);
    const img = c.getImageData(0, 0, W, H), d = img.data;
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i] / 255, g = px[i + 1] / 255, b = px[i + 2] / 255;
      const cb = -0.1146 * r - 0.3854 * g + 0.5 * b, cr = 0.5 * r - 0.4542 * g - 0.0458 * b;
      const X = Math.round(W / 2 + cb * R * 1.9), Y = Math.round(H / 2 - cr * R * 1.9);
      if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
      const j = (Y * W + X) * 4; d[j] = Math.min(255, d[j] + 40); d[j + 1] = Math.min(255, d[j + 1] + 30); d[j + 2] = Math.min(255, d[j + 2] + 60);
    }
    c.putImageData(img, 0, 0);
  }
  if (hist) {
    const c = hist.getContext('2d'), W = hist.width, H = hist.height;
    const bins = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
    for (let i = 0; i < px.length; i += 4) { bins[0][px[i]]++; bins[1][px[i + 1]]++; bins[2][px[i + 2]]++; bins[3][Math.round(0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2])]++; }
    const mx = Math.max(1, ...bins.flatMap((b) => [...b].slice(2, 254)));
    c.fillStyle = '#0a0a0f'; c.fillRect(0, 0, W, H);
    c.globalCompositeOperation = 'lighter';
    ['rgba(255,70,70,.55)', 'rgba(70,255,120,.55)', 'rgba(80,120,255,.55)', 'rgba(220,220,240,.35)'].forEach((col, k) => {
      c.fillStyle = col; c.beginPath(); c.moveTo(0, H);
      for (let i = 0; i < 256; i++) c.lineTo((i / 255) * W, H - Math.min(1, bins[k][i] / mx) * (H - 4));
      c.lineTo(W, H); c.fill();
    });
    c.globalCompositeOperation = 'source-over';
  }
}
function grid(c, W, H) {
  c.strokeStyle = 'rgba(140,120,200,.18)'; c.lineWidth = 1; c.fillStyle = 'rgba(160,150,200,.5)'; c.font = '9px sans-serif';
  for (let k = 0; k <= 4; k++) { const y = Math.round((k / 4) * (H - 1)) + 0.5; c.beginPath(); c.moveTo(0, y); c.lineTo(W, y); c.stroke(); c.fillText(String(100 - k * 25), 2, Math.min(H - 2, y + 9)); }
}

// ---------- widgets ----------
// color wheel: value [r,g,b] offsets in -0.5..0.5 ; plus a master slider
export function colorWheel(label, get, set, onCommit) {
  const size = 104;
  const cv = h('canvas', { width: size, height: size, class: 'wheel' });
  const ctx = cv.getContext('2d');
  const draw = () => {
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const dx = (x - size / 2) / (size / 2 - 3), dy = (y - size / 2) / (size / 2 - 3), r = Math.hypot(dx, dy);
      const i = (y * size + x) * 4;
      if (r > 1) { img.data[i + 3] = 0; continue; }
      const a = Math.atan2(-dy, dx);
      const [R, G, B] = hueRGB(a);
      const s = r * 0.85;
      img.data[i] = (0.5 + (R - 0.5) * s) * 200 + 20; img.data[i + 1] = (0.5 + (G - 0.5) * s) * 200 + 20; img.data[i + 2] = (0.5 + (B - 0.5) * s) * 200 + 20; img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    const v = get();
    const avg = (v[0] + v[1] + v[2]) / 3;
    const [px, py] = rgbToXY(v.map((x) => x - avg));
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(size / 2 + px * (size / 2 - 3), size / 2 - py * (size / 2 - 3), 5, 0, 7); ctx.stroke();
  };
  let drag = false;
  const move = (e) => {
    const r = cv.getBoundingClientRect();
    let dx = ((e.clientX - r.left) / r.width - 0.5) * 2, dy = -((e.clientY - r.top) / r.height - 0.5) * 2;
    const m = Math.hypot(dx, dy); if (m > 1) { dx /= m; dy /= m; }
    const v = get(), avg = (v[0] + v[1] + v[2]) / 3;
    const off = xyToRGB(dx, dy).map((x) => x * 0.25);
    set(off.map((x) => +(x + avg).toFixed(4)));
    draw();
  };
  cv.onpointerdown = (e) => { drag = true; cv.setPointerCapture(e.pointerId); move(e); };
  cv.onpointermove = (e) => drag && move(e);
  cv.onpointerup = () => { drag = false; onCommit(); };
  cv.ondblclick = () => { set([0, 0, 0]); draw(); onCommit(); };
  const master = h('input', { type: 'range', min: -0.5, max: 0.5, step: 0.005, value: (get()[0] + get()[1] + get()[2]) / 3, class: 'rng' });
  master.oninput = () => { const v = get(), avg = (v[0] + v[1] + v[2]) / 3, d = +master.value - avg; set(v.map((x) => +(x + d).toFixed(4))); draw(); };
  master.onchange = onCommit;
  draw();
  return h('div', { class: 'wheel-box' }, h('div', { class: 'lbl' }, label), cv, master);
}
function hueRGB(a) { const t = ((a / (Math.PI * 2)) % 1 + 1) % 1; const f = (n) => clamp(Math.abs(((t * 6 + n) % 6) - 3) - 1, 0, 1); return [f(0), f(4), f(2)]; }
function xyToRGB(x, y) { const a = Math.atan2(y, x), m = Math.hypot(x, y); const [r, g, b] = hueRGB(a); const avg = (r + g + b) / 3; return [(r - avg) * m * 2, (g - avg) * m * 2, (b - avg) * m * 2]; }
function rgbToXY(v) { const x = v[0] - 0.5 * v[1] - 0.5 * v[2], y = 0.866 * (v[1] - v[2]); const m = Math.hypot(v[0], v[1], v[2]) * 4 / 1.2; const a = Math.atan2(y, x); return [Math.cos(a) * Math.min(1, m), Math.sin(a) * Math.min(1, m)]; }

export function curveEditor(get, set, onCommit) {
  const W = 236, H = 180;
  const cv = h('canvas', { width: W, height: H, class: 'curve' });
  const ctx = cv.getContext('2d');
  let ch = 'm', drag = -1;
  const cols = { m: '#e8e4f5', r: '#ff5a5a', g: '#4be37f', b: '#5a8cff' };
  const draw = () => {
    const cur = get();
    ctx.fillStyle = '#0c0b12'; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#25213a';
    for (let k = 1; k < 4; k++) { ctx.beginPath(); ctx.moveTo((k * W) / 4, 0); ctx.lineTo((k * W) / 4, H); ctx.moveTo(0, (k * H) / 4); ctx.lineTo(W, (k * H) / 4); ctx.stroke(); }
    for (const k of ['r', 'g', 'b', 'm']) {
      const f = curveSampler(cur[k]);
      ctx.strokeStyle = k === ch ? cols[k] : cols[k] + '55'; ctx.lineWidth = k === ch ? 2 : 1;
      ctx.beginPath();
      for (let x = 0; x <= W; x++) { const y = H - clamp(f(x / W), 0, 1) * H; x ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
      ctx.stroke();
    }
    for (const [x, y] of cur[ch]) { ctx.fillStyle = cols[ch]; ctx.beginPath(); ctx.arc(x * W, H - y * H, 4, 0, 7); ctx.fill(); }
  };
  const pos = (e) => { const r = cv.getBoundingClientRect(); return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp(1 - (e.clientY - r.top) / r.height, 0, 1)]; };
  cv.onpointerdown = (e) => {
    const cur = deep(get()); const [x, y] = pos(e);
    let i = cur[ch].findIndex(([px, py]) => Math.hypot(px - x, (py - y) * (H / W)) < 0.04);
    if (e.button === 2 || e.altKey) { if (i > 0 && i < cur[ch].length - 1) { cur[ch].splice(i, 1); set(cur); draw(); onCommit(); } return; }
    if (i < 0) { cur[ch].push([x, y]); cur[ch].sort((a, b) => a[0] - b[0]); i = cur[ch].findIndex((p) => p[0] === x); set(cur); }
    drag = i; cv.setPointerCapture(e.pointerId); draw();
  };
  cv.oncontextmenu = (e) => e.preventDefault();
  cv.onpointermove = (e) => {
    if (drag < 0) return;
    const cur = deep(get()); let [x, y] = pos(e); const pts = cur[ch];
    if (drag === 0) x = 0; else if (drag === pts.length - 1) x = 1; else x = clamp(x, pts[drag - 1][0] + 0.01, pts[drag + 1][0] - 0.01);
    pts[drag] = [+x.toFixed(4), +y.toFixed(4)]; set(cur); draw();
  };
  cv.onpointerup = () => { if (drag >= 0) onCommit(); drag = -1; };
  const tabs = h('div', { class: 'seg' }, ['m', 'r', 'g', 'b'].map((k) => h('button', { class: 'segb' + (k === ch ? ' on' : ''), style: { color: cols[k] }, onclick: (e) => { ch = k; [...tabs.children].forEach((b) => b.classList.remove('on')); e.target.classList.add('on'); draw(); } }, k === 'm' ? 'Luma' : k.toUpperCase())),
    h('button', { class: 'segb', title: 'Reset channel', onclick: () => { const cur = deep(get()); cur[ch] = [[0, 0], [1, 1]]; set(cur); draw(); onCommit(); } }, '↺'));
  draw();
  return h('div', { class: 'curve-box' }, tabs, cv, h('div', { class: 'muted tiny' }, 'Click to add point · drag · Alt/right-click to delete'));
}
