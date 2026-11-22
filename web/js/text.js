// Lasteast Cut — typography renderer (Unicode, RTL/LTR bidi, animations), SRT I/O
import { val, clamp } from './core.js';

const RTL_RE = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const STRONG_RE = /[A-Za-zÀ-ɏͰ-ϿЀ-ӿ֐-ࣿיִ-﷿ﹰ-﻿぀-ヿ一-鿿가-힯]/;
const CURSIVE_RE = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿܀-ݏ]/;
export function baseDir(str, pref = 'auto') {
  if (pref === 'rtl' || pref === 'ltr') return pref;
  const m = str.match(STRONG_RE);
  return m && RTL_RE.test(m[0]) ? 'rtl' : 'ltr';
}
const seg = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
export const graphemes = (s) => (seg ? [...seg.segment(s)].map((x) => x.segment) : [...s]);

const cache = new Map();
const canvasPool = [];
// render text clip at clip-local time -> canvas
export function renderText(clip, local) {
  const T = clip.text;
  const size = val(clip, 'text.size', local);
  const color = val(clip, 'text.color', local);
  const ls = val(clip, 'text.letterSpacing', local);
  const a = clip.anim || {};
  let reveal = 1, karaoke = -1;
  const inD = Math.min(a.inDur || 0.5, clip.dur), outD = Math.min(a.outDur || 0.5, clip.dur);
  if (a.in === 'typewriter') reveal = clamp(local / Math.max(0.05, inD), 0, 1);
  if (a.in === 'karaoke') karaoke = clamp(local / Math.max(0.05, clip.dur * 0.95), 0, 1);
  if (a.out === 'typewriter' && local > clip.dur - outD) reveal = Math.min(reveal, clamp((clip.dur - local) / outD, 0, 1));
  const key = JSON.stringify([T, size, color, ls, Math.round(reveal * 400), Math.round(karaoke * 600)]);
  const hit = cache.get(clip.id);
  if (hit && hit.key === key) return hit.canvas;

  const dir = baseDir(T.content, T.dir);
  const cursive = CURSIVE_RE.test(T.content);
  const font = `${T.italic ? 'italic ' : ''}${T.weight} ${size}px "${T.font}", "Noto Sans", "Noto Sans Arabic", "Noto Sans Hebrew", system-ui, sans-serif`;
  const c = hit?.canvas || canvasPool.pop() || document.createElement('canvas');
  const ctx = c.getContext('2d');
  ctx.font = font;
  ctx.direction = dir;
  // Letter spacing breaks joining in cursive scripts (Arabic) — typographically correct to skip it there
  try { ctx.letterSpacing = cursive ? '0px' : `${ls}px`; } catch {}
  // wrap lines
  const maxW = T.boxWidth || 1600;
  const lines = [];
  for (const para of T.content.split('\n')) {
    const words = para.split(/(\s+)/);
    let line = '';
    for (const w of words) {
      const test = line + w;
      if (line && ctx.measureText(test).width > maxW && w.trim()) { lines.push(line.trimEnd()); line = w.trimStart(); }
      else line = test;
    }
    lines.push(line);
  }
  // reveal (typewriter) by graphemes in logical order — works with bidi since the browser reorders for display
  let shown = lines;
  if (reveal < 1) {
    const total = lines.reduce((s, l) => s + graphemes(l).length, 0);
    let left = Math.floor(total * reveal);
    shown = lines.map((l) => { const g = graphemes(l); const take = Math.min(g.length, left); left -= take; return g.slice(0, take).join(''); });
  }
  const lh = size * (T.lineHeight || 1.2);
  const widths = lines.map((l) => ctx.measureText(l).width);
  const textW = Math.max(1, ...widths);
  const pad = (T.bg ? T.bgPad : 0) + (T.stroke ? T.strokeWidth : 0) + (T.shadow ? T.shadowBlur + Math.max(Math.abs(T.shadowX), Math.abs(T.shadowY)) : 0) + 4;
  const W = Math.ceil(textW + pad * 2), H = Math.ceil(lh * lines.length + pad * 2);
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; } else ctx.clearRect(0, 0, W, H);
  ctx.font = font; ctx.direction = dir; try { ctx.letterSpacing = cursive ? '0px' : `${ls}px`; } catch {}
  ctx.textBaseline = 'middle';
  if (T.bg) {
    ctx.fillStyle = T.bgColor;
    const bp = T.bgPad, r = T.bgRadius;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(pad - bp, pad - bp, textW + bp * 2, lh * lines.length + bp * 2, r) : ctx.rect(pad - bp, pad - bp, textW + bp * 2, lh * lines.length + bp * 2);
    ctx.fill();
  }
  const align = T.align || 'center';
  const xFor = (w) => (align === 'center' ? pad + (textW - w) / 2 : align === 'right' || (align === 'start' && dir === 'rtl') ? pad + textW - w : pad);
  let fill = color;
  if (T.gradient) {
    const ang = (T.gradAngle * Math.PI) / 180, cx = W / 2, cy = H / 2, r = Math.max(W, H) / 2;
    const g = ctx.createLinearGradient(cx - Math.cos(ang) * r, cy - Math.sin(ang) * r, cx + Math.cos(ang) * r, cy + Math.sin(ang) * r);
    g.addColorStop(0, T.grad1); g.addColorStop(1, T.grad2);
    fill = g;
  }
  // karaoke: progress distributed over characters; highlight sweeps from the line's start side
  const totalChars = lines.reduce((s, l) => s + l.length, 0) || 1;
  let consumed = 0;
  shown.forEach((ln, i) => {
    const fullW = widths[i];
    // left edge of full line; draw with textAlign=left at that x (browser handles bidi inside)
    const x0 = xFor(fullW), y = pad + lh * (i + 0.5);
    ctx.textAlign = 'left';
    const drawAt = (txt) => {
      // for rtl lines rendered with direction=rtl and textAlign left, the run starts at x0
      if (T.shadow) { ctx.save(); ctx.shadowColor = T.shadowColor; ctx.shadowBlur = T.shadowBlur; ctx.shadowOffsetX = T.shadowX; ctx.shadowOffsetY = T.shadowY; ctx.fillStyle = typeof fill === 'string' ? fill : '#fff'; ctx.fillText(txt, x0, y); ctx.restore(); }
      if (T.stroke) { ctx.lineJoin = 'round'; ctx.strokeStyle = T.strokeColor; ctx.lineWidth = T.strokeWidth * 2; ctx.strokeText(txt, x0, y); }
      ctx.fillStyle = fill; ctx.fillText(txt, x0, y);
    };
    // when typewriter-reveal is partial in RTL, align partial text to the line's start edge
    if (ln !== lines[i] && dir === 'rtl') {
      const w = ctx.measureText(ln).width;
      ctx.save(); ctx.translate(fullW - w, 0); drawAt(ln); ctx.restore();
    } else drawAt(ln);
    if (karaoke >= 0) {
      const lineFrac = clamp((karaoke * totalChars - consumed) / Math.max(1, lines[i].length), 0, 1);
      consumed += lines[i].length;
      if (lineFrac > 0) {
        ctx.save();
        ctx.beginPath();
        const hw = fullW * lineFrac;
        if (dir === 'rtl') ctx.rect(x0 + fullW - hw, y - lh / 2, hw, lh); else ctx.rect(x0, y - lh / 2, hw, lh);
        ctx.clip();
        ctx.fillStyle = T.karaokeColor; ctx.fillText(ln, x0, y);
        ctx.restore();
      }
    }
  });
  cache.set(clip.id, { key, canvas: c });
  return c;
}
export function dropTextCache(id) { const e = cache.get(id); if (e) { canvasPool.push(e.canvas); cache.delete(id); } }

