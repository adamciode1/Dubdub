# DubDub handoff (written 2026-12-16)

State at handoff: everything below is committed on `main` and deployed to https://dubdub-flax.vercel.app.

## 1. What exists

| Area | Where | Status |
|---|---|---|
| Pack browser (GameBanana and the curated ChoicerVoicer.games list), one-click import into IndexedDB | `src/pages/Browse.tsx`, `src/lib/sources/*`, `src/lib/importer.ts` | Done, tested incl. iPhone emulation |
| Library: paste a GameBanana link or direct ZIP URL, drag-drop ZIPs | `src/pages/Library.tsx`, `App.tsx` (global drop) | Done |
| Studio: ADR record pass (pre-roll, 3 beeps, guide in ear, loop record), waveform compare, match score, auto-align, takes, rhythmo band, shortcuts | `src/pages/Studio.tsx`, `src/components/studio/*` | Done, 230 automated checks pass |
| Pro timeline: tracks per character, overlap lanes, slip/trim, audio-anchored volume keyframes, fades, pan, 7 FX, ducking, master, undo/redo, Align all | `src/components/studio/Timeline.tsx`, `src/lib/mixer.ts` | Done |
| Export: MP4/WebM/WAV, stems + cue sheet, session backup/restore | `src/lib/export.ts`, `WatchDialog.tsx` | Done |
| Multiplayer: P2P rooms, claim characters, take sync, synced premiere, reactions, Best Voice vote | `src/lib/party.ts`, `src/pages/Party.tsx` | Done, 2-browser test passes |
| Pack maker: video to GameBanana-format ZIP (Theora .ogv, Vorbis lines), auto line detection | `src/pages/Maker.tsx` | Done |
| Help/troubleshooting | `src/pages/Help.tsx` | Done |

## 2. Architecture in one screen

```
Browser (everything heavy runs here; nothing user-made is uploaded)
  sources/gamebanana.ts --/api/gb--> GameBanana apiv11 JSON (cached edge relay)
  importer.fetchPackZip  --/api/resolve--> final filecacheNN URL --> direct CORS download
                          (fallback: /api/proxy, allowlisted streaming)
  importer.importPackZip: fflate unzip -> packFormat.parsePack -> IndexedDB (lib/db.ts)
                          -> ffmpeg.wasm Theora->H.264 MP4 (keyframe every 12 frames)
  engine.ts   transport: AudioContext clock is master, <video> drift-corrected
  mixer.ts    planClips + scheduleMix (same graph for live AudioContext and OfflineAudioContext)
  recorder.ts AudioWorklet capture on the context clock (sample-accurate)
  takes.ts    makeTake (handles, auto-trim, score, level match), autoAlign, scoreTake
  party.ts    PeerJS: host = hub, peer id `dubdub-room-<code>`
Vercel Edge (api/): gb.ts (API relay), resolve.ts (redirect resolver), catalog.ts (curated index), proxy.ts
```

## 3. Invariants: break these and things go subtly wrong

1. **GameBanana networking.** API calls must go through `/api/gb` (`gbJson`). Cloudflare shows a bot challenge to Safari on direct API calls, which surfaces as "Load failed". File downloads must not go through Vercel: `/api/resolve` follows `gamebanana.com/dl/<id>`, because the middle hop `files.gamebanana.com` lacks CORS headers; the final `filecacheNN` URL has them. Images load fine directly.
2. **Pack format has variants.** Line metadata comes as `.ini` **or `.txt`** (about 2/3 of popular packs use `.txt`). Audio is `.ogg`/`.mp3`/`.wav`. Arrays may be invalid JSON (`[05.865]`, single quotes), handled by `looseArray`. Some lines have no audio (duration is estimated) and some have several timestamps (expanded into extra lines). `_pack_info.ini` may hold `preselected_dub_characters`. Run `tests/audit/parser-check.ts` after touching `packFormat.ts`.
3. **IDs are persisted.** Pack id = `gb-<GameBanana fileId>` or `zip-<sha1[0:16]>`. Line id = `${packId}:${fileOrderIndex}` (repeated uses add `.k`). `line.index` = position after sorting by start time. Projects, takes and multiplayer all depend on these, so don't change the scheme without a migration.
4. **Edit model** (`LineEdit`): a clip starts in the scene at `line.start + offset + trimIn` and plays buffer `[trimIn, duration - trimOut]`. **Envelope keyframe `t` is in take-buffer seconds**, not clip-relative, so trims never move automation. New takes carry a 0.5 s head handle (`offset = -head`, `trimIn ≈ head`).
5. **Preview equals export.** Both use `scheduleMix` + `masterChain` (limiter at -1 dB, knee 0). `renderMix` also peak-normalises to -0.3 dBFS, because the compressor has no lookahead. Don't add live-only or export-only processing.
6. **Record timing** (`engine.record`): capture window = line context time minus head + compensation, where compensation = `outputLatency + baseLatency + mic.inputLatency + user latencyMs`. Capture continues for the compensation window after playback stops. Verified to 0 ms with a graph loopback.
7. **Rendering performance.** `useEngine()` re-renders every frame; use it only in tiny components (Monitor, Playhead, TimeReadout, WaveCompare). Everything else uses `useEngineStatus()`.
8. **Zustand selectors** must not return new arrays or objects (React 19 + Zustand 5 loops forever). Select the raw slice and derive it with `useMemo`.
9. **ffmpeg.wasm** is the single-thread core from jsdelivr (no COOP/COEP needed). All jobs go through `runFF` (it queues them, since the FS is shared). The first use downloads about 30 MB.
10. **Party routing.** Use `openPack(id, line, false)` inside party flows so you don't navigate away. The premiere overlay is mounted globally in `App.tsx`.

