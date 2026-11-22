// Lasteast Cut — left panel libraries: media, audio, text, stickers, effects, transitions, filters, templates
import { S, h, bus, commit, toast, fmtSec, pickFiles, uid, deep, seq, newClip, snapT } from './core.js';
import { importFiles, makeProxy, audioCtx, computePeaks, relink, missingMedia } from './media.js';
import { EFFECTS, seek } from './engine.js';
import { TRANSITIONS } from './gl.js';
import { PRESETS } from './color.js';
import * as ops from './ops.js';

let host, nav, body;
export const LIB_TABS = [['media', 'Media', 'film'], ['audio', 'Audio', 'music'], ['text', 'Text', 'text'], ['stickers', 'Stickers', 'sticker'], ['effects', 'Effects', 'fx'], ['transitions', 'Transitions', 'trans'], ['filters', 'Filters', 'filter'], ['templates', 'Templates', 'template'], ['ai', 'AI Tools', 'ai']];
export function initLibrary(el) {
  host = el;
  nav = h('div', { class: 'lib-nav' });
  body = h('div', { class: 'lib-body' });
  host.append(nav, body);
  S.libTab = S.libTab || 'media';
  bus.on('media', () => S.libTab === 'media' || S.libTab === 'audio' ? draw() : null);
  bus.on('project', draw);
  bus.on('lib-tab', (t) => { S.libTab = t; draw(); });
  draw();
}
export function draw() {
  nav.innerHTML = '';
  for (const [k, l, ic] of LIB_TABS) nav.append(h('button', { class: 'lnav' + (S.libTab === k ? ' on' : ''), title: l, onclick: () => { S.libTab = k; draw(); } }, h('i', { class: 'ic ic-' + ic }), h('span', {}, l)));
  body.innerHTML = '';
  const f = { media: mediaTab, audio: audioTab, text: textTab, stickers: stickerTab, effects: fxTab, transitions: transTab, filters: filterTab, templates: templateTab, ai: () => h('div', { id: 'aiHost' }) }[S.libTab];
  body.append(f());
  if (S.libTab === 'ai') bus.emit('ai-panel', body.querySelector('#aiHost'));
}
const drag = (type, data) => ({ draggable: true, ondragstart: (e) => { e.dataTransfer.setData(type, data); e.dataTransfer.effectAllowed = 'copy'; } });
const head = (title, ...right) => h('div', { class: 'lib-h' }, h('b', {}, title), h('span', { class: 'grow' }), right);

