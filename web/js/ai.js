// Lasteast Cut — AI Studio: on-device ML (MediaPipe), analysis, Claude / provider integrations
import { S, h, bus, seq, commit, toast, modal, store, clamp, snapT, fmtSec, uid, deep, newClip, srcTime, mediaIdFor, fps, saveFile, newTrack, setKey, newSequence, sleep, seqDuration, pickFiles } from './core.js';
import { E } from './engine.js';
import { grabFrame, audioCtx, computePeaks, importMedia, progressToast } from './media.js';
import { detectSilence, detectBeats, envelope, mixdown, wavBlob, autoDuck } from './audio.js';
import { parseSRT, toSRT } from './text.js';
import { autoColor } from './color.js';
import * as ops from './ops.js';

// ---------------------------------------------------------------- MediaPipe on-device models
const loadScript = (src) => new Promise((res, rej) => { if (document.querySelector(`script[src="${src}"]`)) return res(); const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('failed to load ' + src)); document.head.append(s); });
let seg = null, segBusy = false, segCb = null;
async function segmenter() {
  if (seg) return seg;
  await loadScript('ml/selfie/selfie_segmentation.js');
  seg = new window.SelfieSegmentation({ locateFile: (f) => 'ml/selfie/' + f });
  seg.setOptions({ modelSelection: 1, selfieMode: false });
  seg.onResults((r) => segCb?.(r));
  await seg.initialize();
  return seg;
}
let fd = null, fdCb = null;
async function faceDetector() {
  if (fd) return fd;
  await loadScript('ml/face/face_detection.js');
  fd = new window.FaceDetection({ locateFile: (f) => 'ml/face/' + f });
  fd.setOptions({ model: 'short', minDetectionConfidence: 0.5, selfieMode: false });
  fd.onResults((r) => fdCb?.(r));
  await fd.initialize();
  return fd;
}
async function runSeg(img) {
  const s = await segmenter();
  return new Promise((res) => {
    segCb = (r) => {
      const m = r.segmentationMask;
      const c = document.createElement('canvas');
      c.width = m.width || 256; c.height = m.height || 256;
      c.getContext('2d').drawImage(m, 0, 0, c.width, c.height);
      res(c);
    };
    s.send({ image: img }).catch(() => res(null));
  });
}
async function runFaces(img) {
  const f = await faceDetector();
  return new Promise((res) => { fdCb = (r) => res((r.detections || []).map((d) => { const b = d.boundingBox; return { x: b.xCenter - b.width / 2, y: b.yCenter - b.height / 2, w: b.width, h: b.height, s: d.score?.[0] ?? 1 }; })); f.send({ image: img }).catch(() => res([])); });
}
// background-removal masks for the engine
const masks = new Map();
E.hooks.mask = (ctx, c, src) => {
  if (!ctx.export && !segBusy && src.el && (src.el.readyState === undefined || src.el.readyState >= 2)) {
    segBusy = true;
    runSeg(src.el).then((m) => { if (m) { masks.set(c.id, m); if (!E.playing) bus.emit('render-silent'); } }).catch((e) => { console.warn(e); toast('Segmentation model failed to load: ' + e.message, 'err'); }).finally(() => (segBusy = false));
  }
  return masks.get(c.id) || null;
};
E.hooks.prepareMasks = async (ctx, t, exact) => {
  if (!exact) return;
  const { layersAt } = await import('./engine.js');
  for (const it of layersAt(seq(), t)) {
    for (const c of it.trans ? [it.a, it.b] : [it.clip]) {
      if (!c || !c.effects?.some((f) => f.type === 'bgremove' && f.on !== false)) continue;
      let el;
      if (c.type === 'video') { const { videoEl } = await import('./media.js'); el = videoEl(ctx.pref + c.id, c.mediaId); }
      else if (c.type === 'image') el = S.rt.images.get(c.mediaId);
      if (!el) continue;
      while (segBusy) await sleep(5);
      segBusy = true;
      try { const m = await runSeg(el); if (m) masks.set(c.id, m); } finally { segBusy = false; }
    }
  }
};
let silentT = 0;
bus.on('render-silent', () => { if (performance.now() - silentT > 60) { silentT = performance.now(); import('./engine.js').then((m) => m.drawFrame(S.playhead)); } });

// ---------------------------------------------------------------- providers
const P = () => store.get('providers', { openai: { base: 'https://api.openai.com/v1', key: '', stt: 'whisper-1', tts: 'gpt-4o-mini-tts', voice: 'alloy', chat: 'gpt-4.1-mini', image: 'gpt-image-1' }, anthropic: { key: '', model: 'claude-sonnet-4-5' }, eleven: { key: '', voice: '' }, video: { url: '', headers: '{}' }, prefer: 'auto' });
let claudeSample;
async function sampleCap() {
  if (claudeSample !== undefined) return claudeSample;
  try { claudeSample = window.claude?.use ? await Promise.race([window.claude.use('sample'), sleep(5000).then(() => null)]) : null; } catch { claudeSample = null; }
  return claudeSample;
}
let gatewayOk;
async function gateway() {
  if (gatewayOk !== undefined) return gatewayOk;
  if (location.protocol === 'file:' || window.LC_DESKTOP) return (gatewayOk = false);
  try { const r = await fetch('/api/ai/health', { cache: 'no-store' }); gatewayOk = r.ok && (await r.json()).ok === true; } catch { gatewayOk = false; }
  return gatewayOk;
}
export async function providerStatus() {
  const p = P();
  return { claude: !!(await sampleCap()), gateway: await gateway(), openai: !!p.openai.key, anthropic: !!p.anthropic.key, eleven: !!p.eleven.key, video: !!p.video.url };
}
function netErr(e) {
  if (e instanceof TypeError) return new Error('Network request blocked. Inside the Claude artifact viewer, outside APIs are sandboxed — use the online version (lasteast-cut.netlify.app) or the desktop app for provider calls.');
  return e;
}
async function jfetch(url, opt) { let r; try { r = await fetch(url, opt); } catch (e) { throw netErr(e); } if (!r.ok) { let m = ''; try { m = (await r.text()).slice(0, 300); } catch {} throw new Error(`${r.status} ${r.statusText} ${m}`); } return r; }

