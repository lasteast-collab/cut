// Lasteast Cut — audio studio: Web Audio graph (preview + offline export), DSP, analysis
import { S, bus, seq, val, srcTime, clamp, mediaIdFor, fps, seqDuration, commit, toast, setKey } from './core.js';
import { audioCtx } from './media.js';
import { E } from './engine.js';

// ---------------------------------------------------------------- DSP utilities
function fft(re, im, inv = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inv ? 2 : -2) * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
  if (inv) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
// spectral-gating noise reduction: noise profile = 10th percentile magnitude per bin
export function denoiseChannel(x, sr, amount = 0.7, isolate = false) {
  const N = 2048, H = N / 4, win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const frames = Math.max(1, Math.floor((x.length - N) / H) + 1);
  const mags = [];
  const step = Math.max(1, Math.floor(frames / 400));
  const re = new Float32Array(N), im = new Float32Array(N);
  for (let f = 0; f < frames; f += step) {
    re.fill(0); im.fill(0);
    for (let i = 0; i < N; i++) re[i] = (x[f * H + i] || 0) * win[i];
    fft(re, im);
    const m = new Float32Array(N / 2); for (let k = 0; k < N / 2; k++) m[k] = Math.hypot(re[k], im[k]); mags.push(m);
  }
  const noise = new Float32Array(N / 2);
  for (let k = 0; k < N / 2; k++) { const col = mags.map((m) => m[k]).sort((a, b) => a - b); noise[k] = col[Math.floor(col.length * 0.1)] || 0; }
  const out = new Float32Array(x.length), norm = new Float32Array(x.length);
  const lo = Math.floor((90 / sr) * N), hi = Math.floor((7800 / sr) * N);
  let prevGain = new Float32Array(N / 2).fill(1);
  for (let f = 0; f < frames; f++) {
    re.fill(0); im.fill(0);
    for (let i = 0; i < N; i++) re[i] = (x[f * H + i] || 0) * win[i];
    fft(re, im);
    for (let k = 0; k <= N / 2; k++) {
      const kk = Math.min(k, N / 2 - 1);
      const mag = Math.hypot(re[k], im[k]);
      let g = mag > 0 ? Math.max(0, 1 - (amount * 1.6 * noise[kk]) / mag) : 0;
      g = Math.max(g, 1 - amount); // floor
      if (isolate && (k < lo || k > hi)) g *= 0.08;
      g = 0.6 * g + 0.4 * prevGain[kk]; prevGain[kk] = g;
      re[k] *= g; im[k] *= g;
      if (k > 0 && k < N / 2) { re[N - k] = re[k]; im[N - k] = -im[k]; }
    }
    fft(re, im, true);
    for (let i = 0; i < N; i++) { const j = f * H + i; if (j < out.length) { out[j] += re[i] * win[i]; norm[j] += win[i] * win[i]; } }
  }
  for (let i = 0; i < out.length; i++) out[i] = norm[i] > 1e-3 ? out[i] / norm[i] : x[i] * (1 - amount);
  return out;
}
// WSOLA time stretch: factor = output length / input length
export function stretchChannel(x, factor) {
  if (Math.abs(factor - 1) < 1e-3) return x;
  const N = 1024, Ha = 256, Hs = Math.round(Ha * factor), tol = 128;
  const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const outLen = Math.ceil(x.length * factor) + N;
  const out = new Float32Array(outLen), norm = new Float32Array(outLen);
  let prev = 0, k = 0;
  for (let os = 0; os + N < outLen; os += Hs, k++) {
    const nominal = Math.round(k * Ha);
    if (nominal + N + tol >= x.length) break;
    let best = nominal;
    if (k > 0) {
      let bestC = -Infinity; const target = prev + Hs / factor;
      for (let d = -tol; d <= tol; d += 4) {
        const p = nominal + d; if (p < 0) continue;
        let c = 0; for (let i = 0; i < N / 2; i += 4) c += x[p + i] * (x[Math.round(target) + i] || 0);
        if (c > bestC) { bestC = c; best = p; }
      }
    }
    prev = best;
    for (let i = 0; i < N; i++) { out[os + i] += x[best + i] * win[i]; norm[os + i] += win[i]; }
  }
  const len = Math.round(x.length * factor);
  const r = new Float32Array(len);
  for (let i = 0; i < len; i++) r[i] = norm[i] > 1e-3 ? out[i] / norm[i] : 0;
  return r;
}