## 4. Infra and config

- Vercel project `dubdub` (id `prj_GyDK7cGxxsk0AGBZPsTjBj6N8JTY`), team `team_jq8bO3p2sm0zmuo8fUPeGOUy`, linked to GitHub `adamciode1/Dubdub`. Pushes to `main` go to production. No `vercel.json` is needed: hash routing, and functions are auto-detected from `api/`.
- Optional env `VITE_ICE_SERVERS`: a JSON array of TURN servers for multiplayer on strict NATs. **Not set yet.** Without it, some school or work networks won't connect.
- No secrets anywhere. PeerJS uses its free public cloud broker.

## 5. Last test results (all green)

| Suite | Result |
|---|---|
| `audio-suite.mjs` on 6 packs (Family Guy, Woody & Buzz, Donkey & Shrek, Obsession, McLovin, SpongeBob) | 204/204: round-trip sync 0 ms; auto-align ±0 ms; gain, keyframes, fades, pan, FX levels; ducking -12 dB; live A/V drift < 7 ms; record capture 0 ms; MP4 export sync 0 ms |
| `studio-ui.mjs` (dev, SpongeBob and Obsession; prod, Woody & Buzz) | 26/26 each: navigation, record, nudge, undo/redo, match loudness, FX, lanes, slip, trim, keyframes add/delete, 60 fps playback, filter, export |
| `multiplayer.mjs` | Join, guest auto-import, roles, guest take reaches host about 5 s later, synced premiere, reactions |
| `pack-maker.mjs` | 3/3 lines detected, Theora .ogv output, round-trips into the Studio |
| `ios-browse.mjs` (prod, iPhone UA) | Both sources load, thumbnails show, import starts |

## 6. Running the tests

```bash
npm i -D playwright-core          # uses system Chrome; set CHROME=/path if needed
npx vite --port 4173 --strictPort --force &   # restart with --force before audio-suite
node tests/e2e/audio-suite.mjs    # PACKS=gbModId,... ONLY=roundtrip,align,clip,duck,live,record,export
node tests/e2e/studio-ui.mjs      # MOD=<gb mod id>, BASE=https://dubdub-flax.vercel.app for prod
node tests/e2e/multiplayer.mjs
node tests/e2e/pack-maker.mjs     # see the ffmpeg line at the top to make the clip
node tests/e2e/ios-browse.mjs
python3 tests/audit/pack-audit.py <dir>   # structural audit of unzipped packs (needs ffprobe)
npx tsx tests/audit/parser-check.ts <dir>
```

Screenshots go to `test-output/` (gitignored). Behind an HTTPS proxy, the scripts pass `HTTPS_PROXY` to Chrome automatically. Good test packs (GameBanana mod ids): 659152 (small, .ini), 698134 (.txt/.mp3), 706239 (WAV lines, loud), 696743 (same-character overlaps), 700641 (missing audio), 702819 (6 characters, many overlaps), 1766484-file / "You Are A Toy" (leading-zero timestamps).

## 7. Known gaps and risks (verify first)

1. **Never tested with a real microphone or real headphones.** All tests use Chrome's fake mic or a graph loopback. Bluetooth output latency is often under-reported by browsers (expect +150–250 ms of manual compensation).
2. **Real Safari, iOS and Android haven't been tested**, only Chrome with an iPhone user agent. Big packs (about 90 MB) are held fully in memory during import, so iOS Safari may reload the tab.
3. Multiplayer has no TURN server (see §4). The host is a single point of failure: if the host leaves, the room ends.
4. The JS bundle is 526 KB (166 KB gzip), with no code splitting.
5. No ESLint run in CI, no unit-test framework, no CI at all. Tests are manual scripts.
6. Copyright: packs are mostly copyrighted clips. We never host media (the browser pulls from GameBanana). Keep it that way.

## 8. Suggested backlog (highest value first)

1. **Time-stretch alignment** (VocAlign-style): warp a take to the original's rhythm, not just shift it. Approach: DTW on MFCC/envelope features of original vs take, then a WSOLA/phase-vocoder time-map in an AudioWorklet or offline, stored as a warp map on `LineEdit` and applied in `scheduleMix` via pre-rendered warped buffers.
2. **Streaming import for big packs**: write the download to IndexedDB/OPFS in chunks and unzip by streaming (fflate `Unzip` stream), to fix iOS memory.
3. Real-device QA pass (Safari macOS/iOS, Android Chrome, Bluetooth headphones), then tune the latency defaults.
4. Take comping (pick segments from several takes) plus a per-clip EQ/compressor.
5. Word-level timing for the rhythmo band (forced alignment, e.g. a small wasm model), replacing the current energy-based estimate.
6. Async 72-hour rooms (the reference has them; needs a backend such as Supabase Storage + Realtime) and a TURN server.
7. Code splitting (lazy-load Maker, Party, Timeline), PWA/offline, i18n (the references ship 9–11 languages).
