// Lasteast Cut — preview monitor: transport, quality, aspect, fullscreen, on-canvas transform, multicam, mixer
import { S, $, h, bus, seq, commit, fmtTC, fps, frame, clamp, setProp, val, seqDuration, toast, store, selected } from './core.js';
import { E, initEngine, toggle, seek, play, pause, resize, layersAt, activeSources } from './engine.js';
import { liveMeters, meterLevel } from './audio.js';
import * as ops from './ops.js';

let wrap, stage, canvas, overlay, tcEl, durEl, mcBar;
export function initViewer(host) {
  canvas = h('canvas', { class: 'viewer-cv' });
  overlay = h('div', { class: 'viewer-ov' });
  stage = h('div', { class: 'viewer-stage' }, canvas, overlay);
  mcBar = h('div', { class: 'mc-bar' });
  tcEl = h('span', { class: 'tc big' }, '00:00:00:00');
  durEl = h('span', { class: 'tc dim' }, '/ 00:00:00:00');
  const b = (ic, tip, fn, id) => h('button', { class: 'tb', title: tip, onclick: fn, id }, h('i', { class: 'ic ic-' + ic }));
  const quality = h('select', { class: 'inp sm', title: 'Preview resolution', onchange: (e) => { S.previewScale = +e.target.value; store.set('pscale', S.previewScale); resize(); bus.emit('render'); } }, [[1, 'Full'], [0.5, '1/2'], [0.25, '1/4']].map(([v, l]) => h('option', { value: v, selected: S.previewScale === v }, l)));
  const ratio = h('select', { class: 'inp sm', title: 'Project aspect ratio', onchange: (e) => setAspect(e.target.value) }, ['16:9', '9:16', '1:1', '4:5', '4:3', '21:9'].map((r) => h('option', { value: r }, r)));
  bus.on('settings', () => { const st = S.project.settings; const g = (a, b2) => (b2 ? g(b2, a % b2) : a); const d = g(st.width, st.height); const r = `${st.width / d}:${st.height / d}`; ratio.value = [...ratio.options].some((o) => o.value === r) ? r : ''; });
  const proxyBtn = h('button', { class: 'tb' + (S.useProxies ? ' on' : ''), title: 'Use proxy media for playback (export always uses originals)', onclick: (e) => { S.useProxies = !S.useProxies; e.currentTarget.classList.toggle('on', S.useProxies); bus.emit('sources'); bus.emit('render'); toast('Proxies ' + (S.useProxies ? 'on' : 'off'), 'info', 1200); } }, 'PRX');
  const guides = h('button', { class: 'tb', title: 'Safe-area guides', onclick: (e) => { stage.classList.toggle('guides'); e.currentTarget.classList.toggle('on'); } }, h('i', { class: 'ic ic-grid' }));
  const loop = h('button', { class: 'tb' + (S.loop ? ' on' : ''), title: 'Loop playback (in/out range)', onclick: (e) => { S.loop = !S.loop; e.currentTarget.classList.toggle('on', S.loop); } }, h('i', { class: 'ic ic-loop' }));
  const vu = h('canvas', { class: 'vu', width: 10, height: 120, title: 'Master meter' });
  wrap = h('div', { class: 'viewer' },
    h('div', { class: 'viewer-top' }, h('span', { class: 'vt-title', id: 'vtTitle' }, 'Program'), h('span', { class: 'grow' }), h('span', { class: 'tiny muted', id: 'vtInfo' }), quality, ratio, proxyBtn, guides),
    h('div', { class: 'viewer-mid' }, stage, vu), mcBar,
    h('div', { class: 'transport' },
      h('div', { class: 'tr-l' }, tcEl, durEl),
      h('div', { class: 'tr-c' },
        b('to-start', 'Go to start (Home)', () => seek(0)), b('prev-frame', 'Previous frame (←)', () => seek(S.playhead - frame())),
        h('button', { class: 'tb play', id: 'playBtn', title: 'Play / Pause (Space)', onclick: toggle }, h('i', { class: 'ic ic-play' })),
        b('next-frame', 'Next frame (→)', () => seek(S.playhead + frame())), b('to-end', 'Go to end (End)', () => seek(seqDuration())), loop),
      h('div', { class: 'tr-r' },
        h('button', { class: 'tb', title: 'Mark in (I)', onclick: () => { S.inPoint = S.playhead; bus.emit('playhead'); } }, '{'),
        h('button', { class: 'tb', title: 'Mark out (O)', onclick: () => { S.outPoint = S.playhead; bus.emit('playhead'); } }, '}'),
        h('button', { class: 'tb', title: 'Clear in/out', onclick: () => { S.inPoint = S.outPoint = null; bus.emit('playhead'); } }, '⌫'),
        b('fullscreen', 'Full-screen preview', fullscreen))));
  host.append(wrap);
  initEngine(canvas);
  new ResizeObserver(fit).observe(stage);
  bus.on('viewer-resize', fit);
  bus.on('playhead', updTC); bus.on('change', updTC);
  bus.on('play-state', (p) => { $('#playBtn i').className = 'ic ic-' + (p ? 'pause' : 'play'); });
  bus.on('playhead', drawOverlay); bus.on('select', drawOverlay); bus.on('change', drawOverlay);
  bus.on('playhead', multicamBar); bus.on('select', multicamBar);
  overlay.addEventListener('pointerdown', onDown);
  overlay.addEventListener('wheel', onWheel, { passive: false });
  overlay.addEventListener('dblclick', () => { const c = hitClip(); if (c?.type === 'text') { S.itab = 'text'; bus.emit('select'); setTimeout(() => $('.insp textarea')?.focus(), 50); } });
  meterLoop(vu);
  updTC();
}
function setAspect(r) {
  const [a, b] = r.split(':').map(Number);
  const st = S.project.settings;
  const long = Math.max(st.width, st.height, 1080) >= 1920 ? 1920 : Math.max(st.width, st.height);
  if (a >= b) { st.width = long; st.height = Math.round((long * b) / a / 2) * 2; } else { st.height = long; st.width = Math.round((long * a) / b / 2) * 2; }
  commit('Aspect ' + r); resize(); bus.emit('settings');
}
function fit() {
  const st = S.project.settings, r = stage.getBoundingClientRect();
  if (!r.width) return;
  const s = Math.min(r.width / st.width, r.height / st.height);
  const w = Math.floor(st.width * s), hh = Math.floor(st.height * s);
  for (const el of [canvas, overlay]) Object.assign(el.style, { width: w + 'px', height: hh + 'px', left: (r.width - w) / 2 + 'px', top: (r.height - hh) / 2 + 'px' });
  stage.style.setProperty('--vw', w + 'px'); stage.style.setProperty('--vh', hh + 'px');
  $('#vtInfo').textContent = `${st.width}×${st.height} · ${st.fps} fps · preview ${E.W}×${E.H}`;
  drawOverlay();
}
function updTC() {
  tcEl.textContent = fmtTC(S.playhead, fps());
  durEl.textContent = '/ ' + fmtTC(seqDuration(), fps());
  const sq = seq(); const t = $('#vtTitle'); if (t) t.textContent = sq.id === S.project.root ? 'Program' : 'Nested: ' + sq.name;
}
async function fullscreen() {
  try { if (document.fullscreenElement) await document.exitFullscreen(); else await wrap.requestFullscreen(); } catch { wrap.classList.toggle('pseudo-fs'); toast('Full screen blocked here — expanded inside the page instead (Esc to exit)'); }
}
addEventListener('keydown', (e) => { if (e.key === 'Escape' && wrap?.classList.contains('pseudo-fs')) wrap.classList.remove('pseudo-fs'); });