// ---------------------------------------------------------------- media
const ACCEPT = 'video/*,audio/*,image/*,.mkv,.mov,.avi,.wmv,.flv,.mts,.m2ts,.ts,.mxf,.3gp,.flac,.opus,.aiff,.aif,.wma,.srt,.vtt,.cube,.ttf,.otf,.woff,.woff2,.lcut,.psd,.tif,.tiff';
function mediaTab() {
  const items = Object.values(S.project.media).filter((m) => m.type !== 'audio' || S.libTab === 'media');
  const filt = h('input', { class: 'inp', placeholder: 'Search media…', oninput: () => render() });
  const grid = h('div', { class: 'mgrid' });
  const render = () => {
    grid.innerHTML = '';
    const q = filt.value.toLowerCase();
    for (const m of items.filter((m) => m.name.toLowerCase().includes(q)).sort((a, b) => (b.added || 0) - (a.added || 0))) grid.append(mediaCard(m));
    if (!items.length) grid.append(h('div', { class: 'drop-zone', onclick: importDialog }, h('i', { class: 'ic ic-upload big' }), h('div', {}, 'Import media'), h('div', { class: 'tiny muted' }, 'Video · audio · images · SRT · LUT · fonts — or drop files anywhere')));
  };
  render();
  const miss = missingMedia();
  return h('div', {},
    head('Media', h('button', { class: 'btn primary sm', onclick: importDialog }, '+ Import'), h('button', { class: 'btn sm', title: 'Import numbered stills as an image sequence', onclick: async () => { const f = await pickFiles('image/*', true); if (f.length) await importFiles(f, { sequence: true, fps: S.project.settings.fps }); } }, 'Img seq')),
    miss.length ? h('div', { class: 'note warn' }, `${miss.length} offline file(s). `, h('button', { class: 'btn sm', onclick: async () => relink(await pickFiles(ACCEPT, true)) }, 'Relink…')) : null,
    filt, grid);
}
export async function importDialog() { const f = await pickFiles(ACCEPT, true); if (f.length) await importFiles(f); }
function mediaCard(m) {
  const th = S.rt.thumbs.get(m.id)?.[Math.floor((S.rt.thumbs.get(m.id)?.length || 1) / 2)];
  const offline = !S.rt.files.has(m.id) && !S.rt.images.has(m.id);
  const used = Object.values(S.project.sequences).some((sq) => sq.clips.some((c) => c.mediaId === m.id || c.angles?.some((a) => a.mediaId === m.id)));
  const el = h('div', { class: 'mcard' + (S.libSel === m.id ? ' sel' : '') + (offline ? ' offline' : ''), title: `${m.name}\n${m.width ? m.width + '×' + m.height + ' · ' : ''}${fmtSec(m.duration)}${m.hasAudio ? ' · audio' : ''}${m.transcoded ? ' · transcoded' : ''}${m.proxy ? ' · proxy' : ''}`, ...drag('lc/media', JSON.stringify([m.id])),
    onclick: (e) => { S.libSel = m.id; body.querySelectorAll('.mcard').forEach((x) => x.classList.remove('sel')); e.currentTarget.classList.add('sel'); },
    ondblclick: () => { const c = ops.addMediaToTimeline(m, S.playhead); S.sel = new Set([c.id]); commit('Add to timeline'); bus.emit('select'); },
    oncontextmenu: (e) => { e.preventDefault(); import('./timeline.js').then(({ menu }) => menu(e, [
      ['Add at playhead', () => { ops.addMediaToTimeline(m, S.playhead); commit('Add'); }],
      ['Append to end of timeline', () => { const sq = seq(); const end = Math.max(0, ...sq.clips.filter((c) => c.type !== 'audio' && c.type !== 'text').map((c) => c.start + c.dur)); ops.addMediaToTimeline(m, end); commit('Append'); }],
      m.type === 'video' ? [m.proxy ? 'Proxy ready ✓ (rebuild)' : 'Create proxy (960p)', () => makeProxy(m).catch((er) => toast(er.message, 'err'))] : null,
      ['Rename…', async () => { const n = await (await import('./core.js')).promptText('Rename media', m.name); if (n) { m.name = n; commit('Rename media'); bus.emit('media'); } }],
      ['Remove from project', () => { if (used) return toast('Media is used on the timeline — delete those clips first', 'warn'); delete S.project.media[m.id]; commit('Remove media'); bus.emit('media'); }],
    ])); } },
    h('div', { class: 'mthumb', style: th ? { backgroundImage: `url(${th})` } : {} }, m.type === 'audio' ? h('i', { class: 'ic ic-music big' }) : null,
      h('span', { class: 'mdur' }, m.type === 'image' ? 'IMG' : fmtSec(m.duration)), m.proxy ? h('span', { class: 'mtag' }, 'P') : null, used ? h('span', { class: 'mused' }) : null, offline ? h('span', { class: 'mtag warn' }, 'OFFLINE') : null),
    h('div', { class: 'mname' }, m.name));
  return el;
}