// processed clip buffer: slice [srcA,srcB] → denoise/isolate → reverse → stretch
const pcache = new Map();
export function clipBuffer(c, mediaId, offset = 0) {
  const buf = S.rt.buffers.get(mediaId);
  if (!buf) return null;
  const a = c.audio || {};
  const effPitch = (a.keepPitch === false ? c.speed : 1) * Math.pow(2, (a.pitch || 0) / 12);
  const factor = effPitch / c.speed;
  const handle = Math.min(2, (c.trans?.dur || 0) + 0.5);
  const srcA = Math.max(0, c.in + offset - handle * c.speed), srcB = Math.min(buf.duration, c.in + offset + c.dur * c.speed + handle * c.speed);
  const key = [mediaId, srcA.toFixed(3), srcB.toFixed(3), c.reverse, factor.toFixed(4), a.denoise || 0, !!a.isolate].join('|');
  if (pcache.has(key)) return pcache.get(key);
  const sr = buf.sampleRate, i0 = Math.floor(srcA * sr), i1 = Math.max(i0 + 1, Math.floor(srcB * sr));
  const chs = [];
  for (let ch = 0; ch < Math.min(2, buf.numberOfChannels); ch++) {
    let d = buf.getChannelData(ch).slice(i0, i1);
    if (a.denoise || a.isolate) d = denoiseChannel(d, sr, a.denoise || 0.5, !!a.isolate);
    if (c.reverse) d.reverse();
    if (Math.abs(factor - 1) > 1e-3) d = stretchChannel(d, factor);
    chs.push(d);
  }
  const out = audioCtx().createBuffer(chs.length, chs[0].length, sr);
  chs.forEach((d, i) => out.copyToChannel(d, i));
  const r = { buf: out, srcA, srcB, rate: effPitch, factor };
  pcache.set(key, r);
  if (pcache.size > 40) pcache.delete(pcache.keys().next().value);
  return r;
}

let irCache = new Map();
function impulse(ctx, secs) {
  const k = ctx.sampleRate + ':' + secs.toFixed(1);
  if (irCache.has(k)) return irCache.get(k);
  const len = Math.floor(ctx.sampleRate * secs), b = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6); }
  irCache.set(k, b);
  return b;
}
const FREQS = [80, 250, 1000, 4000, 12000];
function eq5(ctx, gains, input) {
  let node = input;
  FREQS.forEach((f, i) => {
    if (!gains[i]) return;
    const bq = ctx.createBiquadFilter();
    bq.type = i === 0 ? 'lowshelf' : i === 4 ? 'highshelf' : 'peaking'; bq.frequency.value = f; bq.Q.value = 0.9; bq.gain.value = gains[i];
    node.connect(bq); node = bq;
  });
  return node;
}
function widthNode(ctx, w, input) {
  if (Math.abs(w - 1) < 0.01) return input;
  const sp = ctx.createChannelSplitter(2), mg = ctx.createChannelMerger(2);
  const g = (v) => { const n = ctx.createGain(); n.gain.value = v; return n; };
  const a = (1 + w) / 2, b = (1 - w) / 2;
  input.connect(sp);
  const ll = g(a), rl = g(b), rr = g(a), lr = g(b);
  sp.connect(ll, 0); sp.connect(lr, 0); sp.connect(rr, 1); sp.connect(rl, 1);
  ll.connect(mg, 0, 0); rl.connect(mg, 0, 0); rr.connect(mg, 0, 1); lr.connect(mg, 0, 1);
  return mg;
}