// ---------------------------------------------------------------- on-canvas transform
function geom(c) {
  const st = S.project.settings, local = S.playhead - c.start;
  const m = S.project.media[c.mediaId];
  let sw = m?.width || st.width, sh = m?.height || st.height;
  if (c.type === 'text') { const tc = document.createElement('canvas'); return null; }
  const fitM = c.props.fit || 'contain';
  const s = fitM === 'cover' ? Math.max(st.width / sw, st.height / sh) : fitM === 'fill' ? null : fitM === 'none' ? 1 : Math.min(st.width / sw, st.height / sh);
  const lw = s === null ? st.width : sw * s, lh = s === null ? st.height : sh * s;
  const sc = val(c, 'props.scale', local);
  return { cx: st.width / 2 + val(c, 'props.x', local), cy: st.height / 2 + val(c, 'props.y', local), w: lw * sc * val(c, 'props.scaleX', local), h: lh * sc * val(c, 'props.scaleY', local), rot: val(c, 'props.rotation', local) };
}
function drawOverlay() {
  if (!overlay) return;
  overlay.innerHTML = '';
  const c = selected()[0];
  if (!c || c.type === 'audio' || S.playhead < c.start || S.playhead >= c.start + c.dur) return;
  const st = S.project.settings, k = overlay.clientWidth / st.width;
  let g = geom(c);
  if (!g) { const cv = (S.rt.textCanvas = null); void cv; g = { cx: st.width / 2 + val(c, 'props.x', S.playhead - c.start), cy: st.height / 2 + val(c, 'props.y', S.playhead - c.start), w: 400, h: 120, rot: val(c, 'props.rotation', S.playhead - c.start) }; const tcache = document.querySelector('.never'); void tcache; const tx = textSize(c); g.w = tx.w * val(c, 'props.scale', S.playhead - c.start); g.h = tx.h * val(c, 'props.scale', S.playhead - c.start); }
  const box = h('div', { class: 'xf-box', style: { left: g.cx * k + 'px', top: g.cy * k + 'px', width: g.w * k + 'px', height: g.h * k + 'px', transform: `translate(-50%,-50%) rotate(${g.rot}deg)` } },
    ['nw', 'ne', 'sw', 'se'].map((p) => h('div', { class: 'xf-h ' + p, 'data-h': p })), h('div', { class: 'xf-rot', 'data-h': 'rot' }));
  overlay.append(box);
  const orm = c.effects.find((f) => f.type === 'objremove' && f.on !== false);
  if (orm) {
    const l = S.playhead - c.start, p = (n) => val(c, `effects.${orm.id}.p.${n}`, l);
    overlay.append(h('div', { class: 'orm-box', title: 'Object removal area (Alt+drag to move, Alt+Shift+drag to resize)', style: { left: (g.cx - g.w / 2 + p('x') * g.w) * k + 'px', top: (g.cy - g.h / 2 + p('y') * g.h) * k + 'px', width: p('w') * g.w * k + 'px', height: p('h') * g.h * k + 'px' } }));
  }
}
import { renderText } from './text.js';
function textSize(c) { const cv = renderText(c, S.playhead - c.start); return { w: cv.width, h: cv.height }; }
function hitClip() {
  const items = layersAt(seq(), S.playhead).reverse();
  return items.map((i) => i.clip || i.b).find(Boolean);
}
function onDown(e) {
  const st = S.project.settings, k = overlay.clientWidth / st.width;
  let c = selected()[0];
  const handle = e.target.dataset?.h;
  if (!c || (!handle && !e.target.closest('.xf-box') && !e.altKey)) {
    const hit = hitClip();
    if (hit) { S.sel = new Set([hit.id]); bus.emit('select'); c = hit; } else return;
  }
  if (c.locked || c.type === 'audio') return;
  const local = clamp(S.playhead - c.start, 0, c.dur);
  const x0 = e.clientX, y0 = e.clientY;
  const o = { x: val(c, 'props.x', local), y: val(c, 'props.y', local), s: val(c, 'props.scale', local), r: val(c, 'props.rotation', local) };
  const r = overlay.getBoundingClientRect();
  const cx = r.left + (st.width / 2 + o.x) * k, cy = r.top + (st.height / 2 + o.y) * k;
  const orm = e.altKey && c.effects.find((f) => f.type === 'objremove' && f.on !== false);
  const g = geom(c) || { w: textSize(c).w * o.s, h: textSize(c).h * o.s };
  const oo = orm ? { x: val(c, `effects.${orm.id}.p.x`, local), y: val(c, `effects.${orm.id}.p.y`, local), w: val(c, `effects.${orm.id}.p.w`, local), h: val(c, `effects.${orm.id}.p.h`, local) } : null;
  const d0 = Math.hypot(x0 - cx, y0 - cy), a0 = Math.atan2(y0 - cy, x0 - cx);
  const mv = (ev) => {
    const dx = (ev.clientX - x0) / k, dy = (ev.clientY - y0) / k;
    if (orm) {
      const base = `effects.${orm.id}.p.`;
      if (ev.shiftKey) { setProp(c, base + 'w', clamp(oo.w + dx / g.w, 0.01, 1)); setProp(c, base + 'h', clamp(oo.h + dy / g.h, 0.01, 1)); }
      else { setProp(c, base + 'x', clamp(oo.x + dx / g.w, 0, 1)); setProp(c, base + 'y', clamp(oo.y + dy / g.h, 0, 1)); }
    } else if (handle === 'rot') setProp(c, 'props.rotation', +(o.r + ((Math.atan2(ev.clientY - cy, ev.clientX - cx) - a0) * 180) / Math.PI).toFixed(1));
    else if (handle) setProp(c, 'props.scale', +clamp(o.s * (Math.hypot(ev.clientX - cx, ev.clientY - cy) / Math.max(1, d0)), 0.02, 10).toFixed(3));
    else {
      let nx = o.x + dx, ny = o.y + dy;
      if (!ev.shiftKey) { if (Math.abs(nx) < 12 / k) nx = 0; if (Math.abs(ny) < 12 / k) ny = 0; }
      setProp(c, 'props.x', Math.round(nx)); setProp(c, 'props.y', Math.round(ny));
    }
    bus.emit('render'); drawOverlay();
  };
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); commit('Transform in viewer'); };
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
}
function onWheel(e) {
  const c = selected()[0];
  if (!c || c.type === 'audio' || !e.altKey && !e.ctrlKey) return;
  e.preventDefault();
  const l = S.playhead - c.start;
  setProp(c, 'props.scale', +clamp(val(c, 'props.scale', l) * Math.pow(1.0015, -e.deltaY), 0.02, 10).toFixed(3));
  bus.emit('render'); drawOverlay();
  clearTimeout(onWheel.t); onWheel.t = setTimeout(() => commit('Scale'), 400);
}

