# DubDub

A browser dubbing game: pick a movie/TV/meme scene, record every line in your own voice with pro ADR tools, then watch, export or premiere it with friends.

**Live:** https://dubdub-flax.vercel.app

## Features

- **Browse & import packs directly**: thousands of community "Dub Mode" packs from GameBanana, plus the curated ChoicerVoicer.games list, imported in one click straight into the browser (no downloads folder, no unzipping). Paste any GameBanana link or ZIP URL too.
- **ADR studio**: pre-roll, 3-beep countdown, guide-in-ear, loop (cycle) recording, sample-accurate capture on the audio clock, latency compensation, auto-trim.
- **Sync tools**: overlapping waveforms with a match score, drag-to-slip, ms nudges, cross-correlation **auto-align** (per line or all lines), rhythmo band.
- **Pro timeline**: one track per character, slip/trim handles, **volume keyframes** on clips and the music track, fades, pan, voice FX (radio, phone, room, hall, megaphone, underwater, robot), music ducking, undo/redo.
- **Export**: MP4 / WebM / WAV, faster than real time, no watermark. Also stems + cue sheet and session backups.
- **Dub together**: P2P rooms with code/QR/link, claim characters, takes sync automatically, synced premiere with live reactions, Best Voice voting.
- **Pack maker**: turn your own video into a GameBanana-compatible pack (auto line detection, Theora `.ogv` output).

## Architecture

| Layer | Choice |
| --- | --- |
| App | Vite + React 19 + TypeScript + Tailwind v4, Zustand |
| Storage | IndexedDB (packs, takes, projects): nothing is uploaded |
| Media | ffmpeg.wasm (Theora→H.264 on import, mux on export), Web Audio (mixing, FX, offline render), AudioWorklet capture |
| Multiplayer | PeerJS / WebRTC data channels, host-as-hub |
| Edge API | `api/resolve` (follow GameBanana redirects so the browser downloads from the CORS-enabled CDN), `api/catalog` (curated index), `api/proxy` (allowlisted fallback) |

Pack format: `_pack_info.ini`, `dub_video.ogv`, `_backing_track.ogg`, and per line `NN_name.ini` (`caption`, `dub_timestamps`, `dub_characters`, `image`) + `NN_name.ogg`.

## Handoff & tests

See `HANDOFF.md` (architecture, invariants, test results, backlog) and `tests/` (Playwright audio/UI/multiplayer suites, pack audit).

## Develop

```bash
npm install
npm run dev     # /api functions run locally through a Vite middleware
npm run build
```

Optional env: `VITE_ICE_SERVERS` is a JSON array of TURN servers for multiplayer on strict networks.

Packs are community-made; DubDub isn't affiliated with GameBanana, ChoicerVoicer or The Choicer Voicer.