// build the whole mix graph on ctx (AudioContext or OfflineAudioContext)
// starting timeline time t0, at context time `when`
export function buildGraph(ctx, t0, when, opts = {}) {
  const sq = opts.seq || seq();
  const nodes = [], meters = {};
  const master = ctx.createGain(); master.gain.value = S.project.settings.masterVolume ?? 1;
  let out = master;
  if (S.project.settings.limiter !== false) {
    const lim = ctx.createDynamicsCompressor(); lim.threshold.value = -1.5; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.08;
    master.connect(lim); out = lim;
  }
  const mAn = ctx.createAnalyser(); mAn.fftSize = 2048; out.connect(mAn); meters.master = mAn;
  out.connect(opts.dest || ctx.destination);
  const anySolo = sq.tracks.some((t) => t.solo);
  const add = (sqx, offsetT, prefix, parentGain, depth) => {
    for (const tr of sqx.tracks) {
      const tc = sqx.clips.filter((c) => c.trackId === tr.id);
      if (!tc.length) continue;
      const muted = tr.muted || (depth === 0 && anySolo && !tr.solo);
      if (muted) continue;
      const bus = ctx.createGain(); bus.gain.value = tr.volume ?? 1;
      const pan = ctx.createStereoPanner(); pan.pan.value = tr.pan || 0;
      bus.connect(pan);
      let tail = eq5(ctx, tr.eq || [], pan);
      if (tr.comp) { const cp = ctx.createDynamicsCompressor(); cp.threshold.value = -20; cp.ratio.value = 3; tail.connect(cp); tail = cp; }
      tail.connect(parentGain);
      if (depth === 0) { const an = ctx.createAnalyser(); an.fftSize = 1024; tail.connect(an); meters[tr.id] = an; }
      for (const c of tc) {
        const cEnd = c.start + c.dur;
        if (cEnd + offsetT <= t0 - 0.001 || (opts.end != null && c.start + offsetT >= opts.end)) continue;
        if (c.type === 'nested' && S.project.sequences[c.seqId] && depth < 3) {
          // nested: route its tracks through a clip gain, offset by clip start - in
          const g = ctx.createGain(); g.connect(bus);
          volumeAutomation(ctx, g.gain, c, t0 - offsetT, when);
          add(S.project.sequences[c.seqId], offsetT + c.start - c.in, prefix + c.id + '/', g, depth + 1);
          continue;
        }
        if (!(c.type === 'audio' || c.type === 'video' || c.type === 'multicam') || c.audioDetached) continue;
        const mid = mediaIdFor(c);
        if (!mid || !S.rt.buffers.has(mid)) continue;
        const angOff = c.type === 'multicam' ? c.angles[c.audioAngle ?? 0]?.offset || 0 : 0;
        const pb = clipBuffer(c, mid, angOff);
        if (!pb) continue;
        const src = ctx.createBufferSource(); src.buffer = pb.buf; src.playbackRate.value = pb.rate;
        // position inside processed buffer at timeline time T: (srcTime(T) - srcA) * factor (forward)
        const startT = Math.max(t0, c.start + offsetT);
        const local = startT - offsetT - c.start;
        let bufPos;
        if (c.reverse) bufPos = (pb.srcB - (c.in + angOff + (c.dur - local) * c.speed)) * pb.factor;
        else bufPos = (c.in + angOff + local * c.speed - pb.srcA) * pb.factor;
        const playDur = (cEnd + offsetT - startT);
        const g = ctx.createGain();
        src.connect(g);
        let tail2 = g;
        const a = c.audio || {};
        if (a.enhance) {
          const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 85;
          const pr = ctx.createBiquadFilter(); pr.type = 'peaking'; pr.frequency.value = 3200; pr.gain.value = 3.5; pr.Q.value = 0.8;
          const air = ctx.createBiquadFilter(); air.type = 'highshelf'; air.frequency.value = 9000; air.gain.value = 2;
          const mud = ctx.createBiquadFilter(); mud.type = 'peaking'; mud.frequency.value = 300; mud.gain.value = -3;
          const cp = ctx.createDynamicsCompressor(); cp.threshold.value = -22; cp.ratio.value = 3.5; cp.attack.value = 0.005; cp.release.value = 0.12;
          tail2.connect(hp); hp.connect(mud); mud.connect(pr); pr.connect(air); air.connect(cp); tail2 = cp;
        }
        tail2 = eq5(ctx, a.eq || [], tail2);
        if (a.comp) { const cp = ctx.createDynamicsCompressor(); cp.threshold.value = a.compThr ?? -24; cp.ratio.value = a.compRatio ?? 3; tail2.connect(cp); tail2 = cp; }
        const pn = ctx.createStereoPanner(); pn.pan.value = c.props.pan || 0; tail2.connect(pn); tail2 = pn;
        tail2 = widthNode(ctx, c.props.width ?? 1, tail2);
        tail2.connect(bus);
        if (a.reverb > 0) { const cv = ctx.createConvolver(); cv.buffer = impulse(ctx, a.reverbSize || 2); const wet = ctx.createGain(); wet.gain.value = a.reverb; tail2.connect(cv); cv.connect(wet); wet.connect(bus); }
        if (a.echo > 0) { const dl = ctx.createDelay(3); dl.delayTime.value = a.echoTime || 0.3; const fb = ctx.createGain(); fb.gain.value = a.echoFb ?? 0.35; const wet = ctx.createGain(); wet.gain.value = a.echo; tail2.connect(dl); dl.connect(fb); fb.connect(dl); dl.connect(wet); wet.connect(bus); }
        volumeAutomation(ctx, g.gain, c, startT - offsetT, when + (startT - t0), offsetT);
        const at = when + (startT - t0);
        try { src.start(at, Math.max(0, bufPos)); src.stop(at + playDur + 0.02); } catch (e) { console.warn(e); }
        nodes.push(src);
      }
    }
  };
  add(sq, 0, '', master, 0);
  return { nodes, meters, master, stop() { for (const n of nodes) try { n.stop(); n.disconnect(); } catch {} try { master.disconnect(); } catch {} } };
}
// volume keyframes + fades scheduled at 20ms resolution from clip-local time l0
function volumeAutomation(ctx, param, c, tStart, when) {
  const l0 = Math.max(0, tStart - c.start);
  const res = 0.02;
  const fin = c.props.fadeIn || 0, fout = c.props.fadeOut || 0;
  const animated = !!c.kf?.['props.volume']?.length;
  const v = (l) => {
    let g = animated ? val(c, 'props.volume', l) : c.props.volume ?? 1;
    if (fin > 0 && l < fin) g *= Math.pow(l / fin, 2);
    if (fout > 0 && l > c.dur - fout) g *= Math.pow(Math.max(0, (c.dur - l) / fout), 2);
    return Math.max(0, g);
  };
  param.setValueAtTime(v(l0), when);
  if (!animated && !fin && !fout) return;
  for (let l = l0 + res; l <= c.dur + 1e-6; l += res) param.linearRampToValueAtTime(v(l), when + (l - l0));
}