// ---------------------------------------------------------------- multicam angle bar
function multicamBar() {
  const c = seq().clips.find((x) => x.type === 'multicam' && x.start <= S.playhead && x.start + x.dur > S.playhead);
  mcBar.innerHTML = '';
  mcBar.style.display = c ? 'flex' : 'none';
  if (!c) return;
  c.angles.forEach((a, i) => {
    const th = S.rt.thumbs.get(a.mediaId);
    mcBar.append(h('button', { class: 'mc-cam' + (c.angle === i ? ' on' : ''), title: `Cut to camera ${i + 1} (key ${i + 1})`, onclick: () => ops.cutToAngle(i) }, th ? h('img', { src: th[Math.floor(th.length / 2)] }) : null, h('span', {}, `CAM ${i + 1}`)));
  });
}

// ---------------------------------------------------------------- meters & mixer
function meterLoop(vu) {
  const g = vu.getContext('2d');
  let peakHold = 0;
  const tick = () => {
    const m = liveMeters();
    const lv = E.playing ? meterLevel(m.master) : { rms: 0, peak: 0 };
    const db = (v) => clamp((20 * Math.log10(v + 1e-6) + 60) / 60, 0, 1);
    peakHold = Math.max(db(lv.peak), peakHold - 0.01);
    g.clearRect(0, 0, vu.width, vu.height);
    const H = vu.height, r = db(lv.rms);
    const grd = g.createLinearGradient(0, H, 0, 0); grd.addColorStop(0, '#7c3aed'); grd.addColorStop(0.75, '#c084fc'); grd.addColorStop(0.92, '#fbbf24'); grd.addColorStop(1, '#ef4444');
    g.fillStyle = '#16121f'; g.fillRect(0, 0, vu.width, H);
    g.fillStyle = grd; g.fillRect(0, H * (1 - r), vu.width, H * r);
    g.fillStyle = '#fff'; g.fillRect(0, H * (1 - peakHold), vu.width, 2);
    if (mixer?.isConnected) drawMixerMeters(m);
    requestAnimationFrame(tick);
  };
  tick();
}
let mixer = null;
export function toggleMixer() {
  if (mixer?.isConnected) { mixer.remove(); return; }
  mixer = h('div', { class: 'mixer float' });
  drawMixer();
  document.body.append(mixer);
  bus.on('change', () => mixer?.isConnected && drawMixer());
}
function drawMixer() {
  const sq = seq(); const st = S.project.settings;
  mixer.innerHTML = '';
  const head = h('div', { class: 'float-h' }, h('b', {}, 'Audio Mixer'), h('span', { class: 'grow' }), h('button', { class: 'ib', onclick: () => mixer.remove() }, '✕'));
  dragWin(mixer, head);
  const strip = (tr) => {
    const isM = !tr;
    const vol = isM ? st.masterVolume ?? 1 : tr.volume ?? 1;
    const fader = h('input', { type: 'range', class: 'rng vert fader', min: 0, max: 2, step: 0.01, value: vol });
    const lab = h('span', { class: 'tiny' }, (20 * Math.log10(vol + 1e-6)).toFixed(1) + ' dB');
    fader.oninput = () => { lab.textContent = (20 * Math.log10(+fader.value + 1e-6)).toFixed(1) + ' dB'; };
    fader.onchange = () => { if (isM) st.masterVolume = +fader.value; else tr.volume = +fader.value; commit('Mixer volume'); import('./engine.js').then((m) => m.restartIfPlaying()); };
    const pan = isM ? null : h('input', { type: 'range', class: 'rng', min: -1, max: 1, step: 0.01, value: tr.pan || 0, title: 'Pan', onchange: (e) => { tr.pan = +e.target.value; commit('Pan'); } });
    const meter = h('canvas', { class: 'mmeter', width: 8, height: 140, 'data-meter': isM ? 'master' : tr.id });
    const eq = isM ? null : h('div', { class: 'mini-eq' }, ['L', 'LM', 'M', 'HM', 'H'].map((l, i) => h('input', { type: 'range', class: 'rng tiny-r', min: -15, max: 15, step: 0.5, value: tr.eq?.[i] || 0, title: `EQ ${l}`, onchange: (e) => { tr.eq = tr.eq || [0, 0, 0, 0, 0]; tr.eq[i] = +e.target.value; commit('Track EQ'); } })));
    return h('div', { class: 'strip' + (isM ? ' master' : '') },
      h('div', { class: 'st-name', title: isM ? 'Master' : tr.name }, isM ? 'MASTER' : tr.name),
      eq, pan,
      h('div', { class: 'st-fader' }, fader, meter), lab,
      isM ? h('label', { class: 'chk tiny' }, h('input', { type: 'checkbox', checked: st.limiter !== false, onchange: (e) => { st.limiter = e.target.checked; commit('Limiter'); } }), 'Limiter') :
        h('div', { class: 'st-btns' },
          h('button', { class: 'th-b' + (tr.muted ? ' on' : ''), onclick: () => { tr.muted = !tr.muted; commit('Mute'); } }, 'M'),
          h('button', { class: 'th-b' + (tr.solo ? ' on' : ''), onclick: () => { tr.solo = !tr.solo; commit('Solo'); } }, 'S'),
          h('button', { class: 'th-b' + (tr.comp ? ' on' : ''), title: 'Track compressor', onclick: () => { tr.comp = !tr.comp; commit('Comp'); } }, 'C')));
  };
  const tracks = sq.tracks.filter((t) => t.kind === 'audio' || sq.clips.some((c) => c.trackId === t.id && (c.type === 'video' || c.type === 'multicam' || c.type === 'nested')));
  mixer.append(head, h('div', { class: 'strips' }, tracks.map(strip), strip(null)));
}
function drawMixerMeters(m) {
  mixer.querySelectorAll('[data-meter]').forEach((cv) => {
    const lv = E.playing ? meterLevel(m[cv.dataset.meter]) : { rms: 0, peak: 0 };
    const g = cv.getContext('2d'), H = cv.height;
    const v = clamp((20 * Math.log10(lv.rms + 1e-6) + 60) / 60, 0, 1), p = clamp((20 * Math.log10(lv.peak + 1e-6) + 60) / 60, 0, 1);
    g.fillStyle = '#16121f'; g.fillRect(0, 0, 8, H);
    g.fillStyle = v > 0.9 ? '#ef4444' : v > 0.75 ? '#fbbf24' : '#a78bfa'; g.fillRect(0, H * (1 - v), 8, H * v);
    g.fillStyle = '#fff'; g.fillRect(0, H * (1 - p), 8, 1);
  });
}
export function dragWin(win, handle) {
  handle.style.cursor = 'move';
  handle.onpointerdown = (e) => {
    if (e.target.closest('button')) return;
    const r = win.getBoundingClientRect(), x0 = e.clientX - r.left, y0 = e.clientY - r.top;
    const mv = (ev) => { win.style.left = clamp(ev.clientX - x0, 0, innerWidth - 80) + 'px'; win.style.top = clamp(ev.clientY - y0, 0, innerHeight - 40) + 'px'; win.style.right = 'auto'; win.style.bottom = 'auto'; };
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  };
}