// generic in/out animation transforms for any visual clip
export function animTransform(clip, local) {
  const a = clip.anim || {};
  const r = { dx: 0, dy: 0, ds: 1, dr: 0, op: 1, blur: 0 };
  const apply = (kind, p, out) => {
    const q = 1 - p; // amount remaining
    const e = 1 - Math.pow(1 - p, 3);
    switch (kind) {
      case 'fade': r.op *= p; break;
      case 'zoomIn': r.ds *= 0.6 + 0.4 * e; r.op *= p; break;
      case 'zoomOut': r.ds *= 1 + 0.5 * (1 - e); r.op *= p; break;
      case 'slideL': r.dx += -400 * (1 - e) * (out ? -1 : 1); r.op *= p; break;
      case 'slideR': r.dx += 400 * (1 - e) * (out ? -1 : 1); r.op *= p; break;
      case 'slideUp': r.dy += 200 * (1 - e) * (out ? -1 : 1); r.op *= p; break;
      case 'slideDown': r.dy += -200 * (1 - e) * (out ? -1 : 1); r.op *= p; break;
      case 'pop': { const s = p < 1 ? 1 + Math.sin(p * Math.PI) * 0.15 * (1 - p) : 1; r.ds *= (0.3 + 0.7 * e) * s; r.op *= Math.min(1, p * 2); break; }
      case 'spin': r.dr += (1 - e) * Math.PI * (out ? 1 : -1); r.ds *= 0.5 + 0.5 * e; r.op *= p; break;
      case 'blur': r.blur = Math.max(r.blur, q * 30); r.op *= p; break;
      case 'bounce': { const b = 1 - Math.abs(Math.cos(p * Math.PI * 2.5)) * (1 - p); r.dy += -120 * (1 - b); r.op *= Math.min(1, p * 3); break; }
      default: break;
    }
  };
  const inD = Math.min(a.inDur || 0.5, clip.dur / 2), outD = Math.min(a.outDur || 0.5, clip.dur / 2);
  if (a.in && a.in !== 'none' && local < inD) apply(a.in, clamp(local / inD, 0, 1), false);
  if (a.out && a.out !== 'none' && local > clip.dur - outD) apply(a.out, clamp((clip.dur - local) / outD, 0, 1), true);
  return r;
}

// ---------- SRT ----------
const tc = (s) => { const m = s.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, '0').slice(0, 3) / 1000 : 0; };
export function parseSRT(txt) {
  const cues = [];
  for (const block of txt.replace(/\r/g, '').replace(/^WEBVTT.*\n/, '').split(/\n{2,}/)) {
    const lines = block.trim().split('\n');
    const ti = lines.findIndex((l) => l.includes('-->'));
    if (ti < 0) continue;
    const [a, b] = lines[ti].split('-->');
    const text = lines.slice(ti + 1).join('\n').replace(/<[^>]+>/g, '').trim();
    if (text) cues.push({ start: tc(a), end: tc(b.split(' ').filter(Boolean)[0]), text });
  }
  return cues;
}
const fmt = (t) => { const ms = Math.round(t * 1000); const p = (n, l = 2) => String(n).padStart(l, '0'); return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`; };
export function toSRT(cues) {
  return cues.map((c, i) => `${i + 1}\n${fmt(c.start)} --> ${fmt(c.end)}\n${c.text}\n`).join('\n');
}
