// Lasteast Cloud — AI endpoints for the online editor, powered by Netlify AI Gateway.
// Disabled by default so public visitors cannot spend the site owner's credits.
// Enable by setting the environment variable LC_CLOUD_AI=on (Netlify › Project configuration › Environment variables).
import Anthropic from '@anthropic-ai/sdk';
import OpenAI, { toFile } from 'openai';

const enabled = () => process.env.LC_CLOUD_AI === 'on';
const json = (o, status = 200) => Response.json(o, { status });
const CHAT_MODEL = () => process.env.LC_CHAT_MODEL || 'claude-sonnet-5-5';

export default async (req) => {
  const route = new URL(req.url).pathname.replace(/^\/api\/ai\/?/, '');
  if (route === 'health') return json({ ok: enabled() && !!(process.env.ANTHROPIC_BASE_URL || process.env.OPENAI_BASE_URL) });
  if (!enabled()) return json({ error: 'Lasteast Cloud AI is not enabled on this site' }, 403);
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  try {
    if (route === 'chat') {
      const { system, prompt, images = [] } = await req.json();
      if (!prompt || prompt.length > 60000 || images.length > 10) return json({ error: 'bad request' }, 400);
      const anthropic = new Anthropic();
      const msg = await anthropic.messages.create({
        model: CHAT_MODEL(), max_tokens: 4000, system,
        messages: [{ role: 'user', content: [...images.map((data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } })), { type: 'text', text: prompt }] }],
      });
      return json({ text: msg.content.map((c) => c.text || '').join('') });
    }
    const openai = new OpenAI();
    if (route === 'transcribe') {
      const fd = await req.formData();
      const file = fd.get('file');
      if (!file || file.size > 24 * 1024 * 1024) return json({ error: 'audio missing or larger than 24 MB — transcribe a shorter range' }, 400);
      const r = await openai.audio.transcriptions.create({
        file: await toFile(file, 'audio.wav'), model: process.env.LC_STT_MODEL || 'whisper-1',
        response_format: 'verbose_json', timestamp_granularities: ['word', 'segment'], language: fd.get('language') || undefined,
      });
      return json({ text: r.text, language: r.language, words: (r.words || []).map((w) => ({ w: w.word, s: w.start, e: w.end })), segments: (r.segments || []).map((s) => ({ s: s.start, e: s.end, text: s.text.trim() })) });
    }
    if (route === 'tts') {
      const { text, voice } = await req.json();
      if (!text || text.length > 4000) return json({ error: 'text required (max 4000 chars)' }, 400);
      const r = await openai.audio.speech.create({ model: process.env.LC_TTS_MODEL || 'gpt-4o-mini-tts', voice: voice || 'alloy', input: text, response_format: 'mp3' });
      return new Response(r.body, { headers: { 'content-type': 'audio/mpeg' } });
    }
    if (route === 'image') {
      const { prompt } = await req.json();
      if (!prompt || prompt.length > 4000) return json({ error: 'prompt required' }, 400);
      const r = await openai.images.generate({ model: process.env.LC_IMAGE_MODEL || 'gpt-image-1', prompt, size: '1536x1024' });
      const b = Buffer.from(r.data[0].b64_json, 'base64');
      return new Response(b, { headers: { 'content-type': 'image/png' } });
    }
    return json({ error: 'unknown route' }, 404);
  } catch (e) {
    return json({ error: String(e?.message || e) }, 500);
  }
};

export const config = { path: '/api/ai/*' };
