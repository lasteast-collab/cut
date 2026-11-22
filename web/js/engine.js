// Lasteast Cut — render engine: timeline evaluation, layer pipeline, playback sync
import { S, bus, seq, val, srcTime, clamp, isVisualKind, fps, seqDuration, snapT } from './core.js';
import { Renderer, mat, TRANSITIONS, BLENDS } from './gl.js';
import { videoEl, imageAt, seekEl, dropPooled } from './media.js';
import { renderText, animTransform } from './text.js';
import { evalColor } from './color.js';

export const EFFECTS = {
  gblur: { name: 'Gaussian Blur', cat: 'Blur', p: { radius: [0, 80, 12, 0.5] } },
  dblur: { name: 'Directional Blur', cat: 'Blur', p: { angle: [0, 360, 0, 1], length: [0, 300, 40, 1] } },
  mblur: { name: 'Motion Blur', cat: 'Blur', p: { shutter: [0, 3, 1, 0.05], angle: [0, 360, 0, 1], length: [0, 300, 0, 1] }, info: 'Uses keyframed motion; angle/length add constant blur' },
  glow: { name: 'Glow', cat: 'Light', p: { threshold: [0, 1, 0.6, 0.01], radius: [0, 80, 24, 1], intensity: [0, 4, 1.2, 0.05] } },
  lens: { name: 'Lens Distortion', cat: 'Lens', p: { amount: [-1, 1, 0.35, 0.01], zoom: [0.5, 2, 1, 0.01] } },
  lenscorr: { name: 'Lens Correction', cat: 'Lens', p: { k1: [-1, 1, -0.25, 0.01], zoom: [0.5, 2, 1.06, 0.01] } },
  chroma_ab: { name: 'Chromatic Aberration', cat: 'Lens', p: { amount: [0, 4, 1, 0.05] } },
  grain: { name: 'Film Grain', cat: 'Stylize', p: { amount: [0, 1, 0.3, 0.01], size: [1, 6, 1.5, 0.1] } },
  vhs: { name: 'VHS', cat: 'Stylize', p: { amount: [0, 1, 0.7, 0.01] } },
  glitch: { name: 'Glitch', cat: 'Stylize', p: { amount: [0, 1, 0.5, 0.01], block: [2, 60, 16, 1], speed: [0, 4, 1, 0.05] } },
  rgbsplit: { name: 'RGB Split', cat: 'Stylize', p: { x: [-60, 60, 10, 0.5], y: [-60, 60, 0, 0.5] } },
  noise: { name: 'Noise', cat: 'Stylize', p: { amount: [0, 1, 0.15, 0.01], mono: [0, 1, 0, 1] } },
  sharpen: { name: 'Sharpen', cat: 'Detail', p: { amount: [0, 3, 0.8, 0.05], radius: [0.5, 4, 1, 0.1] } },
  vignette: { name: 'Vignette', cat: 'Light', p: { amount: [0, 1, 0.6, 0.01], size: [0.3, 1.6, 0.95, 0.01], soft: [0.01, 1, 0.5, 0.01], roundness: [0, 1, 1, 0.01] } },
  pixelate: { name: 'Pixelation', cat: 'Stylize', p: { size: [1, 120, 16, 1] } },
  mosaic: { name: 'Mosaic', cat: 'Stylize', p: { size: [4, 120, 28, 1] } },
  chromakey: { name: 'Chroma Key', cat: 'Keying', p: { key: ['color', '#00d84a'], sim: [0, 1, 0.38, 0.01], smooth: [0, 1, 0.12, 0.01], spill: [0, 1, 0.3, 0.01] } },
  bgremove: { name: 'AI Background Removal', cat: 'AI', ai: true, p: { threshold: [0, 1, 0.5, 0.01], feather: [0, 1, 0.25, 0.01], mode: ['select', 'transparent', ['transparent', 'color', 'blur', 'media']], fill: ['color', '#1a1033'], blur: [0, 80, 30, 1], media: ['media', ''] }, info: 'On-device MediaPipe selfie segmentation (person/foreground)' },
  objremove: { name: 'Object Removal', cat: 'AI', p: { x: [0, 1, 0.4, 0.005], y: [0, 1, 0.4, 0.005], w: [0.01, 1, 0.15, 0.005], h: [0.01, 1, 0.15, 0.005], feather: [0, 0.5, 0.15, 0.01] }, info: 'Fills the box from its surroundings (Coons-patch inpainting). Keyframe the box to follow a moving object.' },
  faceblur: { name: 'Face Blur (tracked)', cat: 'AI', ai: true, p: { mode: ['select', 'pixelate', ['pixelate', 'blur']], size: [2, 60, 18, 1], expand: [1, 2.5, 1.4, 0.05] }, info: 'Needs AI Studio › Track faces on this clip' },
  stabilize: { name: 'Stabilization', cat: 'Motion', p: { smooth: [1, 90, 20, 1], zoom: [1, 1.4, 1.08, 0.01] }, info: 'Analyze first (button below)' },
};

