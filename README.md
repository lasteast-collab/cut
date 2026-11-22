<p align="center"><img src="web/img/logo512.png" width="140" alt="Lasteast Cut"></p>

# Lasteast Cut

Professional AI-powered video & audio editor — **online** at [lasteast-cut.netlify.app](https://lasteast-cut.netlify.app) and as a **desktop app** for Windows, macOS and Linux ([download](https://lasteast-cut.netlify.app/#download)).

## Features

- **Multitrack timeline** — unlimited video / overlay / text / audio tracks; split, trim, ripple delete & ripple trim, slip, slide, blade, magnetic snapping, markers, groups, clip & track lock, visibility, mute, solo, nested sequences, multicam (audio-synced angles, 1–9 to cut), proxies, freeze frame, speed, reverse, detach audio, copy/paste, full undo/redo.
- **Compositor** — WebGL2, premultiplied pipeline, transforms with on-canvas handles, crop, flip, blend modes, adjustment layers, keyframes on any numeric property with easing presets and a visual Bézier editor.
- **Color** — exposure, contrast, highlights/shadows/whites/blacks, gamma, temperature/tint, saturation/vibrance, lift·gamma·gain wheels, RGB curves, 8-band HSL, `.cube` LUT import **and export**, cinematic presets, before/after, waveform, RGB parade, vectorscope, histogram.
- **Effects** — gaussian/directional/motion blur, glow, lens distortion & correction, chromatic aberration, film grain, VHS, glitch, RGB split, noise, sharpen, vignette, pixelate, mosaic, chroma key, AI background removal/replacement, object removal, tracked face blur, stabilization.
- **Transitions** — dissolve, fade, dip to white, zoom, slide, push, wipe, blur, glitch, spin, whip pan, light leak, film burn, 3D flip, 3D cube, iris (duration, direction, intensity).
- **Text** — animated titles, lower thirds, typewriter, karaoke, gradient, stroke, shadow, background box, custom fonts, SRT/VTT import & export, subtitle editor, Hebrew/Arabic RTL with correct mixed bidi.
- **Audio studio** — mixer with meters, 5-band EQ, compressor, master limiter, reverb, echo, pan & stereo width, pitch shift with keep-pitch time-stretch, spectral noise reduction, voice isolation, vocal enhancement, LUFS normalization, auto-ducking, beat detection & beat-synced cuts, waveforms.
- **AI Studio** — on-device MediaPipe segmentation & face detection (background removal, face tracking, AI reframe), scene detection, silence removal, highlight detection, social clips, auto color; captions, speech-to-text, translation, TTS, voice cloning (consent required), editing suggestions, thumbnails, image / SFX / music / video generation through your configured providers (OpenAI-compatible, Anthropic, ElevenLabs, custom endpoint) or Lasteast Cloud.
- **Export** — frame-accurate WebCodecs encoding: MP4 (H.264 / HEVC / AV1), WebM (VP9), MOV, M4A, WAV, PNG stills, up to 4K.

## Repository layout

| Path | What |
|---|---|
| `web/` | Home page (`index.html`), the editor (`app.html`, plain ES modules, no build step), offline web-app worker |
| `netlify/functions/ai.mjs` | Lasteast Cloud AI endpoints (Netlify AI Gateway) |
| `desktop/` | Electron shell + electron-builder config |
| `.github/workflows/release.yml` | Builds Windows / macOS / Linux installers on every `v*` tag and publishes a GitHub Release |

## Run locally

```bash
npx http-server web -p 8080      # then open http://localhost:8080
```

## Desktop builds

```bash
cd desktop && npm install
npm start          # run the app
npm run dist       # build installers for the current OS into desktop/dist
```

Release: push a tag (`git tag v1.0.1 && git push --tags`) — GitHub Actions builds `Lasteast-Cut-Setup.exe`, `Lasteast-Cut-Portable.exe`, `Lasteast-Cut-mac.dmg/.zip`, `Lasteast-Cut-linux.AppImage/.deb` and attaches them to the release that the download page links to.

## Lasteast Cloud AI (optional)

The online version can run captions, TTS, Claude suggestions and image generation through Netlify AI Gateway with no API keys. It is **off by default** so visitors can't spend your Netlify credits. To enable it set `LC_CLOUD_AI=on` in Netlify › Project configuration › Environment variables (and consider rate-limiting `/api/ai/*`).

## Browser support

Chrome / Edge 113+ recommended (WebGL2 + WebCodecs). Containers the browser can't play directly (e.g. some MKV/MOV) are transcoded on import via WebCodecs. AVI, WMV, FLV, MXF, ProRes and DNxHD need a native FFmpeg decoder, which is planned for the desktop build, as is VST3 plug-in hosting.

© Lasteast