// LLM: Claude (artifact capability) → Netlify AI Gateway → Anthropic key → OpenAI key
export async function llm(prompt, { images = [], json = false } = {}) {
  const p = P();
  const sys = 'You are the AI assistant inside Lasteast Cut, a professional video editor. Be concise and precise.' + (json ? ' Reply with valid JSON only, no prose, no code fences.' : '');
  const parse = (t) => { if (!json) return t; const m = t.match(/[\[{][\s\S]*[\]}]/); if (!m) throw new Error('AI reply was not JSON'); return JSON.parse(m[0]); };
  const s = await sampleCap();
  if (s) { const r = await s(sys + '\n\n' + prompt, { images: images.length ? images : undefined, modelTier: 'default', cache: false }); return parse(r.text); }
  if (await gateway()) { const r = await jfetch('/api/ai/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ system: sys, prompt, images: await Promise.all(images.map(b64)) }) }); return parse((await r.json()).text); }
  if (p.anthropic.key) {
    const content = [...(await Promise.all(images.map(async (b) => ({ type: 'image', source: { type: 'base64', media_type: b.type || 'image/jpeg', data: await b64(b) } })))), { type: 'text', text: prompt }];
    const r = await jfetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': p.anthropic.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }, body: JSON.stringify({ model: p.anthropic.model, max_tokens: 4000, system: sys, messages: [{ role: 'user', content }] }) });
    return parse((await r.json()).content.map((x) => x.text || '').join(''));
  }
  if (p.openai.key) {
    const content = [{ type: 'text', text: prompt }, ...(await Promise.all(images.map(async (b) => ({ type: 'image_url', image_url: { url: `data:${b.type || 'image/jpeg'};base64,${await b64(b)}` } }))))];
    const r = await jfetch(p.openai.base + '/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + p.openai.key }, body: JSON.stringify({ model: p.openai.chat, messages: [{ role: 'system', content: sys }, { role: 'user', content }] }) });
    return parse((await r.json()).choices[0].message.content);
  }
  throw new Error('No language model connected. Open AI Studio › Settings to add a provider.');
}
const b64 = (blob) => new Promise((res) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(blob); });

// speech-to-text → [{w, s, e}] words in seconds
async function transcribe(wav, lang) {
  const p = P();
  if (await gateway()) {
    const fdata = new FormData(); fdata.append('file', wav, 'audio.wav'); if (lang) fdata.append('language', lang);
    const r = await jfetch('/api/ai/transcribe', { method: 'POST', body: fdata });
    return await r.json();
  }
  if (p.openai.key) {
    const fdata = new FormData();
    fdata.append('file', wav, 'audio.wav'); fdata.append('model', p.openai.stt || 'whisper-1'); fdata.append('response_format', 'verbose_json'); fdata.append('timestamp_granularities[]', 'word'); fdata.append('timestamp_granularities[]', 'segment');
    if (lang) fdata.append('language', lang);
    const r = await jfetch(p.openai.base + '/audio/transcriptions', { method: 'POST', headers: { authorization: 'Bearer ' + p.openai.key }, body: fdata });
    const j = await r.json();
    return { text: j.text, language: j.language, words: (j.words || []).map((w) => ({ w: w.word, s: w.start, e: w.end })), segments: (j.segments || []).map((s) => ({ s: s.start, e: s.end, text: s.text.trim() })) };
  }
  if (p.eleven.key) {
    const fdata = new FormData(); fdata.append('file', wav, 'audio.wav'); fdata.append('model_id', 'scribe_v1'); if (lang) fdata.append('language_code', lang);
    const r = await jfetch('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', headers: { 'xi-api-key': p.eleven.key }, body: fdata });
    const j = await r.json();
    return { text: j.text, language: j.language_code, words: (j.words || []).filter((w) => w.type === 'word').map((w) => ({ w: w.text, s: w.start, e: w.end })) };
  }
  throw new Error('Speech-to-text needs a provider: add an OpenAI-compatible (Whisper) or ElevenLabs key in AI Studio › Settings, or use the online version with Lasteast Cloud.');
}
async function tts(text, voice) {
  const p = P();
  if (p.eleven.key && (voice || p.eleven.voice)) {
    const r = await jfetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice || p.eleven.voice}`, { method: 'POST', headers: { 'xi-api-key': p.eleven.key, 'content-type': 'application/json', accept: 'audio/mpeg' }, body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' }) });
    return await r.blob();
  }
  if (await gateway()) { const r = await jfetch('/api/ai/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, voice: voice || p.openai.voice }) }); return await r.blob(); }
  if (p.openai.key) { const r = await jfetch(p.openai.base + '/audio/speech', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + p.openai.key }, body: JSON.stringify({ model: p.openai.tts, voice: voice || p.openai.voice, input: text, response_format: 'mp3' }) }); return await r.blob(); }
  throw new Error('Text-to-speech needs an OpenAI-compatible or ElevenLabs key (AI Studio › Settings), or Lasteast Cloud on the online version.');
}
async function blobToMedia(blob, name, kind = 'audio') {
  const f = new File([blob], name, { type: blob.type });
  const m = await importMedia(f, kind);
  m.added = Date.now(); m.aiGenerated = true;
  commit('AI media'); bus.emit('media');
  return m;
}

// ---------------------------------------------------------------- local analysis tools
async function sampleFrames(c, rate, w, fn, label) {
  const mid = c.type === 'multicam' ? c.angles[c.angle].mediaId : c.mediaId;
  const dur = c.dur * c.speed;
  const n = Math.max(2, Math.floor(dur * rate));
  const prog = progressToast(label);
  try {
    for (let i = 0; i < n; i++) {
      const st = c.in + (i / rate);
      const cv = await grabFrame(mid, st, w);
      await fn(cv, st, i, n);
      prog.set((i + 1) / n);
    }
  } finally { prog.done(); }
}
export async function sceneDetect(c, threshold = 0.35) {
  if (!c || !(c.type === 'video')) throw new Error('Select a video clip');
  let prev = null; const cuts = [];
  const scores = [];
  await sampleFrames(c, 6, 64, (cv, st) => {
    const d = cv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, cv.width, cv.height).data;
    const hist = new Float32Array(48);
    for (let i = 0; i < d.length; i += 4) { hist[d[i] >> 4]++; hist[16 + (d[i + 1] >> 4)]++; hist[32 + (d[i + 2] >> 4)]++; }
    const tot = d.length / 4;
    if (prev) { let diff = 0; for (let k = 0; k < 48; k++) diff += Math.abs(hist[k] - prev[k]) / tot; scores.push([st, diff / 3]); }
    prev = hist;
  }, 'Detecting scenes');
  const mean = scores.reduce((a, b) => a + b[1], 0) / Math.max(1, scores.length);
  const sd = Math.sqrt(scores.reduce((a, b) => a + (b[1] - mean) ** 2, 0) / Math.max(1, scores.length));
  let last = -1;
  for (const [st, s] of scores) if (s > Math.max(threshold, mean + 3 * sd) && st - last > 0.6) { cuts.push(st); last = st; }
  return cuts.map((st) => c.start + (st - c.in) / c.speed);
}
async function trackFaces(c) {
  const faces = [];
  await sampleFrames(c, 8, 320, async (cv, st) => { const f = await runFaces(cv); faces.push({ t: st, f }); }, 'Tracking faces (on-device)');
  c.tracking = { ...(c.tracking || {}), faces };
  commit('Track faces');
  const n = faces.filter((x) => x.f.length).length;
  toast(`Faces found in ${n}/${faces.length} samples`, n ? 'ok' : 'warn');
  return faces;
}
async function stabilizeAnalyze(c) {
  const W = 160; let prev = null; const cx = [0], cy = [0];
  const rate = Math.min(15, fps());
  await sampleFrames(c, rate, W, (cv) => {
    const g = cv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, cv.width, cv.height);
    const w = g.width, hh = g.height, gray = new Float32Array(w * hh);
    for (let i = 0; i < w * hh; i++) gray[i] = g.data[i * 4] * 0.3 + g.data[i * 4 + 1] * 0.59 + g.data[i * 4 + 2] * 0.11;
    if (prev) {
      let best = [0, 0], bs = Infinity; const R = 8, m = 16;
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
        let s = 0;
        for (let y = m; y < hh - m; y += 2) for (let x = m; x < w - m; x += 2) s += Math.abs(gray[y * w + x] - prev[(y + dy) * w + (x + dx)]);
        if (s < bs) { bs = s; best = [dx, dy]; }
      }
      cx.push(cx.at(-1) - best[0] / w); cy.push(cy.at(-1) - best[1] / hh);
    }
    prev = gray;
  }, 'Analyzing camera motion');
  c.stab = { t0: c.in, rate, cx, cy, dx: cx };
  if (!c.effects.some((f) => f.type === 'stabilize')) c.effects.push({ id: 'fx' + Math.random().toString(36).slice(2, 7), type: 'stabilize', on: true, p: { smooth: 20, zoom: 1.08 } });
  commit('Stabilize');
  toast('Stabilization ready — adjust smoothing/zoom in Effects', 'ok');
}
async function reframe(c, ratio = '9:16') {
  const [rw, rh] = ratio.split(':').map(Number);
  const st = S.project.settings;
  const H = 1920, W = Math.round((H * rw) / rh / 2) * 2;
  if (!c.tracking?.faces) await trackFaces(c);
  st.width = rw > rh ? 1920 : W; st.height = rw > rh ? Math.round((1920 * rh) / rw / 2) * 2 : H;
  bus.emit('settings');
  const m = S.project.media[c.mediaId];
  const lw = m.width * Math.max(st.width / m.width, st.height / m.height);
  const maxX = Math.max(0, (lw - st.width) / 2);
  c.props.fit = 'cover';
  const pts = c.tracking.faces.map((s) => ({ t: s.t, x: s.f.length ? s.f.reduce((a, f) => a + (f.x + f.w / 2) * f.w, 0) / s.f.reduce((a, f) => a + f.w, 0) : null }));
  let last = 0.5; for (const p of pts) { if (p.x == null) p.x = last; last = p.x; }
  // smooth & keyframe every 0.5s
  delete c.kf['props.x'];
  const step = 0.5;
  for (let lt = 0; lt <= c.dur + 1e-6; lt += step) {
    const st0 = c.in + lt * c.speed;
    const near = pts.filter((p) => Math.abs(p.t - st0) < 1);
    const fx = near.length ? near.reduce((a, p) => a + p.x, 0) / near.length : 0.5;
    setKey(c, 'props.x', Math.min(lt, c.dur), clamp((0.5 - fx) * lw, -maxX, maxX));
  }
  for (const k of c.kf['props.x'] || []) k.e = 'easeInOut';
  commit('AI reframe');
  toast(`Reframed to ${ratio} following faces`, 'ok');
}
export async function removeSilence(c, thr = -40, minLen = 0.6) {
  if (!c) throw new Error('Select an audio or video clip');
  const ranges = detectSilence(c, thr, minLen);
  if (!ranges.length) return toast('No silences found at this threshold', 'info');
  const linked = c.linkId ? seq().clips.filter((x) => x.linkId === c.linkId && x !== c) : [];
  const removed = ops.cutRanges(c, ranges);
  for (const l of linked) ops.cutRanges(l, ranges);
  commit('Remove silence');
  toast(`Removed ${ranges.length} silent gaps (${removed.toFixed(1)}s)`, 'ok');
}
async function highlights(c, count = 3, len = 15) {
  const mid = mediaIdFor(c);
  const dur = c.dur * c.speed;
  const env = S.rt.buffers.has(mid) ? envelope(mid, c.in, c.in + dur, 0.5) : null;
  let cuts = [];
  if (c.type === 'video') cuts = await sceneDetect(c, 0.3).catch(() => []);
  const n = Math.floor(dur / 0.5);
  const score = new Float32Array(n);
  if (env) { const mx = Math.max(...env), mn = Math.min(...env); env.forEach((v, i) => (score[i] = (v - mn) / Math.max(1, mx - mn))); }
  for (const t of cuts) { const i = Math.floor(((t - c.start) * c.speed) / 0.5); for (let j = i - 4; j <= i + 4; j++) if (j >= 0 && j < n) score[j] += 0.25; }
  const win = Math.max(2, Math.round(len / 0.5));
  const picks = [];
  const used = new Uint8Array(n);
  for (let k = 0; k < count; k++) {
    let best = -1, bs = -Infinity;
    for (let i = 0; i + win <= n; i++) { if (used.subarray(i, i + win).some((x) => x)) continue; let s = 0; for (let j = i; j < i + win; j++) s += score[j]; if (s > bs) { bs = s; best = i; } }
    if (best < 0) break;
    used.fill(1, best, best + win);
    picks.push({ a: c.start + (best * 0.5) / c.speed, b: c.start + ((best + win) * 0.5) / c.speed, score: bs / win });
  }
  return picks.sort((x, y) => x.a - y.a);
}
function socialClips(ranges, base) {
  const main = seq();
  const made = [];
  ranges.forEach((r, i) => {
    const sq = newSequence(`Social clip ${i + 1}`);
    sq.tracks = deep(main.tracks);
    for (const c of main.clips) {
      if (c.start + c.dur <= r.a || c.start >= r.b) continue;
      const d = deep(c); d.id = uid('clp');
      const cutL = Math.max(0, r.a - c.start), cutR = Math.max(0, c.start + c.dur - r.b);
      d.start = Math.max(0, c.start - r.a); d.dur = c.dur - cutL - cutR; d.in = c.in + cutL * c.speed; d.trans = null;
      if (d.type !== 'audio' && d.type !== 'text') d.props.fit = 'cover';
      sq.clips.push(d);
    }
    S.project.sequences[sq.id] = sq;
    made.push(sq);
  });
  commit('Social clips'); bus.emit('sequences');
  toast(`Created ${made.length} social clip sequence(s). Switch the project to 9:16 (or use Export › Fill frame) to publish vertical.`, 'ok', 8000);
  void base;
  return made;
}

// ---------------------------------------------------------------- captions
const captionTrack = (name = 'Captions') => { const sq = seq(); let t = sq.tracks.find((x) => x.name === name); if (!t) { t = newTrack('text', name); sq.tracks.unshift(t); } return t; };
function cuesFromWords(words, maxChars = 42, maxDur = 3.2) {
  const cues = []; let cur = null;
  for (const w of words) {
    const word = w.w.trim(); if (!word) continue;
    if (!cur || (cur.text + ' ' + word).length > maxChars || w.e - cur.start > maxDur || /[.!?؟]$/.test(cur.text)) { if (cur) cues.push(cur); cur = { start: w.s, end: w.e, text: word, words: [w] }; }
    else { cur.text += ' ' + word; cur.end = w.e; cur.words.push(w); }
  }
  if (cur) cues.push(cur);
  return cues;
}
export function cuesToClips(cues, trackName = 'Captions', style = {}) {
  const tr = captionTrack(trackName);
  const sq = seq();
  sq.clips = sq.clips.filter((c) => c.trackId !== tr.id);
  for (const q of cues) {
    const c = newClip({ type: 'text', name: q.text.slice(0, 40), start: snapT(q.start), dur: Math.max(0.3, snapT(q.end) - snapT(q.start)), trackId: tr.id });
    c.text = Object.assign((await_defaultText()), { content: q.text, size: 58, weight: 700, bg: true, bgColor: 'rgba(10,6,20,.62)', bgPad: 14, bgRadius: 10, boxWidth: 1500, shadow: false }, style);
    c.props.y = S.project.settings.height * 0.36;
    c.anim = { in: style.karaoke ? 'karaoke' : 'fade', inDur: 0.12, out: 'fade', outDur: 0.12 };
    sq.clips.push(c);
  }
  return tr;
}
import { defaultText } from './core.js';
const await_defaultText = () => defaultText();
export function captionCues(trackName) {
  const sq = seq();
  const tr = trackName ? sq.tracks.find((t) => t.name === trackName) : sq.tracks.find((t) => t.name.startsWith('Captions')) || sq.tracks.find((t) => t.kind === 'text');
  if (!tr) return [];
  return sq.clips.filter((c) => c.trackId === tr.id && c.type === 'text').sort((a, b) => a.start - b.start).map((c) => ({ start: c.start, end: c.start + c.dur, text: c.text.content }));
}
async function autoCaptions(c, lang, karaoke) {
  const a = c ? c.start : 0, b = c ? c.start + c.dur : seqDuration();
  if (b - a <= 0) throw new Error('Nothing to transcribe');
  const pr = progressToast('Mixing audio for transcription');
  let buf;
  try { buf = await mixdown(a, b, 16000); } finally { pr.done(); }
  const mono = new OfflineAudioContext(1, buf.length, 16000).createBuffer(1, buf.length, 16000);
  const d = mono.getChannelData(0), l = buf.getChannelData(0), r = buf.getChannelData(1);
  for (let i = 0; i < d.length; i++) d[i] = (l[i] + r[i]) / 2;
  toast('Transcribing…', 'info', 2500);
  const res = await transcribe(wavBlob(mono), lang);
  S.project.transcript = { range: [a, b], ...res, words: (res.words || []).map((w) => ({ ...w, s: w.s + a, e: w.e + a })) };
  const words = S.project.transcript.words;
  const cues = words.length ? cuesFromWords(words) : (res.segments || []).map((s) => ({ start: s.s + a, end: s.e + a, text: s.text }));
  cuesToClips(cues, 'Captions', karaoke ? { karaoke: true } : {});
  commit('Auto captions');
  toast(`${cues.length} captions created (${res.language || lang || 'auto'})`, 'ok');
}
async function translateCaptions(lang) {
  const cues = captionCues();
  if (!cues.length) throw new Error('No captions yet — run Auto captions or import an SRT');
  const out = [];
  const pr = progressToast('Translating to ' + lang);
  try {
    for (let i = 0; i < cues.length; i += 40) {
      const chunk = cues.slice(i, i + 40);
      const r = await llm(`Translate these subtitle lines into ${lang}. Keep meaning, tone and brevity suitable for subtitles. Return a JSON array of strings with exactly ${chunk.length} items, same order.\n\n${JSON.stringify(chunk.map((c) => c.text))}`, { json: true });
      if (!Array.isArray(r) || r.length !== chunk.length) throw new Error('Translation returned a different number of lines');
      chunk.forEach((c, j) => out.push({ ...c, text: String(r[j]) }));
      pr.set(Math.min(1, (i + 40) / cues.length));
    }
  } finally { pr.done(); }
  cuesToClips(out, 'Captions ' + lang);
  commit('Translate captions');
  toast(`Translated ${out.length} captions → ${lang}`, 'ok');
}
bus.on('import-srt', async (f) => { const cues = parseSRT(await f.text()); if (!cues.length) return toast('No cues found in file', 'warn'); cuesToClips(cues, 'Captions'); commit('Import SRT'); toast(`Imported ${cues.length} subtitles`, 'ok'); });
bus.on('export-srt', () => { const cues = captionCues(); if (!cues.length) return toast('No subtitle track found', 'warn'); saveFile((S.project.name || 'subtitles') + '.srt', toSRT(cues), 'text/plain'); });
bus.on('subtitle-editor', subtitleEditor);
function subtitleEditor() {
  const sq = seq();
  const tracks = sq.tracks.filter((t) => t.kind === 'text');
  if (!tracks.length) return toast('No text tracks', 'warn');
  let tr = tracks.find((t) => t.name.startsWith('Captions')) || tracks[0];
  const list = h('div', { class: 'sub-list' });
  const draw = () => {
    list.innerHTML = '';
    for (const c of sq.clips.filter((x) => x.trackId === tr.id && x.type === 'text').sort((a, b) => a.start - b.start)) {
      const s = h('input', { class: 'numb', type: 'number', step: 0.01, value: c.start.toFixed(2), onchange: (e) => { c.start = snapT(+e.target.value); commit('Edit cue'); } });
      const e2 = h('input', { class: 'numb', type: 'number', step: 0.01, value: (c.start + c.dur).toFixed(2), onchange: (e) => { c.dur = Math.max(0.1, snapT(+e.target.value) - c.start); commit('Edit cue'); } });
      const tx = h('textarea', { class: 'inp', dir: 'auto', rows: 1, onchange: (e) => { c.text.content = e.target.value; c.name = e.target.value.slice(0, 40); commit('Edit cue'); } }, c.text.content);
      list.append(h('div', { class: 'sub-row' }, h('button', { class: 'ib', title: 'Go to cue', onclick: () => import('./engine.js').then((m) => m.seek(c.start)) }, '▶'), s, e2, tx, h('button', { class: 'ib', title: 'Delete', onclick: () => { sq.clips.splice(sq.clips.indexOf(c), 1); commit('Delete cue'); draw(); } }, '✕')));
    }
  };
  draw();
  modal('Subtitle editor', h('div', {}, h('div', { class: 'row' }, h('label', {}, 'Track'), h('select', { class: 'inp', onchange: (e) => { tr = tracks.find((t) => t.id === e.target.value); draw(); } }, tracks.map((t) => h('option', { value: t.id, selected: t === tr }, t.name)))), list), [{ label: 'Export SRT', value: 'srt' }, { label: 'Done', primary: true }], { wide: true }).then((v) => { if (v === 'srt') bus.emit('export-srt'); });
}

// ---------------------------------------------------------------- thumbnails & suggestions
async function frameBlob(t, w = 640) {
  const { renderSeq } = await import('./engine.js');
  const st = S.project.settings, hh = Math.round((w * st.height) / st.width);
  E.R.releaseAll();
  const acc = renderSeq({ R: E.R, W: E.W, H: E.H, k: E.W / st.width, pref: '', tmp: [] }, seq(), t);
  const px = E.R.readSmall(acc, w, hh);
  const cv = document.createElement('canvas'); cv.width = w; cv.height = hh;
  const id = cv.getContext('2d').createImageData(w, hh);
  for (let y = 0; y < hh; y++) id.data.set(px.subarray((hh - 1 - y) * w * 4, (hh - y) * w * 4), y * w * 4);
  cv.getContext('2d').putImageData(id, 0, 0);
  return new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.85));
}
async function editSuggestions() {
  const sq = seq();
  const dur = seqDuration();
  if (!dur) throw new Error('Timeline is empty');
  const N = Math.min(8, Math.max(3, Math.round(dur / 10)));
  const imgs = [];
  const { prepare, previewCtx } = await import('./engine.js');
  for (let i = 0; i < N; i++) { const t = ((i + 0.5) / N) * dur; await prepare(t, true, previewCtx()); imgs.push(await frameBlob(t, 384)); }
  const summary = sq.tracks.map((t) => `${t.name} (${t.kind}): ` + sq.clips.filter((c) => c.trackId === t.id).sort((a, b) => a.start - b.start).map((c) => `[${c.id}] ${c.type} "${c.name}" ${c.start.toFixed(1)}–${(c.start + c.dur).toFixed(1)}s${c.effects.length ? ' fx:' + c.effects.map((f) => f.type).join('/') : ''}`).join('; ')).join('\n');
  const transcript = S.project.transcript?.text ? `\nTranscript: ${S.project.transcript.text.slice(0, 3000)}` : '';
  const prompt = `Timeline (${dur.toFixed(1)}s, ${S.project.settings.width}x${S.project.settings.height}):\n${summary}${transcript}\n\nThe ${N} images are evenly spaced frames from the current edit. Suggest up to 8 concrete, high-impact editing improvements (pacing, cuts, titles, color, audio, transitions, hook). Return JSON: [{"title": str, "why": str, "action": {"type": "marker"|"split"|"title"|"transition"|"preset"|"none", "t": seconds, "clipId": str?, "text": str?, "preset": one of ${JSON.stringify(Object.keys((await import('./color.js')).PRESETS))}?, "transition": "dissolve"|"zoom"|"whip"|"glitch"|"slide"?}}]`;
  return await llm(prompt, { images: imgs, json: true });
}
function applySuggestion(s) {
  const a = s.action || {};
  const sq = seq();
  const clip = sq.clips.find((c) => c.id === a.clipId) || sq.clips.find((c) => c.type !== 'audio' && c.start <= a.t && c.start + c.dur > a.t);
  switch (a.type) {
    case 'marker': ops.addMarker(a.t, s.title.slice(0, 30), '#22d3ee'); break;
    case 'split': { const c = sq.clips.find((x) => x.start < a.t && x.start + x.dur > a.t && x.type !== 'audio'); if (c) ops.splitClip(c, a.t); break; }
    case 'title': { const c = ops.addText({ text: { content: a.text || s.title }, anim: { in: 'pop', out: 'fade' } }, a.t || 0, 3); S.sel = new Set([c.id]); break; }
    case 'transition': if (clip) clip.trans = { type: a.transition || 'dissolve', dur: 0.6, dir: 0, intensity: 1 }; break;
    case 'preset': if (clip) bus.emit('apply-preset', { clip, name: a.preset }); break;
    default: return toast('Informational suggestion — nothing to apply');
  }
  commit('AI: ' + s.title);
  toast('Applied: ' + s.title, 'ok');
}
async function thumbnail() {
  const { prepare, previewCtx, seek } = await import('./engine.js');
  const dur = seqDuration(); if (!dur) throw new Error('Timeline is empty');
  // choose sharpest/brightest-contrast frame among samples
  let best = null;
  for (let i = 0; i < 10; i++) {
    const t = ((i + 0.5) / 10) * dur; await prepare(t, true, previewCtx());
    const blob = await frameBlob(t, 160); const bmp = await createImageBitmap(blob);
    const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = bmp.height; const g = cv.getContext('2d'); g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, cv.width, cv.height).data; let sh = 0, mean = 0;
    for (let y = 1; y < cv.height; y++) for (let x = 1; x < cv.width; x++) { const i2 = (y * cv.width + x) * 4; const v = d[i2 + 1]; sh += Math.abs(v - d[i2 - 4 + 1]) + Math.abs(v - d[i2 - cv.width * 4 + 1]); mean += v; }
    mean /= cv.width * cv.height; const sc = sh / (cv.width * cv.height) - Math.abs(mean - 128) * 0.05;
    if (!best || sc > best.sc) best = { t, sc };
  }
  seek(best.t);
  await prepare(best.t, true, previewCtx());
  const img = await frameBlob(best.t, 1280);
  let idea = { title: S.project.name, color: '#fbbf24' };
  try { idea = await llm('Design a YouTube thumbnail headline for this frame. Return JSON {"title": "max 4 punchy words", "color": "#hex accent"}. Project: ' + S.project.name + (S.project.transcript?.text ? '. Transcript: ' + S.project.transcript.text.slice(0, 1500) : ''), { images: [await frameBlob(best.t, 512)], json: true }); } catch (e) { toast('No AI model for headline — using project name (' + e.message.slice(0, 60) + ')', 'warn', 5000); }
  const bmp = await createImageBitmap(img);
  const cv = document.createElement('canvas'); cv.width = 1280; cv.height = 720; const g = cv.getContext('2d');
  const s = Math.max(1280 / bmp.width, 720 / bmp.height); g.drawImage(bmp, (1280 - bmp.width * s) / 2, (720 - bmp.height * s) / 2, bmp.width * s, bmp.height * s);
  const gr = g.createLinearGradient(0, 360, 0, 720); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,.75)'); g.fillStyle = gr; g.fillRect(0, 0, 1280, 720);
  g.font = '900 112px Inter, "Noto Sans Arabic", "Noto Sans Hebrew", sans-serif'; g.textAlign = 'center'; g.direction = /[֐-ࣿ]/.test(idea.title) ? 'rtl' : 'ltr';
  g.lineWidth = 14; g.strokeStyle = '#0b0714'; g.lineJoin = 'round'; g.strokeText(idea.title.toUpperCase(), 640, 640); g.fillStyle = idea.color || '#fbbf24'; g.fillText(idea.title.toUpperCase(), 640, 640);
  const out = await new Promise((r) => cv.toBlob(r, 'image/png'));
  const prev = h('img', { src: URL.createObjectURL(out), style: { width: '100%', borderRadius: '8px' } });
  const v = await modal('AI thumbnail', h('div', {}, prev, h('div', { class: 'tiny muted' }, `Frame @ ${best.t.toFixed(2)}s (sharpest sample) · headline "${idea.title}"`)), [{ label: 'Close', value: null }, { label: 'Add to media', value: 'add' }, { label: 'Save PNG', primary: true, value: 'save' }], { wide: true });
  if (v === 'save') saveFile((S.project.name || 'thumbnail') + '-thumbnail.png', out, 'image/png');
  if (v === 'add') await blobToMedia(out, 'Thumbnail.png', 'image');
}
async function imageGen(prompt) {
  const p = P();
  let blob;
  if (await gateway()) { const r = await jfetch('/api/ai/image', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt }) }); blob = await r.blob(); }
  else if (p.openai.key) {
    const r = await jfetch(p.openai.base + '/images/generations', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + p.openai.key }, body: JSON.stringify({ model: p.openai.image, prompt, size: '1536x1024' }) });
    const j = await r.json(); const d = j.data[0];
    blob = d.b64_json ? await (await fetch('data:image/png;base64,' + d.b64_json)).blob() : await (await jfetch(d.url)).blob();
  } else throw new Error('Image generation needs an OpenAI-compatible key (AI Studio › Settings) or Lasteast Cloud on the online version.');
  return blobToMedia(blob, 'AI image.png', 'image');
}
async function sfxGen(prompt, secs) {
  const p = P();
  if (!p.eleven.key) throw new Error('Sound-effect generation uses ElevenLabs — add your key in AI Studio › Settings.');
  const r = await jfetch('https://api.elevenlabs.io/v1/sound-generation', { method: 'POST', headers: { 'xi-api-key': p.eleven.key, 'content-type': 'application/json' }, body: JSON.stringify({ text: prompt, duration_seconds: secs || null }) });
  const m = await blobToMedia(await r.blob(), 'SFX ' + prompt.slice(0, 24) + '.mp3');
  ops.addMediaToTimeline(m, S.playhead); commit('Add SFX');
}
async function musicGen(prompt, secs) {
  const p = P();
  if (!p.eleven.key) throw new Error('Music generation uses ElevenLabs Music — add your key in AI Studio › Settings.');
  const r = await jfetch('https://api.elevenlabs.io/v1/music', { method: 'POST', headers: { 'xi-api-key': p.eleven.key, 'content-type': 'application/json' }, body: JSON.stringify({ prompt, music_length_ms: Math.round((secs || 30) * 1000) }) });
  const m = await blobToMedia(await r.blob(), 'Music ' + prompt.slice(0, 24) + '.mp3');
  ops.addMediaToTimeline(m, S.playhead); commit('Add music');
}
async function videoGen(prompt, secs) {
  const p = P();
  if (!p.video.url) throw new Error('Configure a video-generation endpoint in AI Studio › Settings (POST JSON {prompt, duration} → video bytes or {url}).');
  let headers = {}; try { headers = JSON.parse(p.video.headers || '{}'); } catch { throw new Error('Video endpoint headers must be valid JSON'); }
  const r = await jfetch(p.video.url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ prompt, duration: secs }) });
  let blob;
  if ((r.headers.get('content-type') || '').includes('json')) { const j = await r.json(); if (!j.url) throw new Error('Endpoint returned JSON without "url"'); blob = await (await jfetch(j.url)).blob(); }
  else blob = await r.blob();
  const m = await blobToMedia(blob, 'AI video.mp4', 'video');
  ops.addMediaToTimeline(m, S.playhead); commit('Add AI video');
}
async function cloneVoice(name, files) {
  const p = P();
  if (!p.eleven.key) throw new Error('Voice cloning uses ElevenLabs — add your key in Settings.');
  const fdata = new FormData(); fdata.append('name', name); for (const f of files) fdata.append('files', f, f.name);
  fdata.append('description', 'Created in Lasteast Cut with recorded speaker consent');
  const r = await jfetch('https://api.elevenlabs.io/v1/voices/add', { method: 'POST', headers: { 'xi-api-key': p.eleven.key }, body: fdata });
  const j = await r.json();
  const pp = P(); pp.eleven.voice = j.voice_id; store.set('providers', pp);
  toast(`Voice "${name}" cloned — now the default ElevenLabs voice`, 'ok');
}
async function beatSync() {
  const sq = seq();
  const beats = sq.markers.filter((m) => m.beat).map((m) => m.t);
  if (beats.length < 2) throw new Error('Detect beats first (select a music clip › Audio › Detect beats)');
  const cs = sq.clips.filter((c) => S.sel.has(c.id) && c.type !== 'audio').sort((a, b) => a.start - b.start);
  if (!cs.length) throw new Error('Select the visual clips to cut to the beat');
  let t = beats.find((b) => b >= cs[0].start - 0.01) ?? beats[0];
  const every = Math.max(1, Math.round(store.get('beatEvery', 2)));
  for (const c of cs) {
    const i = beats.indexOf(t);
    const next = beats[i + every] ?? t + c.dur;
    c.start = t; c.dur = Math.min(next - t, ops.maxDur(c));
    t = c.start + c.dur;
  }
  commit('Beat sync');
  toast(`Cut ${cs.length} clips to every ${every} beat(s)`, 'ok');
}
bus.on('beat-sync', () => beatSync().catch((e) => toast(e.message, 'err')));
bus.on('ai-run', async ({ tool, clip }) => { try { if (tool === 'stabilize') await stabilizeAnalyze(clip); if (tool === 'faces') await trackFaces(clip); } catch (e) { toast(e.message, 'err', 7000); } });
bus.on('ai-effect', ({ type }) => { if (type === 'bgremove') segmenter().then(() => { toast('On-device segmentation model loaded', 'ok', 2000); bus.emit('render'); }).catch((e) => toast('Could not load segmentation model: ' + e.message, 'err')); });

// ---------------------------------------------------------------- AI Studio UI
const TOOLS = [
  ['Captions & speech', [
    ['captions', 'Auto captions', 'Speech-to-text → timed caption clips (karaoke optional)', 'stt'],
    ['stt', 'Speech-to-text', 'Full transcript with word timings', 'stt'],
    ['translate', 'Translate subtitles', 'Any language, RTL aware', 'llm'],
    ['tts', 'Text-to-speech', 'Narration from text', 'tts'],
    ['clone', 'Voice cloning', 'Consent required', 'eleven'],
  ]],
  ['Picture', [
    ['bgremove', 'Background removal', 'MediaPipe segmentation (on-device)', 'local'],
    ['bgreplace', 'Background replacement', 'Swap to color, blur or media', 'local'],
    ['objremove', 'Object removal', 'Box inpainting from surroundings', 'local'],
    ['reframe', 'AI reframe', 'Face-following crop for 9:16 / 1:1 / 4:5', 'local'],
    ['faces', 'Face tracking + blur', 'Detect, track & anonymize faces', 'local'],
    ['stabilize', 'Stabilization', 'Camera-motion analysis & smoothing', 'local'],
    ['color', 'AI color enhance', 'Auto white balance, exposure & contrast', 'local'],
  ]],
  ['Smart editing', [
    ['scenes', 'Scene detection', 'Split or mark at shot changes', 'local'],
    ['silence', 'Remove silences', 'Ripple-cut dead air', 'local'],
    ['highlights', 'Highlight detection', 'Loudness + shot-change scoring', 'local'],
    ['social', 'Social clips', 'Highlights → vertical-ready sequences', 'local'],
    ['beats', 'Beat sync', 'Detect beats & cut selected clips to them', 'local'],
    ['duck', 'Auto-ducking', 'Music dips under voice', 'local'],
    ['suggest', 'Editing suggestions', 'Claude reviews frames & timeline', 'llm'],
  ]],
  ['Generate', [
    ['thumb', 'AI thumbnail', 'Best frame + AI headline', 'llm'],
    ['image', 'Image generation', 'Text → image (provider)', 'image'],
    ['sfx', 'Sound effects', 'Text → SFX (ElevenLabs)', 'eleven'],
    ['music', 'Music', 'Text → music (ElevenLabs)', 'eleven'],
    ['video', 'Video generation', 'Your configured endpoint', 'video'],
  ]],
];
let status = null;
bus.on('ai-panel', async (host) => {
  if (!host) return;
  host.innerHTML = '';
  status = status || (await providerStatus());
  const pill = (ok, l) => h('span', { class: 'pill ' + (ok ? 'ok' : 'off') }, l);
  host.append(h('div', { class: 'lib-h' }, h('b', {}, 'AI Studio'), h('span', { class: 'grow' }), h('button', { class: 'btn sm', onclick: settings }, '⚙ Settings')),
    h('div', { class: 'pills' }, pill(true, 'On-device ML'), pill(status.claude, 'Claude'), pill(status.gateway, 'Lasteast Cloud'), pill(status.openai, 'OpenAI'), pill(status.anthropic, 'Anthropic'), pill(status.eleven, 'ElevenLabs')));
  for (const [cat, tools] of TOOLS) {
    host.append(h('div', { class: 'cat' }, cat));
    host.append(h('div', { class: 'ai-grid' }, tools.map(([id, name, desc, need]) => h('button', { class: 'ai-tool', onclick: () => runTool(id) }, h('i', { class: 'ic ic-ai-' + id }), h('div', {}, h('b', {}, name), h('div', { class: 'tiny muted' }, desc)), h('span', { class: 'need need-' + need }, need === 'local' ? 'local' : need)))));
  }
});
const clipSel = () => seq().clips.find((c) => S.sel.has(c.id));
async function ask(title, fields, okLabel = 'Run') {
  const inputs = {};
  const body = h('div', { class: 'form' }, fields.map(([k, label, type = 'text', def = '', opts]) => {
    let el;
    if (type === 'select') el = h('select', { class: 'inp' }, opts.map((o) => h('option', { value: Array.isArray(o) ? o[0] : o, selected: (Array.isArray(o) ? o[0] : o) === def }, Array.isArray(o) ? o[1] : o)));
    else if (type === 'textarea') el = h('textarea', { class: 'inp', rows: 4, dir: 'auto' }, def);
    else if (type === 'check') el = h('input', { type: 'checkbox', checked: !!def });
    else if (type === 'info') return h('div', { class: 'note' }, label);
    else el = h('input', { class: 'inp', type, value: def });
    inputs[k] = el;
    return h('label', { class: type === 'check' ? 'chk' : '' }, type === 'check' ? [el, label] : [label, el]);
  }));
  const v = await modal(title, body, [{ label: 'Cancel', value: null }, { label: okLabel, primary: true, value: 'ok' }]);
  if (v !== 'ok') return null;
  const o = {}; for (const [k, el] of Object.entries(inputs)) o[k] = el.type === 'checkbox' ? el.checked : el.value;
  return o;
}
const LANGS = [['', 'Auto-detect'], ['en', 'English'], ['he', 'Hebrew'], ['ar', 'Arabic'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['ru', 'Russian'], ['pt', 'Portuguese'], ['it', 'Italian'], ['tr', 'Turkish'], ['ja', 'Japanese'], ['zh', 'Chinese'], ['ko', 'Korean'], ['hi', 'Hindi']];
async function runTool(id) {
  const c = clipSel();
  try {
    switch (id) {
      case 'captions': { const o = await ask('Auto captions', [['scope', 'Source', 'select', c ? 'clip' : 'all', [['all', 'Whole timeline mix'], ...(c ? [['clip', 'Selected clip range']] : [])]], ['lang', 'Spoken language', 'select', '', LANGS], ['karaoke', 'Karaoke word highlight', 'check', false]]); if (o) await autoCaptions(o.scope === 'clip' ? c : null, o.lang, o.karaoke); break; }
      case 'stt': { const o = await ask('Speech-to-text', [['lang', 'Language', 'select', '', LANGS]]); if (!o) break; await autoCaptions(c || null, o.lang, false); const tx = S.project.transcript; const v = await modal('Transcript', h('div', { class: 'transcript', dir: 'auto' }, tx.text), [{ label: 'Save .txt', value: 'txt' }, { label: 'Close', primary: true }], { wide: true }); if (v === 'txt') saveFile('transcript.txt', tx.text, 'text/plain'); break; }
      case 'translate': { const o = await ask('Translate subtitles', [['lang', 'Target language', 'select', 'Hebrew', ['English', 'Hebrew', 'Arabic', 'Spanish', 'French', 'German', 'Russian', 'Portuguese', 'Italian', 'Turkish', 'Japanese', 'Chinese (Simplified)', 'Korean', 'Hindi']]]); if (o) await translateCaptions(o.lang); break; }
      case 'tts': { const o = await ask('Text-to-speech', [['text', 'Text', 'textarea', ''], ['voice', 'Voice (OpenAI: alloy, nova, onyx… / ElevenLabs voice id)', 'text', P().eleven.voice || P().openai.voice]]); if (!o || !o.text.trim()) break; const b = await tts(o.text, o.voice); const m = await blobToMedia(b, 'Voiceover.mp3'); ops.addMediaToTimeline(m, S.playhead); commit('Add voiceover'); break; }
      case 'clone': {
        const o = await ask('Voice cloning', [['info', 'Only clone a voice you own or have explicit, documented permission to use. Lasteast Cut sends your samples to ElevenLabs.', 'info'], ['name', 'Voice name', 'text', ''], ['consent', 'I confirm the speaker gave consent for this voice to be cloned', 'check', false]], 'Choose samples…');
        if (!o) break; if (!o.consent) throw new Error('Consent is required to clone a voice'); if (!o.name) throw new Error('Name the voice');
        const files = await pickFiles('audio/*', true); if (!files.length) break; await cloneVoice(o.name, files); break;
      }
      case 'bgremove': case 'bgreplace': { if (!c || c.type === 'audio') throw new Error('Select a video or image clip'); bus.emit('apply-fx', { clip: c, type: 'bgremove' }); if (id === 'bgreplace') { const fx = c.effects.at(-1); fx.p.mode = 'blur'; commit('Background replacement'); } break; }
      case 'objremove': if (!c || c.type === 'audio') throw new Error('Select a visual clip'); bus.emit('apply-fx', { clip: c, type: 'objremove' }); toast('Position the box over the object (Effects tab, or Alt+drag in the viewer)', 'info', 6000); break;
      case 'reframe': { if (!c || c.type !== 'video') throw new Error('Select a video clip'); const o = await ask('AI reframe', [['ratio', 'Target aspect', 'select', '9:16', ['9:16', '1:1', '4:5', '16:9']]]); if (o) await reframe(c, o.ratio); break; }
      case 'faces': { if (!c || c.type !== 'video') throw new Error('Select a video clip'); await trackFaces(c); if (!c.effects.some((f) => f.type === 'faceblur')) bus.emit('apply-fx', { clip: c, type: 'faceblur' }); break; }
      case 'stabilize': if (!c || c.type !== 'video') throw new Error('Select a video clip'); await stabilizeAnalyze(c); break;
      case 'color': { if (!c || c.type === 'audio') throw new Error('Select a visual clip'); const b = await frameBlob(clamp(S.playhead, c.start, c.start + c.dur - 0.01), 192); const bmp = await createImageBitmap(b); const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = bmp.height; cv.getContext('2d').drawImage(bmp, 0, 0); Object.assign(c.color, autoColor(cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data)); commit('AI color'); toast('Color enhanced', 'ok'); break; }
      case 'scenes': { if (!c || c.type !== 'video') throw new Error('Select a video clip'); const o = await ask('Scene detection', [['mode', 'Action', 'select', 'split', [['split', 'Split clip at each scene'], ['mark', 'Add markers only']]], ['thr', 'Sensitivity (lower = more cuts)', 'number', '0.35']]); if (!o) break; const cuts = await sceneDetect(c, +o.thr); if (o.mode === 'split') { let cur = c; for (const t of cuts) { const r = ops.splitClip(cur, t); if (r) cur = r; } } else cuts.forEach((t, i) => ops.addMarker(t, 'Scene ' + (i + 2), '#22d3ee')); commit('Scene detection'); toast(`${cuts.length} scene changes`, 'ok'); break; }
      case 'silence': { if (!c || !(c.type === 'audio' || c.type === 'video')) throw new Error('Select an audio or video clip'); const o = await ask('Remove silences', [['thr', 'Silence threshold (dB)', 'number', '-40'], ['min', 'Minimum gap (s)', 'number', '0.6']]); if (o) await removeSilence(c, +o.thr, +o.min); break; }
      case 'highlights': case 'social': {
        if (!c || !(c.type === 'video' || c.type === 'audio')) throw new Error('Select the long video/audio clip to analyze');
        const o = await ask(id === 'social' ? 'Social clips' : 'Highlight detection', [['n', 'How many', 'number', '3'], ['len', 'Length (s)', 'number', id === 'social' ? '30' : '15']]); if (!o) break;
        const picks = await highlights(c, +o.n, +o.len);
        picks.forEach((p, i) => ops.addMarker(p.a, `Highlight ${i + 1}`, '#f43f5e'));
        if (id === 'social') socialClips(picks); else { commit('Highlights'); toast(`${picks.length} highlights marked`, 'ok'); }
        break;
      }
      case 'beats': { const m = c && S.rt.buffers.get(mediaIdFor(c)); if (!m) throw new Error('Select the music clip first'); const r = detectBeats(mediaIdFor(c), c.in, c.in + c.dur * c.speed); const sq = seq(); sq.markers = sq.markers.filter((x) => !x.beat); for (const b of r.beats) sq.markers.push({ id: uid('b'), t: snapT(c.start + (b - c.in) / c.speed), label: '', color: '#f59e0b', beat: true }); sq.markers.sort((a, b) => a.t - b.t); commit('Beats'); const o = await ask(`~${r.bpm} BPM · ${r.beats.length} beats`, [['every', 'Cut every N beats (then select visual clips and run Beat sync again)', 'number', String(store.get('beatEvery', 2))]], 'Sync selected visuals'); if (o) { store.set('beatEvery', +o.every || 2); await beatSync(); } break; }
      case 'duck': { const o = await ask('Auto-ducking', [['info', 'Mark your voice track as "duck source" and your music track as "duck target" (track ⋯ menu).', 'info'], ['db', 'Duck amount (dB)', 'number', '-12']]); if (o) autoDuck(+o.db); break; }
      case 'suggest': { toast('Reviewing your edit…', 'info'); const list = await editSuggestions(); const box = h('div', { class: 'sugg' }, list.map((s) => h('div', { class: 'sug' }, h('b', {}, s.title), h('div', { class: 'tiny muted' }, s.why), s.action?.type && s.action.type !== 'none' ? h('button', { class: 'btn sm', onclick: (e) => { applySuggestion(s); e.target.disabled = true; e.target.textContent = 'Applied ✓'; } }, `Apply (${s.action.type}${s.action.t != null ? ' @' + (+s.action.t).toFixed(1) + 's' : ''})`) : null))); await modal('Editing suggestions', box, [{ label: 'Done', primary: true }], { wide: true }); break; }
      case 'thumb': await thumbnail(); break;
      case 'image': { const o = await ask('Image generation', [['p', 'Prompt', 'textarea', '']]); if (o?.p) { const m = await imageGen(o.p); ops.addMediaToTimeline(m, S.playhead); commit('Add AI image'); } break; }
      case 'sfx': { const o = await ask('Sound effect', [['p', 'Describe the sound', 'text', ''], ['s', 'Seconds (0.5–22, blank = auto)', 'number', '']]); if (o?.p) await sfxGen(o.p, +o.s || null); break; }
      case 'music': { const o = await ask('Music generation', [['p', 'Describe the music (genre, mood, instruments, tempo)', 'textarea', ''], ['s', 'Length (s)', 'number', '30']]); if (o?.p) await musicGen(o.p, +o.s); break; }
      case 'video': { const o = await ask('Video generation', [['p', 'Prompt', 'textarea', ''], ['s', 'Seconds', 'number', '5']]); if (o?.p) await videoGen(o.p, +o.s); break; }
    }
  } catch (e) { console.error(e); toast(e.message, 'err', 9000); }
}
export async function settings() {
  const p = P();
  const f = (o, k, label, type = 'text') => { const i = h('input', { class: 'inp', type, value: o[k] || '', placeholder: label, oninput: () => (o[k] = i.value.trim()) }); return h('label', {}, label, i); };
  const st = await providerStatus();
  const body = h('div', { class: 'form' },
    h('div', { class: 'note' }, 'Keys stay in this browser (localStorage) and are sent only to the provider you configure. ', st.claude ? 'Claude is connected through this artifact — language features work without a key.' : '', st.gateway ? ' Lasteast Cloud (Netlify AI Gateway) is available on this site.' : ''),
    h('h4', {}, 'OpenAI-compatible (Whisper STT · TTS · chat · images)'), f(p.openai, 'base', 'Base URL'), f(p.openai, 'key', 'API key', 'password'), f(p.openai, 'stt', 'STT model'), f(p.openai, 'tts', 'TTS model'), f(p.openai, 'voice', 'TTS voice'), f(p.openai, 'chat', 'Chat model'), f(p.openai, 'image', 'Image model'),
    h('h4', {}, 'Anthropic (Claude)'), f(p.anthropic, 'key', 'API key', 'password'), f(p.anthropic, 'model', 'Model'),
    h('h4', {}, 'ElevenLabs (TTS · STT · voice cloning · SFX · music)'), f(p.eleven, 'key', 'API key', 'password'), f(p.eleven, 'voice', 'Default voice id'),
    h('h4', {}, 'Video generation endpoint'), f(p.video, 'url', 'POST URL'), f(p.video, 'headers', 'Headers JSON, e.g. {"Authorization":"Bearer …"}'),
    h('h4', {}, 'VST3 plug-ins'), h('div', { class: 'tiny muted' }, 'VST3 hosting requires the native audio engine and is planned for the desktop build; the browser engine uses built-in Web Audio processors.'));
  const v = await modal('AI Studio · Settings', body, [{ label: 'Cancel', value: null }, { label: 'Save', primary: true, value: 'ok' }], { wide: true });
  if (v === 'ok') { store.set('providers', p); status = await providerStatus(); toast('AI settings saved', 'ok'); bus.emit('lib-tab', 'ai'); }
}