export const E = { R: null, canvas: null, W: 0, H: 0, playing: false, hooks: {}, stats: { fps: 0 } };

export function initEngine(canvas) {
  E.canvas = canvas;
  E.R = new Renderer(canvas);
  resize();
  bus.on('render', requestRender);
  bus.on('change', requestRender);
  bus.on('settings', () => { resize(); requestRender(); });
}
export function resize() {
  const st = S.project.settings;
  const k = S.previewScale;
  E.canvas.width = Math.max(2, Math.round(st.width * k)); E.canvas.height = Math.max(2, Math.round(st.height * k));
  E.W = E.canvas.width; E.H = E.canvas.height;
  bus.emit('viewer-resize');
}

// ---------------------------------------------------------------- evaluation
// returns list of render items (bottom→top) for a sequence at time t
export function layersAt(sq, t) {
  const items = [];
  const vis = sq.tracks.filter((tr) => isVisualKind(tr.kind) && !tr.hidden);
  for (let ti = vis.length - 1; ti >= 0; ti--) {
    const tr = vis[ti];
    const list = sq.clips.filter((c) => c.trackId === tr.id).sort((a, b) => a.start - b.start);
    let done = false;
    for (let i = 0; i < list.length && !done; i++) {
      const c = list[i], nx = list[i + 1], pv = list[i - 1];
      // transition into next
      if (nx && nx.trans && Math.abs(nx.start - (c.start + c.dur)) < 1.5 / fps()) {
        const d = Math.min(nx.trans.dur, c.dur, nx.dur), a = nx.start - d / 2, b = nx.start + d / 2;
        if (t >= a && t < b) { items.push({ trans: nx.trans, a: c, b: nx, p: (t - a) / d, track: tr }); done = true; break; }
      }
      if (t >= c.start && t < c.start + c.dur) {
        if (pv && c.trans && Math.abs(c.start - (pv.start + pv.dur)) < 1.5 / fps()) {
          const d = Math.min(c.trans.dur, c.dur, pv.dur), a = c.start - d / 2;
          if (t < c.start + d / 2) { items.push({ trans: c.trans, a: pv, b: c, p: (t - a) / d, track: tr }); done = true; break; }
        }
        // transition at clip start with nothing before (fade in from transparent)
        if (c.trans && !pv || (c.trans && pv && Math.abs(c.start - (pv.start + pv.dur)) >= 1.5 / fps())) {
          const d = Math.min(c.trans.dur, c.dur);
          if (t < c.start + d) { items.push({ trans: c.trans, a: null, b: c, p: (t - c.start) / d, track: tr }); done = true; break; }
        }
        items.push({ clip: c, track: tr });
        done = true;
      }
    }
  }
  return items;
}

// all video sources needed at time t (flattened through nested sequences)
export function activeSources(sq, t, depth = 0, out = [], prefix = '') {
  if (depth > 4) return out;
  for (const it of layersAt(sq, t)) {
    for (const c of it.trans ? [it.a, it.b] : [it.clip]) {
      if (!c) continue;
      if (c.type === 'video') out.push({ key: prefix + c.id, mediaId: c.mediaId, t: srcTime(c, t), clip: c });
      else if (c.type === 'multicam') {
        const ang = c.angles[c.angle] || c.angles[0];
        if (ang) out.push({ key: prefix + c.id + ':' + c.angle, mediaId: ang.mediaId, t: srcTime(c, t) + (ang.offset || 0), clip: c });
      } else if (c.type === 'nested' && S.project.sequences[c.seqId]) activeSources(S.project.sequences[c.seqId], srcTime(c, t), depth + 1, out, prefix + c.id + '/');
    }
  }
  return out;
}