// ---------------------------------------------------------------- preview playback
let live = null;
export function audioStart(t0) {
  const ctx = audioCtx();
  if (ctx.state === 'suspended') ctx.resume();
  const when = ctx.currentTime + 0.06;
  try { live = buildGraph(ctx, t0, when, { end: S.outPoint ?? undefined }); } catch (e) { console.error(e); live = null; }
  return { ctx, c0: when };
}
export function audioStop() { live?.stop(); live = null; }
export const liveMeters = () => live?.meters || {};
E.hooks.audioStart = audioStart;
E.hooks.audioStop = audioStop;

const tmp = new Float32Array(2048);
export function meterLevel(an) {
  if (!an) return { rms: 0, peak: 0 };
  const n = an.fftSize; an.getFloatTimeDomainData(tmp.subarray(0, n));
  let s = 0, p = 0; for (let i = 0; i < n; i++) { const v = tmp[i]; s += v * v; if (Math.abs(v) > p) p = Math.abs(v); }
  return { rms: Math.sqrt(s / n), peak: p };
}

// ---------------------------------------------------------------- offline mixdown
export async function mixdown(t0, t1, sampleRate = 48000, sq) {
  const len = Math.ceil((t1 - t0) * sampleRate);
  const ctx = new OfflineAudioContext(2, Math.max(1, len), sampleRate);
  buildGraph(ctx, t0, 0, { seq: sq, end: t1 });
  return await ctx.startRendering();
}
export function wavBlob(buf) {
  const ch = buf.numberOfChannels, sr = buf.sampleRate, n = buf.length;
  const ab = new ArrayBuffer(44 + n * ch * 2), v = new DataView(ab);
  const ws = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  ws(0, 'RIFF'); v.setUint32(4, 36 + n * ch * 2, true); ws(8, 'WAVE'); ws(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true); ws(36, 'data'); v.setUint32(40, n * ch * 2, true);
  const d = [...Array(ch)].map((_, i) => buf.getChannelData(i));
  let o = 44; for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) { const s = clamp(d[c][i], -1, 1); v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2; }
  return new Blob([ab], { type: 'audio/wav' });
}

