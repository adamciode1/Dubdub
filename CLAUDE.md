# DubDub: notes for Claude Code

Browser dubbing game (like choicervoicer.games / thechoicervoicer.app, plus more). **Read `HANDOFF.md` before making changes.** It has the architecture, the invariants that are easy to break, test results and the backlog.

- Live: https://dubdub-flax.vercel.app. Vercel project `dubdub` (team `adamelkramti-4107s-projects`) auto-deploys every push to `main`.
- Stack: Vite + React 19 + TS + Tailwind v4 + Zustand; IndexedDB storage; ffmpeg.wasm + Web Audio; PeerJS; Vercel Edge functions in `api/`.
- Dev: `npm install && npm run dev` (the `/api/*` edge functions run locally via a Vite middleware in `vite.config.ts`).
- Check before every commit: `npx tsc -b && npx vite build`.
- Tests: Playwright scripts in `tests/e2e/` (see HANDOFF §6). `cleanup-suite.mjs` and `flow-offline.mjs` need no network: run them after touching `src/lib/{bleed,dsp,backingVoice,mixer,engine,takes,party}.ts`. Run `voice-priority.mjs`, `voice-changer.mjs`, `dub-quality.mjs` after touching `voiceLevel/voiceChanger/takes/audio`; run `roles-filter.mjs` + `tests/audit/roles-exactness.ts` after touching `zipRange/packRoles/sources/roles`; run `archive-import.mjs` after touching `archive/importer/packRoles`. Run `tests/e2e/audio-suite.mjs` and `tests/e2e/studio-ui.mjs` after touching `src/lib/{mixer,engine,recorder,takes,audio,importer,packFormat}.ts` or the Studio.
- Restart the dev server with `--force` before running `audio-suite.mjs`. Hot reload serves duplicated module instances (`?t=` URLs), which silently breaks tests that import `/src/...` directly.

## Working with Adam (the owner)
- He wants an advisor, not an assistant. Lead with the uncomfortable truth or the flaw in the plan; tag claims [Certain] / [Likely] / [Guessing]. Skip warm-ups and phrases like "Great question" or "Absolutely".
- Plan big changes first (stack, system design, major features), then keep working without waiting for a go-ahead.
- For anything you can't do yourself, tell him exactly what to do, with a linked tutorial or doc.