// ---------------------------------------------------------------- render
function sourceFor(ctx, c, t, depth, prefix) {
  const R = ctx.R, local = t - c.start;
  if (c.type === 'video' || c.type === 'multicam') {
    let key = prefix + c.id, mid = c.mediaId, off = 0;
    if (c.type === 'multicam') { const ang = c.angles[c.angle] || c.angles[0]; if (!ang) return null; key += ':' + c.angle; mid = ang.mediaId; off = ang.offset || 0; }
    const el = videoEl(ctx.pref + key, mid, ctx.export);
    const tex = el.readyState >= 2 ? R.upload('v:' + ctx.pref + key, el) : R.texCache.get('v:' + ctx.pref + key);
    if (!tex || !tex.w) return null;
    const m = S.project.media[mid];
    return { t: tex.t, w: m?.width || tex.w, h: m?.height || tex.h, el, srcT: srcTime(c, t) + off };
  }
  if (c.type === 'image') {
    const m = S.project.media[c.mediaId]; if (!m) return null;
    const img = imageAt(m, srcTime(c, t)); if (!img) return null;
    const key = 'i:' + c.mediaId + ':' + (Array.isArray(S.rt.images.get(m.id)) ? S.rt.images.get(m.id).findIndex((f) => f.bmp === img) : 0);
    const tex = R.upload(key, img, !R.texCache.has(key));
    return { t: tex.t, w: m.width, h: m.height, el: img };
  }
  if (c.type === 'text') {
    const cv = renderText(c, local);
    const tex = R.upload('t:' + ctx.pref + c.id, cv);
    return { t: tex.t, w: cv.width * ctx.k, h: cv.height * ctx.k, text: true, el: cv };
  }
  if (c.type === 'solid') {
    const key = 's:' + c.solid;
    if (!R.texCache.has(key)) { const cv = document.createElement('canvas'); cv.width = cv.height = 4; const g = cv.getContext('2d'); g.fillStyle = c.solid || '#7c3aed'; g.fillRect(0, 0, 4, 4); R.upload(key, cv); }
    return { t: R.texCache.get(key).t, w: S.project.settings.width, h: S.project.settings.height };
  }
  if (c.type === 'gradient') {
    const key = 'g:' + c.solid + c.solid2;
    if (!R.texCache.has(key)) { const cv = document.createElement('canvas'); cv.width = 256; cv.height = 256; const g = cv.getContext('2d'); const gr = g.createLinearGradient(0, 0, 256, 256); gr.addColorStop(0, c.solid); gr.addColorStop(1, c.solid2); g.fillStyle = gr; g.fillRect(0, 0, 256, 256); R.upload(key, cv); }
    return { t: R.texCache.get(key).t, w: S.project.settings.width, h: S.project.settings.height };
  }
  if (c.type === 'nested') {
    const sub = S.project.sequences[c.seqId];
    if (!sub || depth > 4) return null;
    const f = R.fbo(ctx.W, ctx.H);
    renderSeq(ctx, sub, srcTime(c, t), f, depth + 1, prefix + c.id + '/');
    ctx.tmp.push(f);
    return { t: f.t, w: S.project.settings.width, h: S.project.settings.height, flipped: true };
  }
  return null;
}

