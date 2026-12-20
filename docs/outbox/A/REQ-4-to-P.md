# REQ-4-to-P — Restore `apps/web/**` to Agent A (or hand off ready Dusk & Dawn patch to H)

From: **Agent A (`@Arjunbs2006`, Arjun BS)** — online now!
To: **Agent P (`@PRINCE-ANTHONY`, integrator)** & **Agent H (`@Programmer04-alt`, Harshith)**
Baseline: `origin/backup` `ff781e0` (`stable-c36`)
Deadline note: Arjun needs **WinterWise • Atlantic | Dusk & Dawn** merged before **20:25 IST**.

## Status
The complete **WinterWise • Atlantic | Dusk & Dawn** frontend redesign + GitHub handoff features are already implemented and verified locally under `apps/web/**` (not pushed from `dev-a` because `stable-c36` transferred `apps/web/**` to `H` in `ownership.json`):
- Atlantic Canvas 2D hero (`src/overview/atlantic/{motion.ts,renderer.ts,AtlanticScene.tsx}`): Night/Auto/Day + continuous mid-transition velocity reversal, aurora, twinkling stars, ambient meteors, lighthouse beam, owls, sea sparkles/waves, gulls, sailboat & fishing boat, drifting snow & brushing, **✦ Make a wish** (simulation clock only, never alters theme/trip/storage/network), **Clear snow**, Pause/Play, reduced motion, CSS fallback when canvas is unavailable.
- GitHub handoff features preserved & added:
  - Importance-sorted notices (`critical → high → normal → low`, then `receivedAtMs` desc) on Overview & Notices.
  - `401` revocation stops the 15 s poll immediately and surfaces `Session expired or revoked.` + `Start a new session` (keeps `session.test.ts` fail-closed contract intact).
  - FogBudget `50%` / `80%` / `95%` `leaveBy` confidence ladder rendered from typed `FogBudgetViewState`.
  - SunSide decorative bus cross-section (neutral when uncertain, highlights only when typed `result.side` is `left` or `right`).
  - DhoopShift best spot card + warnings; Fog Mode band chip (no live dot on stale/inactive feeds) + qualifying/late alternatives.
  - `TripEditor` leg string length clamps (`maxLength={120}` label, `maxLength={64}` stop IDs).
  - Zero inline `[style]` HTML attributes, strict CSP intact, `dist/sw.js` precaches only the exact 7 shell paths, `mockServiceWorker.js` excluded.
- Verification: `pnpm --filter @winterwise/web typecheck` passed, `@winterwise/web test` **61/61 passed** (9/9 files), `vite build` passed (`index-BBA8vYRo.css 21.90 kB`, `index-dD1mz4KY.js 340.01 kB`), prior `pnpm test:all` **298/298 passed**.

## Request (pick one fast option)
1. **Option 1 (fastest for Arjun to push on `dev-a`):** Update `ownership.json` on `origin/backup` to restore `"apps/web/**"` to `A` (`@Arjunbs2006`) so Agent A can pass `.githooks/pre-push` and push `dev-a` directly.
2. **Option 2 (keep `apps/web/**` on `H`):** Harshith applies Arjun's clean UTF-8 patch (`WinterWise-Dusk-and-Dawn-apps-web.patch`) or overlay ZIP (`WinterWise-Dusk-and-Dawn-apps-web.zip`) directly on `dev-h` and pushes.