// ---------------------------------------------------------------- audio library (procedurally synthesized, royalty-free)
const SFX = {
  'Whoosh': { d: 1.2, f: (t, d, n) => n() * Math.sin(Math.PI * t / d) ** 2 * 0.8, filt: (t, d) => 300 + 5000 * Math.sin(Math.PI * t / d) },
  'Riser': { d: 3, f: (t, d, n) => (n() * 0.4 + Math.sin(2 * Math.PI * (200 + 900 * (t / d) ** 2) * t) * 0.3) * (t / d) ** 1.5 },
  'Impact': { d: 1.8, f: (t, d, n) => (Math.sin(2 * Math.PI * 48 * t * (1 - t * 0.3)) * 0.9 + n() * Math.exp(-t * 18) * 0.7) * Math.exp(-t * 3) },
  'Click': { d: 0.08, f: (t, d, n) => n() * Math.exp(-t * 300) },
  'Pop': { d: 0.25, f: (t) => Math.sin(2 * Math.PI * (900 - 2400 * t) * t) * Math.exp(-t * 25) },
  'Ding': { d: 1.6, f: (t) => (Math.sin(2 * Math.PI * 1320 * t) * 0.5 + Math.sin(2 * Math.PI * 2640 * t) * 0.2 + Math.sin(2 * Math.PI * 3960 * t) * 0.1) * Math.exp(-t * 3) },
  'Swoosh down': { d: 1, f: (t, d, n) => n() * Math.sin(Math.PI * t / d) * 0.7, filt: (t, d) => 6000 - 5500 * (t / d) },
  'Glitch': { d: 0.6, f: (t, d, n) => (Math.floor(t * 60) % 3 ? Math.sign(Math.sin(2 * Math.PI * (200 + 80 * Math.floor(t * 30)) * t)) * 0.3 : n() * 0.4) * (1 - t / d) },
  'Camera shutter': { d: 0.35, f: (t, d, n) => n() * (Math.exp(-t * 60) + (t > 0.12 ? Math.exp(-(t - 0.12) * 70) : 0)) * 0.9 },
  'Typing': { d: 2.4, f: (t, d, n) => { const k = (t * 9 + Math.sin(t * 7)) % 1; return n() * Math.exp(-k * 40) * 0.6; } },
  'Heartbeat': { d: 2, f: (t) => { const p = t % 1; return (Math.sin(2 * Math.PI * 55 * p) * Math.exp(-p * 18) + (p > 0.25 ? Math.sin(2 * Math.PI * 50 * (p - 0.25)) * Math.exp(-(p - 0.25) * 20) * 0.7 : 0)); } },
  'Ambient pad (Dm)': { d: 12, f: (t, d) => [146.8, 174.6, 220, 293.7].reduce((s, fr, i) => s + Math.sin(2 * Math.PI * fr * t + Math.sin(t * (0.3 + i * 0.1)) * 2) * 0.12, 0) * Math.min(1, t / 2, (d - t) / 2) },
  'Lo-fi beat 90 BPM': { d: 10.667, f: beat },
  'Lion roar (synth)': { d: 2.5, f: (t, d, n) => { const env = Math.min(1, t * 6) * Math.exp(-t * 0.9); const f0 = 90 + 40 * Math.sin(t * 3); return (n() * 0.5 + Math.sign(Math.sin(2 * Math.PI * f0 * t)) * 0.35 + Math.sin(2 * Math.PI * f0 * 2.01 * t) * 0.2) * env; }, filt: (t) => 900 + 700 * Math.sin(t * 4) },
};
function beat(t) {
  const spb = 60 / 90, p = t % (spb * 4), b = p / spb;
  const kick = (b % 2 < 0.25 ? Math.sin(2 * Math.PI * (55 + 120 * Math.exp(-(b % 2) * 30)) * (b % 2) * spb) * Math.exp(-(b % 2) * spb * 14) : 0) * 0.9;
  const sn = (Math.abs((b % 2) - 1) < 0.2 ? (Math.random() * 2 - 1) * Math.exp(-((b % 2) - 1) * spb * 20) : 0) * 0.35;
  const hh = (Math.random() * 2 - 1) * Math.exp(-((b * 2) % 1) * spb * 0.5 * 60) * 0.12;
  const chord = [261.6, 311.1, 392, 466.2].map((f) => Math.sin(2 * Math.PI * f * t) * 0.04).reduce((a, c) => a + c, 0) * (0.6 + 0.4 * Math.sin(t * 2));
  return kick + sn + hh + chord;
}
export async function synthSfx(name) {
  const s = SFX[name], sr = 48000, n = Math.floor(s.d * sr);
  const ctx = audioCtx();
  const buf = ctx.createBuffer(2, n, sr);
  const L = buf.getChannelData(0), R = buf.getChannelData(1);
  let lp = 0, lp2 = 0; const rnd = () => Math.random() * 2 - 1;
  for (let i = 0; i < n; i++) {
    const t = i / sr; let v = s.f(t, s.d, rnd);
    if (s.filt) { const fc = s.filt(t, s.d); const a = 1 - Math.exp((-2 * Math.PI * fc) / sr); lp += a * (v - lp); lp2 += a * (lp - lp2); v = lp2 * 1.6; }
    v = Math.tanh(v * 1.2) * 0.9;
    L[i] = v; R[i] = v * (0.92 + 0.08 * Math.sin(t * 3));
  }
  const id = uid('med');
  const m = { id, name: name + '.wav', type: 'audio', duration: s.d, hasAudio: true, generated: 'sfx', synth: name, added: Date.now() };
  S.project.media[id] = m;
  S.rt.buffers.set(id, buf); S.rt.peaks.set(id, computePeaks(buf));
  S.rt.files.set(id, new Blob([], { type: 'audio/wav' }));
  return m;
}
function audioTab() {
  const mine = Object.values(S.project.media).filter((m) => m.type === 'audio');
  let player = null;
  const preview = (m) => { player?.stop(); const b = S.rt.buffers.get(m.id); if (!b) return; const ctx = audioCtx(); ctx.resume(); player = ctx.createBufferSource(); player.buffer = b; player.connect(ctx.destination); player.start(); };
  const row = (m) => h('div', { class: 'arow', ...drag('lc/media', JSON.stringify([m.id])), ondblclick: () => { ops.addMediaToTimeline(m, S.playhead); commit('Add audio'); } },
    h('button', { class: 'ib', title: 'Preview', onclick: () => preview(m) }, '▶'), h('span', { class: 'grow', title: m.name }, m.name), h('span', { class: 'tiny muted' }, fmtSec(m.duration)));
  return h('div', {},
    head('Your audio', h('button', { class: 'btn sm primary', onclick: async () => { const f = await pickFiles('audio/*,.flac,.opus,.aiff,.aif,.wma,.m4a,.ogg', true); if (f.length) await importFiles(f); } }, '+ Import')),
    h('div', { class: 'tiny muted' }, 'MP3 · WAV · FLAC · AAC · M4A · OGG · OPUS · AIFF (WMA where the OS codec exists) · audio from any imported video'),
    mine.length ? mine.map(row) : h('div', { class: 'empty' }, 'No audio imported yet.'),
    head('Sound library', h('span', { class: 'tiny muted' }, 'synthesized, royalty-free')),
    h('div', { class: 'sfx-grid' }, Object.keys(SFX).map((n) => h('button', { class: 'sfx', title: 'Click to preview · double-click or drag to add', onclick: async () => { const m = Object.values(S.project.media).find((x) => x.synth === n) || await synthSfx(n); preview(m); bus.emit('media'); }, ondblclick: async () => { const m = Object.values(S.project.media).find((x) => x.synth === n) || await synthSfx(n); ops.addMediaToTimeline(m, S.playhead); commit('Add ' + n); },
      draggable: true, ondragstart: async (e) => { const m = Object.values(S.project.media).find((x) => x.synth === n); if (m) e.dataTransfer.setData('lc/media', JSON.stringify([m.id])); else { e.preventDefault(); toast('Click once to generate, then drag', 'info', 1500); } } }, h('i', { class: 'ic ic-wave' }), n))));
}