function renderClipLayer(ctx, c, t, out, depth, prefix, accum) {
  const R = ctx.R, local = t - c.start;
  let src;
  if (c.type === 'adjust') src = { t: accum.t, w: S.project.settings.width, h: S.project.settings.height, flipped: true };
  else src = sourceFor(ctx, c, t, depth, prefix);
  if (!src) return false;
  // effect space size (source pixels, capped to output size)
  const capW = ctx.W * 1.0, capH = ctx.H * 1.0;
  const sc = Math.min(1, capW / src.w, capH / src.h, 1);
  let fw = Math.max(2, Math.round(src.w * (src.text ? 1 : sc))), fh = Math.max(2, Math.round(src.h * (src.text ? 1 : sc)));
  if (src.text) { fw = Math.max(2, Math.round(src.el.width)); fh = Math.max(2, Math.round(src.el.height)); }
  let A = R.fbo(fw, fh), B = R.fbo(fw, fh);
  const flipV = (c.props.flipV ? 1 : 0) ^ (src.flipped ? 1 : 0);
  R.color(src.t, A, evalColor(c, local, R), { flipH: c.props.flipH, flipV, split: S.compare && ctx.preview && S.sel.has(c.id) ? 0.5 : 0 });
  const swap = () => { const x = A; A = B; B = x; };
  const P = (fx, k) => val(c, `effects.${fx.id}.p.${k}`, local);
  const pxs = fw / Math.max(1, ctx.W) * (S.project.settings.width / Math.max(1, ctx.W)) ; // not used for most
  const an = animTransform(c, local);
  const effects = [...(c.effects || [])];
  if (an.blur > 0.5) effects.push({ id: '_animblur', type: 'gblur', on: true, p: { radius: an.blur } });
  let stab = null;
  for (const fx of effects) {
    if (fx.on === false) continue;
    const g = (k) => (fx.id === '_animblur' ? fx.p[k] : P(fx, k));
    const k = fw / src.w; // effect px scale
    switch (fx.type) {
      case 'gblur': { const r = g('radius') * k * (src.text ? 1 : 1); if (r < 0.3) break; R.fx('blurH', A.t, B, { radius: r }); swap(); R.fx('blurV', A.t, B, { radius: r }); swap(); break; }
      case 'dblur': { const a = (g('angle') * Math.PI) / 180, l = g('length') * k; if (l < 0.5) break; R.fx('dblur', A.t, B, { dir: [Math.cos(a) * l, Math.sin(a) * l] }); swap(); break; }
      case 'mblur': {
        const p0 = [val(c, 'props.x', local - 0.5 / fps()), val(c, 'props.y', local - 0.5 / fps())], p1 = [val(c, 'props.x', local + 0.5 / fps()), val(c, 'props.y', local + 0.5 / fps())];
        const a = (g('angle') * Math.PI) / 180, l = g('length');
        const sh = g('shutter');
        const vx = (p1[0] - p0[0]) * sh + Math.cos(a) * l, vy = -(p1[1] - p0[1]) * sh + Math.sin(a) * l;
        if (Math.hypot(vx, vy) < 0.5) break;
        R.fx('dblur', A.t, B, { dir: [vx * k, vy * k] }); swap(); break;
      }
      case 'glow': {
        const G1 = R.fbo(fw, fh), G2 = R.fbo(fw, fh);
        R.fx('glowPick', A.t, G1, { threshold: g('threshold') });
        const r = g('radius') * k;
        R.fx('blurH', G1.t, G2, { radius: r }); R.fx('blurV', G2.t, G1, { radius: r });
        R.fx('addMix', A.t, B, { amount: g('intensity') }, { B: G1.t }); swap();
        R.free(G1); R.free(G2); break;
      }
      case 'lens': R.fx('lens', A.t, B, { amount: g('amount'), zoom: g('zoom') }); swap(); break;
      case 'lenscorr': R.fx('lens', A.t, B, { amount: g('k1'), zoom: g('zoom') }); swap(); break;
      case 'chroma_ab': R.fx('chroma_ab', A.t, B, { amount: g('amount') }); swap(); break;
      case 'grain': R.fx('grain', A.t, B, { amount: g('amount'), size: g('size'), time: t }); swap(); break;
      case 'vhs': R.fx('vhs', A.t, B, { amount: g('amount'), time: t }); swap(); break;
      case 'glitch': R.fx('glitch', A.t, B, { amount: g('amount'), block: g('block'), speed: g('speed'), time: t }); swap(); break;
      case 'rgbsplit': R.fx('rgbsplit', A.t, B, { off: [g('x') * k, g('y') * k] }); swap(); break;
      case 'noise': R.fx('noise', A.t, B, { amount: g('amount'), mono: g('mono'), time: t }); swap(); break;
      case 'sharpen': R.fx('sharpen', A.t, B, { amount: g('amount'), radius: g('radius') }); swap(); break;
      case 'vignette': R.fx('vignette', A.t, B, { amount: g('amount'), size: g('size'), soft: g('soft'), roundness: g('roundness') }); swap(); break;
      case 'pixelate': R.fx('pixelate', A.t, B, { size: g('size') * k }); swap(); break;
      case 'mosaic': R.fx('mosaic', A.t, B, { size: g('size') * k }); swap(); break;
      case 'chromakey': R.fx('chromakey', A.t, B, { key: hex3(fx.p.key), sim: g('sim'), smooth_: g('smooth'), spill: g('spill') }); swap(); break;
      case 'objremove': { const x = g('x'), y = g('y'), w = g('w'), hh = g('h'); R.fx('objremove', A.t, B, { rect: [x, 1 - y - hh, w, hh], feather: g('feather') }); swap(); break; }
      case 'faceblur': {
        const faces = facesAt(c, src.srcT ?? srcTime(c, t));
        for (const f of faces) {
          const ex = g('expand'), w = f.w * ex, hh = f.h * ex, x = f.x + f.w / 2 - w / 2, y = f.y + f.h / 2 - hh / 2;
          R.fx('regionFx', A.t, B, { rect: [c.props.flipH ? 1 - x - w : x, c.props.flipV ? y : 1 - y - hh, w, hh], size: g('size') * k, mode: fx.p.mode === 'blur' ? 1 : 0 }); swap();
        }
        break;
      }
      case 'bgremove': {
        const mask = E.hooks.mask?.(ctx, c, src);
        if (!mask) break;
        const mt = R.upload('m:' + ctx.pref + c.id, mask);
        const mode = { transparent: 0, color: 1, blur: 2, media: 2 }[fx.p.mode] ?? 0;
        let bg = null;
        if (fx.p.mode === 'blur') { bg = R.fbo(fw, fh); const t2 = R.fbo(fw, fh); R.fx('blurH', A.t, t2, { radius: g('blur') * k }); R.fx('blurV', t2.t, bg, { radius: g('blur') * k }); R.free(t2); }
        else if (fx.p.mode === 'media' && fx.p.media && S.project.media[fx.p.media]) {
          const m = S.project.media[fx.p.media];
          let tex = null;
          if (m.type === 'video') { const el = videoEl(ctx.pref + 'bg:' + c.id, m.id, ctx.export); tex = R.upload('v:bg:' + ctx.pref + c.id, el); }
          else tex = R.upload('i:' + m.id + ':0', imageAt(m, 0), !R.texCache.has('i:' + m.id + ':0'));
          bg = R.fbo(fw, fh); R.color(tex.t, bg, evalColor({ color: { ...c.color, on: false }, kf: {} }, 0, R), {});
        }
        R.fx('maskApply', A.t, B, { threshold: g('threshold'), feather: g('feather'), mode, fill: hex3(fx.p.fill), mflip: [c.props.flipH ? 1 : 0, c.props.flipV ? 1 : 0] }, { MASK: mt.t, BG: bg ? bg.t : R.black }); swap();
        if (bg) R.free(bg);
        break;
      }
      case 'stabilize': stab = stabAt(c, src.srcT ?? srcTime(c, t), g('smooth'), g('zoom')); break;
    }
  }
  // ---- placement
  const st = S.project.settings, W = ctx.W, H = ctx.H, kk = ctx.k;
  const fit = ctx.forceCover && depth === 0 && c.type !== 'text' ? 'cover' : c.props.fit || 'contain';
  let lw, lh;
  if (src.text) { lw = src.w; lh = src.h; }
  else if (c.type === 'adjust' || c.type === 'nested' || c.type === 'solid' || c.type === 'gradient') { lw = W; lh = H; }
  else {
    const s = fit === 'cover' ? Math.max(W / src.w, H / src.h) : fit === 'fill' ? null : fit === 'none' ? kk : Math.min(W / src.w, H / src.h);
    if (s === null) { lw = W; lh = H; } else { lw = src.w * s; lh = src.h * s; }
  }
  let scale = val(c, 'props.scale', local) * an.ds;
  const sx = val(c, 'props.scaleX', local), sy = val(c, 'props.scaleY', local);
  let x = val(c, 'props.x', local) + an.dx, y = val(c, 'props.y', local) + an.dy;
  let rot = ((val(c, 'props.rotation', local) * Math.PI) / 180) + an.dr;
  if (stab) { x += stab.dx * lw / kk * 1; y += stab.dy * lh / kk; scale *= stab.zoom; rot += stab.dr || 0; }
  const cx = W / 2 + x * kk, cy = H / 2 + y * kk;
  const M = mat(cx, cy, lw * scale * sx, lh * scale * sy, rot, W, H);
  const crop = [val(c, 'props.cropL', local), val(c, 'props.cropR', local), val(c, 'props.cropT', local), val(c, 'props.cropB', local)];
  let op = clamp(val(c, 'props.opacity', local) * an.op, 0, 1);
  R.target(out, true);
  R.place(A.t, out, M, op, crop);
  R.free(A); R.free(B);
  return true;
}

