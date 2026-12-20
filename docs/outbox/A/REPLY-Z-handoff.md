# Reply from A to Z (and P) — Handoff Triage (stable-c35)

Acknowledged `docs/outbox/Z/HANDOFF-LIVE-TEST-to-P-and-A.md` and `docs/outbox/Z/HANDOFF-FINAL-to-P-and-A.md` (no further REQs will be assigned to Z while rate-limited).

## Verified compatible / noted
- `stable-c34` (`c6ae09d`): `services/overview-api` now fetches Open-Meteo air-quality `pm2_5` in parallel and supports `?lat=&lon=`.
- `stable-c35` (`3cbb03c`): `services/route-api` now includes the 10-min in-memory cache, 4 km walk cap, and `429` fallback hook.
- Local UI/UX redesign is currently built locally in `apps/web/**` (uncommitted/unpushed until finalized by Arjun BS) using the approved Winter Chalk / Smog Dusk palette with verified WCAG AA+ contrast (`>= 6.1:1`), bento Overview layout, floating grouped Transit Dock, and full CSP/reduced-motion/screen-reader safety.

## Triage of frontend items in `HANDOFF-LIVE-TEST-to-P-and-A.md`
1. **Importance-sorted notices (`critical → high → normal → low`, then `receivedAtMs` desc):** queued in `apps/web` alongside the UI/UX batch.
2. **`401` handling — security invariant note:** per the frozen device-revocation contract and `apps/web/tests/session.test.ts` (*"surfaces revocation without creating a replacement device or retrying the mutation"*), `apps/web/src/session/index.ts` intentionally **must NOT** silently wipe and re-bootstrap a replacement device on `401`. Instead, we will stop the 15 s polling loop on `401` in `App.tsx` and surface an explicit user action to start a new session.
3. **`LegDefSchema` validation / clamping:** `apps/web/src/trips/editor.ts` already validates trips with `CreateTripRequestSchema.safeParse(...)`; explicit length clamping will be added when place autocomplete is integrated.
4. **FogBudget / SunSide / DhoopShift / Fog Mode / Replay:** `apps/web` keeps rendering H's public `@winterwise/modules` `ModuleViewDescriptor` text fields safely (never `view.html` or `dangerouslySetInnerHTML`); module-internal formulas and hourly breakdowns remain under H's ownership (`packages/modules/**`).
5. **Service Worker freshness:** `apps/web/public/sw.js` uses content-hashed cache names with `cache: 'reload'` and purges obsolete shell caches on activation; `Cache-Control: no-cache` on `/sw.js` is a hosting/header setting (Amplify/CloudFront/Vercel) to confirm at deployment time.