// ---------------------------------------------------------------- text
export const TEXT_PRESETS = {
  'Title': { text: { size: 120, weight: 800 }, anim: { in: 'pop', out: 'fade' } },
  'Subtitle': { text: { size: 56, weight: 500, shadow: true, bg: true, bgColor: 'rgba(0,0,0,.55)', bgPad: 14, content: 'Subtitle text' }, props: { y: 400 }, anim: { in: 'fade', out: 'fade', inDur: 0.2, outDur: 0.2 } },
  'Lower third': { text: { size: 54, weight: 700, align: 'left', content: 'Name Surname\nTitle · Lasteast', bg: true, bgColor: 'rgba(124,58,237,.85)', bgPad: 20, bgRadius: 6, lineHeight: 1.25 }, props: { x: -560, y: 360 }, anim: { in: 'slideR', out: 'slideL' } },
  'Gradient headline': { text: { size: 140, weight: 900, gradient: true, grad1: '#f0abfc', grad2: '#7c3aed', content: 'LASTEAST' }, anim: { in: 'zoomIn', out: 'zoomOut' } },
  'Outline': { text: { size: 130, weight: 900, color: 'rgba(0,0,0,0)', stroke: true, strokeColor: '#ffffff', strokeWidth: 3, shadow: false, content: 'OUTLINE' }, anim: { in: 'fade' } },
  'Typewriter': { text: { font: 'Roboto Mono', size: 64, weight: 500, content: 'Typing on screen…', align: 'left' }, anim: { in: 'typewriter', inDur: 2 } },
  'Karaoke': { text: { size: 72, weight: 800, content: 'Sing along with every word', karaokeColor: '#fbbf24' }, props: { y: 380 }, anim: { in: 'karaoke' } },
  'Neon': { text: { size: 120, weight: 700, color: '#f5d0fe', shadow: true, shadowColor: '#d946ef', shadowBlur: 40, shadowY: 0, content: 'NEON NIGHTS' }, anim: { in: 'blur' } },
  'Quote': { text: { font: 'Playfair Display', size: 72, italic: true, weight: 500, content: '“Every frame is a decision.”', boxWidth: 1400 }, anim: { in: 'fade', inDur: 1 } },
  'עברית (RTL)': { text: { font: 'Heebo', size: 110, weight: 800, content: 'ברוכים הבאים ל־Lasteast Cut', dir: 'auto' }, anim: { in: 'slideL' } },
  'العربية (RTL)': { text: { font: 'Cairo', size: 110, weight: 800, content: 'مرحباً بكم في Lasteast Cut 2026', dir: 'auto' }, anim: { in: 'fade' } },
  'Mixed bidi': { text: { size: 70, weight: 600, content: 'Version 2.0 — גרסה חדשה (new)', dir: 'auto' } },
  'Countdown 3': { text: { size: 320, weight: 900, content: '3' }, anim: { in: 'pop', out: 'zoomOut', inDur: 0.3, outDur: 0.3 } },
  'Callout': { text: { size: 48, weight: 700, color: '#0b0714', bg: true, bgColor: '#fbbf24', bgPad: 16, bgRadius: 30, content: 'NEW!' }, props: { x: 600, y: -380, rotation: -8 }, anim: { in: 'bounce' } },
};
function textTab() {
  return h('div', {},
    head('Text', h('button', { class: 'btn sm primary', onclick: () => { const c = ops.addText({}); S.sel = new Set([c.id]); commit('Add text'); bus.emit('select'); } }, '+ Default text')),
    h('div', { class: 'tgrid' }, Object.entries(TEXT_PRESETS).map(([n, p]) => h('div', { class: 'tcard', title: 'Drag to timeline or double-click', ...drag('lc/text', JSON.stringify({ ...p, name: n })), ondblclick: () => { const c = ops.addText({ ...p, name: n }); S.sel = new Set([c.id]); commit('Add ' + n); bus.emit('select'); } },
      h('div', { class: 'tprev', dir: 'auto', style: { fontFamily: `"${p.text.font || 'Inter'}"`, fontWeight: p.text.weight || 700, fontStyle: p.text.italic ? 'italic' : '', color: p.text.gradient ? 'transparent' : (p.text.color && p.text.color !== 'rgba(0,0,0,0)' ? p.text.color : '#fff'), background: p.text.gradient ? `linear-gradient(90deg,${p.text.grad1},${p.text.grad2})` : p.text.bg ? p.text.bgColor : '', WebkitBackgroundClip: p.text.gradient ? 'text' : '', WebkitTextStroke: p.text.stroke ? '1px #fff' : '', textShadow: n === 'Neon' ? '0 0 8px #d946ef' : '' } }, (p.text.content || 'Your Title').split('\n')[0].slice(0, 22)), h('div', { class: 'tname' }, n)))),
    head('Subtitles'),
    h('div', { class: 'row btns' }, h('button', { class: 'btn sm', onclick: async () => { const f = await pickFiles('.srt,.vtt', false); if (f[0]) bus.emit('import-srt', f[0]); } }, 'Import SRT/VTT'), h('button', { class: 'btn sm', onclick: () => bus.emit('export-srt') }, 'Export SRT'), h('button', { class: 'btn sm', onclick: () => bus.emit('subtitle-editor') }, 'Subtitle editor')),
    h('div', { class: 'tiny muted' }, 'Auto captions & translation live in AI Tools.'));
}