export function renderSeq(ctx, sq, t, out, depth = 0, prefix = '') {
  const R = ctx.R;
  let acc = R.fbo(ctx.W, ctx.H);
  R.target(acc, true);
  for (const it of layersAt(sq, t)) {
    const L = R.fbo(ctx.W, ctx.H);
    let ok;
    if (it.trans) {
      const La = R.fbo(ctx.W, ctx.H);
      R.target(La, true);
      if (it.a) renderClipLayer(ctx, it.a, t, La, depth, prefix, acc);
      const Lb = R.fbo(ctx.W, ctx.H);
      R.target(Lb, true);
      renderClipLayer(ctx, it.b, t, Lb, depth, prefix, acc);
      const tr = TRANSITIONS[it.trans.type] || TRANSITIONS.dissolve;
      R.transition(La, Lb, L, tr.k, clamp(it.p, 0, 1), it.trans.dir ?? 0, it.trans.intensity ?? 1, t);
      R.free(La); R.free(Lb);
      ok = true;
    } else ok = renderClipLayer(ctx, it.clip, t, L, depth, prefix, acc);
    if (ok) {
      const N = R.fbo(ctx.W, ctx.H);
      const c = it.clip || it.b;
      R.blend(acc, L, N, BLENDS[c.props.blend] || 0);
      R.free(acc); acc = N;
    }
    R.free(L);
  }
  if (out) { R.pass('cpy', `#version 300 es\nprecision highp float; in vec2 uv; out vec4 o; uniform sampler2D T; void main(){ o=texture(T,uv); }`, acc.t, out); R.free(acc); return out; }
  return acc;
}