// ---------------------------------------------------------------- analysis
// ITU-R BS.1770 integrated loudness (K-weighting via offline biquads, 400ms gated blocks)
export async function loudness(buf) {
  const ctx = new OfflineAudioContext(buf.numberOfChannels, buf.length, buf.sampleRate);
  const s = ctx.createBufferSource(); s.buffer = buf;
  const f1 = ctx.createBiquadFilter(); f1.type = 'highshelf'; f1.frequency.value = 1681; f1.gain.value = 4; f1.Q.value = 0.71;
  const f2 = ctx.createBiquadFilter(); f2.type = 'highpass'; f2.frequency.value = 38; f2.Q.value = 0.5;
  s.connect(f1); f1.connect(f2); f2.connect(ctx.destination); s.start();
  const k = await ctx.startRendering();
  const bl = Math.floor(0.4 * k.sampleRate), hop = Math.floor(0.1 * k.sampleRate);
  const blocks = [];
  for (let i = 0; i + bl <= k.length; i += hop) {
    let z = 0; for (let c = 0; c < k.numberOfChannels; c++) { const d = k.getChannelData(c); let ss = 0; for (let j = i; j < i + bl; j++) ss += d[j] * d[j]; z += ss / bl; }
    blocks.push(z);
  }
  const L = (z) => -0.691 + 10 * Math.log10(z || 1e-12);
  const abs = blocks.filter((z) => L(z) > -70);
  if (!abs.length) return -70;
  const rel = L(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const g = abs.filter((z) => L(z) > rel);
  let peak = 0; for (let c = 0; c < buf.numberOfChannels; c++) for (const v of buf.getChannelData(c)) if (Math.abs(v) > peak) peak = Math.abs(v);
  return { lufs: L(g.reduce((a, b) => a + b, 0) / g.length), peak };
}
export async function normalizeClip(c, target = -14) {
  const mid = mediaIdFor(c), buf = S.rt.buffers.get(mid);
  if (!buf) return toast('No audio to analyze', 'warn');
  const sr = buf.sampleRate, a = Math.floor(c.in * sr), b = Math.min(buf.length, Math.floor((c.in + c.dur * c.speed) * sr));
  const seg = new AudioBuffer({ length: Math.max(1, b - a), numberOfChannels: buf.numberOfChannels, sampleRate: sr });
  for (let ch = 0; ch < buf.numberOfChannels; ch++) seg.copyToChannel(buf.getChannelData(ch).subarray(a, b), ch);
  const r = await loudness(seg);
  if (r === -70 || !r.lufs || r.lufs < -69) return toast('Clip is silent', 'warn');
  let gain = Math.pow(10, (target - r.lufs) / 20);
  if (r.peak * gain > 0.98) gain = 0.98 / r.peak; // true-peak safety
  c.props.volume = +clamp(gain, 0, 8).toFixed(3);
  c.audio.normalize = { target, measured: +r.lufs.toFixed(1) };
  commit('Normalize audio');
  toast(`Measured ${r.lufs.toFixed(1)} LUFS → gain ${(20 * Math.log10(gain)).toFixed(1)} dB (target ${target} LUFS)`, 'ok', 6000);
}

// RMS envelope (dB) of a media buffer between source times
export function envelope(mid, s0, s1, hop = 0.02) {
  const buf = S.rt.buffers.get(mid); if (!buf) return null;
  const sr = buf.sampleRate, n = Math.floor((s1 - s0) / hop), w = Math.floor(hop * sr);
  const d0 = buf.getChannelData(0), d1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : d0;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor((s0 + i * hop) * sr); let s = 0;
    for (let j = a; j < a + w && j < buf.length; j++) { const v = (d0[j] + d1[j]) / 2; s += v * v; }
    out[i] = 10 * Math.log10(s / w + 1e-12);
  }
  return out;
}
// find silent ranges (in timeline time) inside clip
export function detectSilence(c, thrDb = -40, minLen = 0.5, pad = 0.12) {
  const mid = mediaIdFor(c); const hop = 0.02;
  const env = envelope(mid, c.in, c.in + c.dur * c.speed, hop); if (!env) return [];
  const ranges = []; let st = -1;
  for (let i = 0; i <= env.length; i++) {
    const silent = i < env.length && env[i] < thrDb;
    if (silent && st < 0) st = i;
    if (!silent && st >= 0) { const a = st * hop, b = i * hop; if (b - a >= minLen) ranges.push([a + pad, b - pad]); st = -1; }
  }
  return ranges.filter(([a, b]) => b > a).map(([a, b]) => [c.start + a / c.speed, c.start + b / c.speed]);
}
// onset/beat detection: spectral flux + tempo via autocorrelation; returns beat times (media seconds)
export function detectBeats(mid, s0 = 0, s1) {
  const buf = S.rt.buffers.get(mid); if (!buf) return { beats: [], bpm: 0 };
  s1 = s1 ?? buf.duration;
  const sr = buf.sampleRate, N = 1024, H = 512;
  const d = buf.getChannelData(0), a = Math.floor(s0 * sr), b = Math.floor(s1 * sr);
  const re = new Float32Array(N), im = new Float32Array(N);
  let prev = new Float32Array(N / 2);
  const flux = [];
  for (let i = a; i + N < b; i += H) {
    for (let j = 0; j < N; j++) { re[j] = d[i + j] * (0.5 - 0.5 * Math.cos((2 * Math.PI * j) / N)); im[j] = 0; }
    fft(re, im);
    let f = 0; const cur = new Float32Array(N / 2);
    for (let k = 1; k < N / 2; k++) { cur[k] = Math.log1p(Math.hypot(re[k], im[k]) * 10); const df = cur[k] - prev[k]; if (df > 0) f += df; }
    prev = cur; flux.push(f);
  }
  const fr = sr / H;
  // adaptive threshold peak picking
  const on = [];
  for (let i = 3; i < flux.length - 3; i++) {
    let m = 0; for (let j = Math.max(0, i - 8); j < Math.min(flux.length, i + 8); j++) m += flux[j]; m /= 16;
    if (flux[i] > m * 1.35 + 0.5 && flux[i] >= flux[i - 1] && flux[i] >= flux[i + 1]) on.push(i);
  }
  // tempo via autocorrelation in 70-180 bpm
  let bestLag = 0, best = -1;
  for (let bpm = 70; bpm <= 180; bpm += 0.5) {
    const lag = (60 / bpm) * fr; let s = 0;
    for (let i = 0; i + lag < flux.length; i++) s += flux[i] * (flux[Math.round(i + lag)] || 0);
    if (s > best) { best = s; bestLag = lag; }
  }
  const bpm = bestLag ? (60 * fr) / bestLag : 0;
  // beat grid aligned to strongest onsets
  let phase = 0, bestP = -1;
  for (let p = 0; p < bestLag; p += 1) { let s = 0; for (let x = p; x < flux.length; x += bestLag) s += flux[Math.round(x)] || 0; if (s > bestP) { bestP = s; phase = p; } }
  const beats = [];
  for (let x = phase; x < flux.length; x += bestLag) beats.push(s0 + x / fr);
  return { beats, onsets: on.map((i) => s0 + i / fr), bpm: Math.round(bpm * 10) / 10 };
}
// auto-ducking: write volume keyframes on target-track clips wherever source tracks have speech
export function autoDuck(duckDb = -12, attack = 0.15, release = 0.4) {
  const sq = seq();
  const srcTracks = sq.tracks.filter((t) => t.duckSource), tgtTracks = sq.tracks.filter((t) => t.duckTarget);
  if (!srcTracks.length || !tgtTracks.length) return toast('Mark a Voice track (duck source) and a Music track (duck target) in the track header menu first', 'warn', 6000);
  const hop = 0.05, dur = seqDuration(); const n = Math.ceil(dur / hop);
  const active = new Uint8Array(n);
  for (const tr of srcTracks) for (const c of sq.clips.filter((x) => x.trackId === tr.id)) {
    const env = envelope(mediaIdFor(c), c.in, c.in + c.dur * c.speed, hop * c.speed); if (!env) continue;
    env.forEach((db, i) => { if (db > -38) { const k = Math.floor((c.start + i * hop) / hop); if (k < n) active[k] = 1; } });
  }
  // hold gaps < 0.4s
  for (let i = 0; i < n; i++) if (!active[i]) { let j = i; while (j < n && !active[j]) j++; if (j - i < 8 && i > 0 && j < n) for (let k = i; k < j; k++) active[k] = 2; i = j; }
  const duck = Math.pow(10, duckDb / 20);
  let count = 0;
  for (const tr of tgtTracks) for (const c of sq.clips.filter((x) => x.trackId === tr.id)) {
    const base = c.props.volume ?? 1;
    c.kf['props.volume'] = [];
    let state = null;
    for (let t = c.start; t < c.start + c.dur; t += hop) {
      const s = active[Math.floor(t / hop)] ? 1 : 0;
      if (s !== state) {
        const local = t - c.start;
        if (state !== null) setKey(c, 'props.volume', Math.max(0, local - (s ? attack : 0)), s ? base : base * duck);
        setKey(c, 'props.volume', local + (s ? 0 : release), s ? base * duck : base);
        state = s;
      }
    }
    if (!c.kf['props.volume'].length) delete c.kf['props.volume'];
    count++;
  }
  commit('Auto-duck');
  toast(`Ducked ${count} clip(s) by ${duckDb} dB under speech`, 'ok');
}
// audio cross-correlation offset (seconds) of media b relative to a
export function syncOffset(ma, mb, maxLag = 10) {
  const hop = 0.01;
  const A = envelope(ma, 0, Math.min(S.rt.buffers.get(ma)?.duration || 0, 120), hop), B = envelope(mb, 0, Math.min(S.rt.buffers.get(mb)?.duration || 0, 120), hop);
  if (!A || !B) return 0;
  const nz = (x) => { const m = x.reduce((a, b) => a + b, 0) / x.length; return x.map((v) => Math.max(0, v - m)); };
  const a = nz(A), b = nz(B);
  let best = 0, bestS = -Infinity; const L = Math.round(maxLag / hop);
  for (let lag = -L; lag <= L; lag++) { let s = 0; for (let i = 0; i < a.length; i++) { const j = i + lag; if (j >= 0 && j < b.length) s += a[i] * b[j]; } if (s > bestS) { bestS = s; best = lag; } }
  return best * hop;
}