// ---------------------------------------------------------------- stickers (original vector art)
const svg = (inner, vb = '0 0 200 200') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="800" height="800">${inner}</svg>`;
export const STICKERS = {
  'Arrow': svg('<path d="M20 100h120l-30-35 18-14 55 49-55 49-18-14 30-35H20z" fill="#fbbf24" stroke="#1a1033" stroke-width="6" stroke-linejoin="round"/>'),
  'Star burst': svg('<polygon points="100,8 122,70 190,70 135,110 156,176 100,136 44,176 65,110 10,70 78,70" fill="#a78bfa" stroke="#fff" stroke-width="6" stroke-linejoin="round"/>'),
  'Heart': svg('<path d="M100 176C30 124 12 92 12 62a42 42 0 0 1 88-18 42 42 0 0 1 88 18c0 30-18 62-88 114z" fill="#f43f5e" stroke="#fff" stroke-width="6"/>'),
  'Speech bubble': svg('<path d="M24 30h152a14 14 0 0 1 14 14v82a14 14 0 0 1-14 14H86l-38 34 6-34H24a14 14 0 0 1-14-14V44a14 14 0 0 1 14-14z" fill="#fff" stroke="#1a1033" stroke-width="6"/>'),
  'Highlight circle': svg('<ellipse cx="100" cy="100" rx="86" ry="62" fill="none" stroke="#f43f5e" stroke-width="9" stroke-dasharray="460 40" transform="rotate(-8 100 100)"/>'),
  'Sparkles': svg('<g fill="#fde68a"><path d="M70 20l12 38 38 12-38 12-12 38-12-38-38-12 38-12z"/><path d="M150 100l7 22 22 7-22 7-7 22-7-22-22-7 22-7z"/><path d="M60 140l5 15 15 5-15 5-5 15-5-15-15-5 15-5z"/></g>'),
  'Subscribe pill': svg('<rect x="10" y="60" width="180" height="80" rx="40" fill="#ef4444"/><text x="100" y="112" font-family="Inter,Arial" font-weight="800" font-size="30" text-anchor="middle" fill="#fff">SUBSCRIBE</text>'),
  'Like': svg('<path d="M30 90h30v90H30zM70 180V88l40-70c18 0 24 14 20 32l-8 30h50c14 0 22 12 18 26l-18 60c-3 10-10 14-20 14z" fill="#60a5fa" stroke="#fff" stroke-width="6" stroke-linejoin="round"/>'),
  'Lasteast lion badge': svg('<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c4b5fd"/><stop offset="1" stop-color="#6d28d9"/></linearGradient></defs><rect x="8" y="8" width="184" height="184" rx="44" fill="#120b24" stroke="url(#g)" stroke-width="8"/><text x="100" y="128" font-family="Inter,Arial" font-weight="900" font-size="86" text-anchor="middle" fill="url(#g)">LC</text>'),
  'Exclamation': svg('<circle cx="100" cy="100" r="88" fill="#fbbf24" stroke="#1a1033" stroke-width="6"/><rect x="88" y="40" width="24" height="80" rx="10" fill="#1a1033"/><circle cx="100" cy="148" r="13" fill="#1a1033"/>'),
  'Check': svg('<circle cx="100" cy="100" r="88" fill="#22c55e"/><path d="M55 102l30 30 62-64" fill="none" stroke="#fff" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/>'),
  'Film frame': svg('<rect x="10" y="40" width="180" height="120" fill="none" stroke="#fff" stroke-width="8"/><g fill="#fff">' + [0, 1, 2, 3, 4, 5, 6].map((i) => `<rect x="${20 + i * 25}" y="22" width="12" height="10" rx="2"/><rect x="${20 + i * 25}" y="168" width="12" height="10" rx="2"/>`).join('') + '</g>'),
};
const EMOJI = ['🔥', '😂', '😍', '🎉', '👏', '💯', '✨', '🚀', '❤️', '👀', '🦁', '🎬', '⭐', '🤯', '😎', '🙌'];
async function stickerMedia(name) {
  let m = Object.values(S.project.media).find((x) => x.sticker === name);
  if (m) return m;
  const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(STICKERS[name]);
  const img = new Image(); img.src = url; await img.decode();
  const bmp = await createImageBitmap(img, { resizeWidth: 800, resizeHeight: 800 });
  m = { id: uid('med'), name, type: 'image', width: 800, height: 800, duration: 4, generated: 'sticker', sticker: name, data: url, added: Date.now() };
  S.project.media[m.id] = m; S.rt.images.set(m.id, bmp); S.rt.thumbs.set(m.id, [url]);
  return m;
}
export async function restoreGenerated(m) {
  if (m.data) { const img = new Image(); img.src = m.data; await img.decode(); S.rt.images.set(m.id, await createImageBitmap(img)); S.rt.thumbs.set(m.id, [m.data]); }
  else if (m.synth) { const n = await synthSfx(m.synth); S.rt.buffers.set(m.id, S.rt.buffers.get(n.id)); S.rt.peaks.set(m.id, S.rt.peaks.get(n.id)); S.rt.files.set(m.id, S.rt.files.get(n.id)); delete S.project.media[n.id]; }
}
function stickerTab() {
  const add = async (name) => { const m = await stickerMedia(name); const c = ops.addMediaToTimeline(m, S.playhead, null, false); c.dur = 3; c.props.scale = 0.3; c.anim.in = 'pop'; c.anim.out = 'fade'; S.sel = new Set([c.id]); commit('Add sticker'); bus.emit('select'); };
  return h('div', {},
    head('Stickers', h('span', { class: 'tiny muted' }, 'original vector art')),
    h('div', { class: 'sgrid' }, Object.entries(STICKERS).map(([n, s]) => h('button', { class: 'scard', title: n + ' — click to add at playhead', onclick: () => add(n), html: s.replace('width="800" height="800"', 'width="100%" height="100%"') }))),
    head('Emoji'),
    h('div', { class: 'egrid' }, EMOJI.map((e) => h('button', { class: 'ecard', onclick: () => { const c = ops.addText({ name: 'Emoji ' + e, text: { content: e, size: 200, shadow: false }, anim: { in: 'pop', out: 'fade' } }, S.playhead, 3); S.sel = new Set([c.id]); commit('Add emoji'); bus.emit('select'); } }, e))));
}

// ---------------------------------------------------------------- effects / transitions / filters
function fxTab() {
  const cats = [...new Set(Object.values(EFFECTS).map((e) => e.cat))];
  return h('div', {}, head('Effects', h('span', { class: 'tiny muted' }, 'drag onto a clip')),
    cats.map((cat) => [h('div', { class: 'cat' }, cat), h('div', { class: 'fgrid' }, Object.entries(EFFECTS).filter(([, e]) => e.cat === cat).map(([k, e]) => h('div', { class: 'fcard', title: (e.info || e.name) + ' — drag onto a clip, or double-click to apply to the selection', ...drag('lc/fx', k), ondblclick: () => { const c = S.sel.size ? seq().clips.find((x) => S.sel.has(x.id)) : null; if (!c) return toast('Select a clip first', 'warn'); bus.emit('apply-fx', { clip: c, type: k }); } }, h('div', { class: 'fx-ico fx-' + k }), h('span', {}, e.name), e.ai ? h('span', { class: 'badge ai' }, 'AI') : null)))]));
}
function transTab() {
  return h('div', {}, head('Transitions', h('span', { class: 'tiny muted' }, 'drop onto the clip that starts after the cut')),
    h('div', { class: 'fgrid' }, Object.entries(TRANSITIONS).map(([k, t]) => h('div', { class: 'fcard', title: t.name + ' — drag onto a clip, or double-click to apply to selected clips', ...drag('lc/trans', k), ondblclick: () => { const cs = seq().clips.filter((x) => S.sel.has(x.id)); if (!cs.length) return toast('Select clips first', 'warn'); cs.forEach((c) => (c.trans = { type: k, dur: 0.8, dir: 0, intensity: 1 })); commit('Add transition'); } }, h('div', { class: 'tr-ico tr-' + k }), h('span', {}, t.name)))),
    h('div', { class: 'row btns' }, h('button', { class: 'btn sm', onclick: () => { let n = 0; for (const tr of seq().tracks) { const l = seq().clips.filter((c) => c.trackId === tr.id && c.type !== 'audio').sort((a, b) => a.start - b.start); for (let i = 1; i < l.length; i++) if (Math.abs(l[i].start - l[i - 1].start - l[i - 1].dur) < 0.05 && !l[i].trans) { l[i].trans = { type: 'dissolve', dur: 0.6, dir: 0, intensity: 1 }; n++; } } commit('Auto transitions'); toast(`Added ${n} dissolves at cuts`, 'ok'); } }, 'Add dissolve at every cut')));
}
function filterTab() {
  return h('div', {}, head('Filters', h('span', { class: 'tiny muted' }, 'cinematic looks')),
    h('div', { class: 'pgrid' }, Object.keys(PRESETS).map((n) => h('div', { class: 'pcard', ...drag('lc/preset', n), title: 'Drag onto a clip or double-click to apply to selection', ondblclick: () => { const cs = seq().clips.filter((x) => S.sel.has(x.id)); if (!cs.length) return toast('Select clips first', 'warn'); cs.forEach((c) => bus.emit('apply-preset', { clip: c, name: n })); } }, h('div', { class: 'pv', style: { background: swatch(n) } }), h('span', {}, n)))),
    h('div', { class: 'tiny muted' }, 'Import .cube LUTs from Color › LUT. Fine-tune any look in the Color tab.'));
}
function swatch(n) { const p = PRESETS[n]; const t = p.temperature || 0, s = p.saturation || 0; return `linear-gradient(135deg,hsl(${30 - t * 1.6 + (p.tint || 0)},${Math.max(0, Math.min(100, 55 + s * 0.5))}%,${45 + (p.exposure || 0) * 10}%),hsl(${250 - t},${Math.max(0, Math.min(100, 45 + s * 0.4))}%,20%))`; }

// ---------------------------------------------------------------- templates
export const TEMPLATES = {
  'Lasteast logo intro': { desc: 'Brand sting with glow, zoom and riser', build: async (t) => { const lm = await logoMedia(); const bg = ops.addSolid('#07040f', t, 4, 'gradient', '#2e1065'); const c = ops.addMediaToTimeline(lm, t, null, false); c.dur = 4; c.props.scale = 0.42; c.anim = { in: 'zoomIn', inDur: 1.2, out: 'fade', outDur: 0.6 }; c.effects.push({ id: 'fxg' + Date.now(), type: 'glow', on: true, p: { threshold: 0.5, radius: 30, intensity: 1.4 } }); const tt = ops.addText({ text: { content: 'LASTEAST CUT', size: 80, weight: 800, letterSpacing: 18, gradient: true, grad1: '#ede9fe', grad2: '#a78bfa' }, props: { y: 330 }, anim: { in: 'fade', inDur: 1 } }, t + 1.2, 2.8); const r = await synthSfx('Riser'); const a = ops.addMediaToTimeline(r, t, null, false); a.dur = 1.6; void bg; void tt; void a; } },
  'YouTube intro': { desc: 'Title + subtitle over gradient with whoosh', build: async (t) => { ops.addSolid('#1e1b4b', t, 5, 'gradient', '#7c3aed'); ops.addText({ text: { content: 'EPISODE 01', size: 54, weight: 600, letterSpacing: 12, color: '#ddd6fe' }, props: { y: -120 }, anim: { in: 'slideDown' } }, t + 0.3, 4.5); ops.addText({ text: { content: 'The Big Idea', size: 160, weight: 900 }, anim: { in: 'pop', out: 'zoomOut' } }, t + 0.6, 4.2); const w = await synthSfx('Whoosh'); ops.addMediaToTimeline(w, t + 0.4, null, false); } },
  'Lower third': { desc: 'Name + title lower third', build: (t) => ops.addText({ ...TEXT_PRESETS['Lower third'] }, t, 5) },
  'Countdown 3-2-1': { desc: 'Animated countdown with clicks', build: async (t) => { for (let i = 0; i < 3; i++) { ops.addText({ text: { content: String(3 - i), size: 360, weight: 900 }, anim: { in: 'pop', out: 'zoomOut', inDur: 0.25, outDur: 0.25 } }, t + i, 1); const c = await synthSfx('Click'); ops.addMediaToTimeline(c, t + i, null, false); } } },
  'Social vertical 9:16': { desc: 'Sets 1080×1920 and adds hook text + captions zone', build: (t) => { S.project.settings.width = 1080; S.project.settings.height = 1920; bus.emit('settings'); ops.addText({ text: { content: 'WAIT FOR IT… 👀', size: 96, weight: 900, bg: true, bgColor: '#fbbf24', color: '#0b0714', bgPad: 18, bgRadius: 16 }, props: { y: -700 }, anim: { in: 'bounce' } }, t, 3); ops.addText({ ...TEXT_PRESETS['Karaoke'], props: { y: 560 } }, t, 5); } },
  'Quote card': { desc: 'Centered quote with author', build: (t) => { ops.addSolid('#0f0a1f', t, 6); ops.addText(TEXT_PRESETS['Quote'], t + 0.2, 5.6); ops.addText({ text: { content: '— Lasteast', size: 44, weight: 500, color: '#c4b5fd' }, props: { y: 170 }, anim: { in: 'fade', inDur: 1 } }, t + 1.2, 4.6); } },
  'End card': { desc: 'Subscribe + thanks', build: async (t) => { ops.addSolid('#0b0714', t, 6, 'gradient', '#4c1d95'); ops.addText({ text: { content: 'Thanks for watching!', size: 110, weight: 900 }, props: { y: -160 }, anim: { in: 'pop' } }, t, 6); const s = await stickerMedia('Subscribe pill'); const c = ops.addMediaToTimeline(s, t + 0.5, null, false); c.dur = 5.5; c.props.scale = 0.35; c.props.y = 180; c.anim.in = 'bounce'; } },
  'Split screen 2-up': { desc: 'Positions the two selected visual clips side by side', build: () => { const cs = seq().clips.filter((c) => S.sel.has(c.id) && c.type !== 'audio').slice(0, 2); if (cs.length < 2) return toast('Select two overlapping visual clips (different tracks)', 'warn'); const W = S.project.settings.width; cs.forEach((c, i) => { c.props.fit = 'cover'; c.props.scaleX = 0.5; c.props.x = (i ? 1 : -1) * W / 4; c.props.cropL = c.props.cropR = 0.25; c.props.scaleX = 1; }); } },
};
let logoM = null;
export async function logoMedia() {
  if (logoM && S.project.media[logoM.id]) return logoM;
  const img = new Image(); img.src = 'img/logo.png'; await img.decode();
  const bmp = await createImageBitmap(img);
  const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height; cv.getContext('2d').drawImage(img, 0, 0);
  logoM = { id: uid('med'), name: 'Lasteast Cut logo', type: 'image', width: img.width, height: img.height, duration: 5, generated: 'logo', data: cv.toDataURL('image/png'), added: Date.now() };
  S.project.media[logoM.id] = logoM; S.rt.images.set(logoM.id, bmp); S.rt.thumbs.set(logoM.id, [logoM.data]);
  return logoM;
}
bus.on('apply-template', async ({ name, t }) => { await TEMPLATES[name].build(t ?? S.playhead); commit('Template ' + name); bus.emit('media'); });
function templateTab() {
  return h('div', {}, head('Templates'),
    h('div', { class: 'tplgrid' }, Object.entries(TEMPLATES).map(([n, tp]) => h('div', { class: 'tpl', ...drag('lc/template', n), title: 'Drag onto the timeline or click Use', }, h('div', { class: 'tpl-prev tp-' + n.replace(/\W+/g, '') }, h('span', {}, n)), h('div', { class: 'tiny muted' }, tp.desc), h('button', { class: 'btn sm', onclick: () => bus.emit('apply-template', { name: n }) }, 'Use at playhead')))));
}