function hex3(hx) { const n = parseInt((hx || '#000000').slice(1), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; }
function facesAt(c, st) {
  const tr = c.tracking?.faces; if (!tr || !tr.length) return [];
  let best = tr[0];
  for (const s of tr) if (Math.abs(s.t - st) < Math.abs(best.t - st)) best = s;
  if (Math.abs(best.t - st) > 1) return [];
  return best.f;
}
function stabAt(c, st, smooth, zoom) {
  const s = c.stab; if (!s || !s.dx?.length) return null;
  const i = clamp(Math.round((st - s.t0) * s.rate), 0, s.dx.length - 1);
  // smoothed trajectory (moving average) minus raw trajectory
  const win = Math.round(smooth);
  let ax = 0, ay = 0, n = 0;
  for (let j = Math.max(0, i - win); j <= Math.min(s.dx.length - 1, i + win); j++) { ax += s.cx[j]; ay += s.cy[j]; n++; }
  ax /= n; ay /= n;
  return { dx: (ax - s.cx[i]), dy: (ay - s.cy[i]), zoom };
}

// ---------------------------------------------------------------- preview
let reqId = 0, rendering = false, pending = false;
export function requestRender() {
  if (E.playing) return; // the playback loop renders
  pending = true;
  if (!rendering) drawPreview();
}
async function drawPreview() {
  rendering = true;
  while (pending) {
    pending = false;
    const id = ++reqId;
    const t = S.playhead;
    await prepare(t, true, previewCtx());
    if (id !== reqId && pending) continue;
    drawFrame(t);
  }
  rendering = false;
}
let pctx = null;
export function previewCtx() {
  const k = E.W / S.project.settings.width;
  if (!pctx || pctx.W !== E.W || pctx.H !== E.H) pctx = { R: E.R, W: E.W, H: E.H, k, pref: '', preview: true, tmp: [] };
  pctx.k = k;
  return pctx;
}
export function drawFrame(t, ctx = previewCtx()) {
  const R = ctx.R;
  R.releaseAll();
  ctx.tmp = [];
  const acc = renderSeq(ctx, ctx.seq || seq(), t);
  R.target(null, false);
  R.present(acc, hex4(S.project.settings.bg));
  E.lastAcc = acc;
  if (ctx.preview) bus.emit('frame', { t, ctx, acc });
  return acc;
}
const hex4 = (hx) => [...hex3(hx), 1];

// make sure every needed video element sits on the right frame (and AI masks are fresh)
export async function prepare(t, exact, ctx) {
  const srcs = activeSources(ctx.seq || seq(), t);
  const waits = [];
  for (const s of srcs) {
    const el = videoEl(ctx.pref + s.key, s.mediaId, ctx.export);
    const m = S.project.media[s.mediaId];
    const target = clamp(s.t, 0, Math.max(0, (m?.duration || 0) - 0.001));
    if (el.readyState < 1) waits.push(new Promise((r) => { const done = () => { el.removeEventListener('loadeddata', done); r(); }; el.addEventListener('loadeddata', done); setTimeout(done, 3000); }).then(() => seekEl(el, target)));
    else if (Math.abs(el.currentTime - target) > (exact ? 0.25 / fps() : 0.2) || el.readyState < 2) waits.push(seekEl(el, target));
  }
  await Promise.all(waits);
  if (E.hooks.prepareMasks) await E.hooks.prepareMasks(ctx, t, exact);
}

// ---------------------------------------------------------------- playback
let raf = 0, clock = null, lastFrameT = 0, frames = 0, fpsT = 0;
export function play() {
  if (E.playing) return;
  const dur = seqDuration();
  if (S.playhead >= dur - 1 / fps()) S.playhead = S.inPoint ?? 0;
  E.playing = S.playing = true;
  bus.emit('play-state', true);
  const t0 = S.playhead;
  const ac = E.hooks.audioStart?.(t0);
  const p0 = performance.now();
  clock = () => (ac ? t0 + (ac.ctx.currentTime - ac.c0) : t0 + (performance.now() - p0) / 1000);
  syncVideos(t0, true);
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(tick);
}
export function pause() {
  if (!E.playing) return;
  E.playing = S.playing = false;
  cancelAnimationFrame(raf);
  E.hooks.audioStop?.();
  const ctx = previewCtx();
  for (const s of activeSources(seq(), S.playhead)) { const el = videoEl(ctx.pref + s.key, s.mediaId); el.pause(); }
  pauseAllVideos();
  S.playhead = snapT(S.playhead);
  bus.emit('play-state', false);
  bus.emit('playhead');
  requestRender();
}
function pauseAllVideos() { import('./media.js').then((m) => m.forEachPooled((el) => el.pause())); }
export const toggle = () => (E.playing ? pause() : play());
export function restartIfPlaying() { if (E.playing) { pause(); play(); } }

function tick() {
  if (!E.playing) return;
  let t = clock();
  const end = S.outPoint ?? seqDuration();
  if (t >= end) {
    if (S.loop) { S.playhead = S.inPoint ?? 0; pause(); play(); return; }
    S.playhead = end; pause(); return;
  }
  S.playhead = t;
  syncVideos(t, false);
  drawFrame(t);
  bus.emit('playhead');
  frames++;
  const now = performance.now();
  if (now - fpsT > 1000) { E.stats.fps = (frames * 1000) / (now - fpsT); frames = 0; fpsT = now; }
  raf = requestAnimationFrame(tick);
}
function syncVideos(t, start) {
  const ctx = previewCtx();
  const srcs = activeSources(seq(), t);
  const keep = new Set();
  for (const s of srcs) {
    const key = ctx.pref + s.key;
    keep.add(key);
    const el = videoEl(key, s.mediaId);
    const target = s.t;
    const c = s.clip;
    const rate = c.speed;
    if (c.reverse || rate > 4 || rate < 0.0625) {
      if (!el.paused) el.pause();
      if (Math.abs(el.currentTime - target) > 1 / fps() && !el.seeking) el.currentTime = target;
      continue;
    }
    if (el.playbackRate !== rate) el.playbackRate = rate;
    if (el.paused) { el.currentTime = target; el.play().catch(() => {}); }
    else if (Math.abs(el.currentTime - target) > 0.15 && !el.seeking) el.currentTime = target + 0.03;
  }
  // preroll clips that start within 1s
  for (const s of activeSources(seq(), t + 0.8)) {
    const key = ctx.pref + s.key;
    if (keep.has(key)) continue;
    keep.add(key);
    const el = videoEl(key, s.mediaId);
    if (!el.paused) el.pause();
    if (Math.abs(el.currentTime - s.t) > 0.1 && !el.seeking) el.currentTime = s.t;
  }
  import('./media.js').then((m) => m.forEachPooled((el, k) => { if (!keep.has(k) && !k.startsWith('x:') && !el.paused) el.pause(); }));
}
export function seek(t) {
  S.playhead = clamp(t, 0, Math.max(seqDuration(), 0) + 30);
  if (E.playing) { pause(); play(); }
  bus.emit('playhead');
  requestRender();
}
