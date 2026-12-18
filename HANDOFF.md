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
| Take clean-up: scene-bleed removal (pre-roll-calibrated echo canceller), floor-relative speech detection + trim, soft gate | `src/lib/bleed.ts`, `src/lib/dsp.ts`, `engine.record`, `takes.makeTake` | Done 2026-12-17, synthetic tests only (§7) |
| Dialogue baked into a pack's backing track is cancelled (polarity-inverted original line at fitted lag/gain) | `src/lib/backingVoice.ts`, `scheduleMix` | Done 2026-12-17 |
| Party: one owner per line, take edits synced, "I'm finished" → auto premiere → downloads in the room | `src/lib/party.ts`, `src/pages/Party.tsx`, `src/components/ExportPanel.tsx` | Done 2026-12-17 |
| **Voice priority**: every take levelled at mix time against the music under it (≥ +14 dB over the ducked background, never below the original actor), extra music dip when needed, zero-latency dialogue chain | `src/lib/voiceLevel.ts`, `scheduleMix` | Branch `claude/voice-roles-mix`, untested by humans |
| **Simple studio (default)**: Record → take plays back → Keep & next / Retake; pro panels behind a "Pro tools" switch | `src/pages/Studio.tsx` | Branch |
| **Auto-align on by default**, robust to plosives (log-energy envelope correlation, confidence ≥ 0.3) | `src/lib/audio.ts` `bestLag`, `src/lib/takes.ts` | Branch |
| **Character voices**: pitch + formant (vocal-tract size) shifted independently, rough, tremble, breath; 14 presets; per character; travels with takes in rooms | `src/lib/voiceChanger.ts`, `VoicePanel.tsx` | Branch |
| **Roles filter** (1, 2, 3, 4, more than 4) in the pack browser, exact: prebuilt index of every GameBanana dub pack + live `/api/roles` for newer/failed packs; daily GitHub Action refresh | `scripts/build-roles-index.ts` (+ `archive-roles.ts` for RAR/7z), `data/roles-index.json` (full) → `public/roles-index.json` (compact client copy), `src/lib/{zipRange,packRoles}.ts`, `src/lib/sources/roles.ts`, `api/roles.ts`, `.github/workflows/roles-index.yml` | Branch |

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
10. **Record pass = two renders of one mix.** `engine.record` plays `opts` live and renders the *same* `opts` (+ beeps) offline as the bleed reference. Anything that changes what the speakers play must go through `MixOptions`, or the reference stops matching and bleed removal degrades. The actor must be silent during the pre-roll (it is the calibration window); `calibEnd` = line start − 0.3 s.
11. **Party edits travel with takes.** A take message carries the owner's `LineEdit` subset (`SHARED_EDIT` in `party.ts`); later edits to owned lines are debounced and sent as `edit` messages. Receivers never overwrite lines they own. Line ownership is `lineOwners()`: the player holding the *first* claimed character of the line. Don't go back to "any character matches", because then two players record the same line and the last take wins.
12. **Choke.** `planClips` cuts a take's tail where the same character's next clip starts (unless the pack's own lines overlap there). The timeline reads `ClipPlan.choked` to draw the cut, so keep the two in sync.
14. **The take chain must add zero latency.** No `DynamicsCompressor` (Chrome: fixed ~6–7 ms lookahead) and no `WaveShaper.oversample` ≠ 'none' (adds ~192 samples) anywhere a single source passes through. `voice-priority.mjs` checks 0 ms, so does `/tmp`-style IR testing: send a click through a node chain and find the output peak.
15. **Master limiter delay is compensated.** `limiterDelay(sr)` (measured once per rate) is removed from `renderMix` output, added to the video delay in `engine.play`, and added to record compensation. Change `masterChain` → re-check `audio-suite` record + export.
16. **Voice priority lives in `scheduleMix`** (`planVoiceLevels`), so preview = export. `LineEdit.gainDb` is the user's offset on top. Projects created before voice priority are migrated in `openPack` (old auto gains reset to 0, `voiceLevel: 'auto'`).
17. **`LineEdit.voice` is what the mixer uses.** `project.characterVoices` is only the default copied onto a character's lines (`setCharacterVoice`) and onto new takes. `voice` is in `SHARED_EDIT`, so rooms hear each player's voices. Voice rendering happens before levelling.
18. **Role count = what the Studio shows**: distinct `characters` of the importer's parsed lines (+1 "Other" if some lines have none). `packRoles.ts` reuses `normalizeEntries/parsePack`; never fork that logic. Index rows with `e` set (scan failed) are resolved live by `refreshLive()`. Rows with `u` set are files the importer can't open (`unavailable`/`not-zip` = the CDN sent HTML or junk, `no-archive` = the mod has no .zip/.rar/.7z): `ln: 0`, never shown in a role bucket.
20. **RAR / 7z / LZMA-zip packs** (~12% of GameBanana dub packs: 904 RAR + 142 7z in Dec 2026) import through `src/lib/archive.ts` → `7z-wasm` (lazy-loaded, ~670 KB gzipped wasm, MEMFS, so the whole archive is held twice in memory: very large packs may fail on phones). ZIPs still go through fflate. The indexer can't range-read these, so `scripts/archive-roles.ts` downloads them whole (resuming dropped connections with Range) and extracts only .ini/.txt; such rows get `k: 1`. Parse `7zz l -slt` with `-bd` and an unanchored regex: without it, a progress fragment glued to the first `Path = ` line silently dropped each archive's first file. `api/roles` (edge) can't do that: a *new* RAR/7z pack stays "unresolved" until the next daily index run.
21. **GameBanana listing drops packs.** Offset pagination under any one sort skips ~1% of the category (Newest lost 56 of 8,954). The indexer takes the union of 4 sorts until a round adds nothing; `refreshLive` walks Newest + LatestModified. `roles-filter.mjs` checks the table against its own 4-sort listing.
19. **Party routing.** Use `openPack(id, line, false)` inside party flows so you don't navigate away. The premiere overlay is mounted globally in `App.tsx`.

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
| `cleanup-suite.mjs` (offline, 2026-12-17) | 31/31: bleed −24…−26 dB after the line and +15…20 dB voice/bleed in the line on 3 simulated speaker paths (140/310/90 ms, nonlinear), delay found ±0 ms, headphones untouched; VAD; gate; Maker detection 6/6 lines, ±80 ms edges, 2 voices by pitch; backing-voice cancel −70 dB (preview and 48 kHz export); choke; quiet window −23 dB; party ownership |
| `flow-offline.mjs` (offline, 2026-12-17) | 10/10: synthetic pack import, record via the Studio button, timeline, WAV export, one-player "I'm finished" → auto premiere → voting → download panel |

| `voice-priority.mjs` (branch, 4 packs) | All pass: lines under +10 dB over music 9/26, 18/21, 15/21 → 0/0/0; median +18…29 dB; user −6 dB offset → −5.6…6.1 dB; 0 ms added delay; no clipping |
| `dub-quality.mjs` (branch, 4 packs, 94 simulated casual takes) | Reference-style vs DubDub defaults: sync median 270 → 0 ms, lines > 100 ms off 98 % → 1 %, lines < +10 dB over music 34 % → 0 % |
| `voice-changer.mjs` (branch) | 13 presets: timing ±0 ms, pitch error ≤ 0.15 st, formant direction correct, level ±0 dB, 23–29× real time; applied in the mix at +4.2 st (want +5, real speech) |
| `studio-ui.mjs` (branch) | 34/34 incl. Simple flow, voices, Pro tools |
| `audio-suite.mjs` (branch, 6 packs, voice priority off) | 204/204 after fixing two test assumptions (duck default, keyframe position) |
| `cleanup-suite` 31/31, `flow-offline` 10/10, `studio-ui` 34/34 (branch, 2026-12-18) | pass (flow-offline now turns auto-align off: the fake mic is a periodic beep and alignment moved the take) |
| `roles-filter.mjs` (branch, 2026-12-18) | All pass: 8,964 packs listed by GameBanana (4-sort union) = 8,861 dub packs, every one in exactly one bucket (1: 1,157, 2: 2,218, 3: 1,567, 4: 1,009, >4: 2,910), 0 missed, 0 wrong, 0 duplicates; 96 not dub packs, 6 unimportable, 1 unresolved (a RAR uploaded after the last index run); UI chips + badges; curated list (655 picks) 0 missed / 0 wrong |
| `archive-import.mjs` (branch) | 6/6: RAR, 7z, LZMA zip, RAR named .zip, first-entry regression, ZIP control; line + role counts equal the index |
| `tests/audit/roles-exactness.ts` (SAMPLE=12) | 39/39 packs: full download + importer parse = index |

Not re-run on 2026-12-17 (the sandbox couldn't reach GameBanana or the PeerJS broker): `audio-suite`, `studio-ui`, `multiplayer`, `pack-maker`. `audio-suite` was adapted (record checks pass `quietOthers:false, removeBleed:false`, round-trips pass `cleanUp:false`, the duck check zeroes the new default first). **Run them first next session.**

## 6. Running the tests

```bash
npm i -D playwright-core          # uses system Chrome; set CHROME=/path if needed
npx vite --port 4173 --strictPort --force &   # restart with --force before audio-suite
node tests/e2e/audio-suite.mjs    # PACKS=gbModId,... ONLY=roundtrip,align,clip,duck,live,record,export
node tests/e2e/studio-ui.mjs      # MOD=<gb mod id>, BASE=https://dubdub-flax.vercel.app for prod
node tests/e2e/multiplayer.mjs
node tests/e2e/pack-maker.mjs     # see the ffmpeg line at the top to make the clip
node tests/e2e/ios-browse.mjs
node tests/e2e/cleanup-suite.mjs  # offline DSP + mixer + party-ownership checks
node tests/e2e/flow-offline.mjs   # offline UI flow with a synthetic pack
python3 tests/audit/pack-audit.py <dir>   # structural audit of unzipped packs (needs ffprobe)
npx tsx tests/audit/parser-check.ts <dir>
```

Screenshots go to `test-output/` (gitignored). Behind an HTTPS proxy, the scripts pass `HTTPS_PROXY` to Chrome automatically. Good test packs (GameBanana mod ids): 659152 (small, .ini), 698134 (.txt/.mp3), 706239 (WAV lines, loud), 696743 (same-character overlaps), 700641 (missing audio), 702819 (6 characters, many overlaps), 1766484-file / "You Are A Toy" (leading-zero timestamps).

## 7. Known gaps and risks (verify first)

0. **Bleed removal is only proven on simulated rooms.** Verify on a real laptop on speakers and a phone: record a line with a loud scene, solo the take, and check the scene is gone and the voice isn't watery. Knobs are in `bleed.ts`: `L` (filter length), `mu`, residual over-subtraction `2` and floor `gMin`. It runs on the main thread (~0.5 s per 7.5 s of capture on desktop), so it may stutter on phones; move it to a Worker if it does. New projects duck the backing 6 dB under takes (was 0).
1. **Never tested with a real microphone or real headphones.** All tests use Chrome's fake mic or a graph loopback. Bluetooth output latency is often under-reported by browsers (expect +150–250 ms of manual compensation).
2a. **RAR/7z import holds the archive twice in memory** (bytes + 7-Zip's MEMFS), plus the unpacked files. A 1 GB "FULL movie" pack will likely crash a phone tab. Fix with WORKERFS in a Worker (7-Zip reads the Blob directly).
2b. **Not dub packs (96)** are real but in other formats: nested .zip inside the .zip, `pack.json`/`project.json` packs from other apps, raw recordings. Supporting nested zips is cheap; the JSON formats would need their own parser.
2. **Real Safari, iOS and Android haven't been tested**, only Chrome with an iPhone user agent. Big packs (about 90 MB) are held fully in memory during import, so iOS Safari may reload the tab.
3. Multiplayer has no TURN server (see §4). The host is a single point of failure: if the host leaves, the room ends.
4. The JS bundle is 526 KB (166 KB gzip), with no code splitting.
5. No ESLint run in CI, no unit-test framework, no CI at all. Tests are manual scripts.
6. Copyright: packs are mostly copyrighted clips. We never host media (the browser pulls from GameBanana). Keep it that way.

## 8. Suggested backlog (highest value first)

0. Real-device check of bleed removal (§7.0), then a "Test my setup" button: play noise, measure the echo path and latency once, and store the latency so `latencyMs` is set automatically.
1. **Time-stretch alignment** (VocAlign-style): warp a take to the original's rhythm, not just shift it. Approach: DTW on MFCC/envelope features of original vs take, then a WSOLA/phase-vocoder time-map in an AudioWorklet or offline, stored as a warp map on `LineEdit` and applied in `scheduleMix` via pre-rendered warped buffers.
2. **Streaming import for big packs**: write the download to IndexedDB/OPFS in chunks and unzip by streaming (fflate `Unzip` stream), to fix iOS memory.
3. Real-device QA pass (Safari macOS/iOS, Android Chrome, Bluetooth headphones), then tune the latency defaults.
4. Take comping (pick segments from several takes) plus a per-clip EQ/compressor.
5. Word-level timing for the rhythmo band (forced alignment, e.g. a small wasm model), replacing the current energy-based estimate.
6. Async 72-hour rooms (the reference has them; needs a backend such as Supabase Storage + Realtime) and a TURN server.
7. Code splitting (lazy-load Maker, Party, Timeline), PWA/offline, i18n (the references ship 9–11 languages).
