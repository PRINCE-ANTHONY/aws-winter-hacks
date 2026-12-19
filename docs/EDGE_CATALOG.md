# Edge-case catalog (spec section 14). P turns every line into a test; owners supply their unit tests.
Test home: `tests/edge/` (P). Owner column says who supplies the engine/unit coverage.

| # | Case | Owner |
|---|---|---|
| 1 | Overtaking express: onTime not monotone, margin never picks a failing time | Z |
| 2 | 20:00 plan for 08:40 next day finds 07:55; window widens when nothing passes | Z |
| 3 | UNKNOWN rules: beyond coverageEnd, LATE only if cutoff<=coverageEnd, >5% shows band, all unknown = NO_DATA | Z |
| 4 | All eight outcomes reproduced; leaveBy 50>=80>=95; equality at cutoff counts | Z |
| 5 | High=low constant; P95 can exceed f*M; weather scales exactly the 7.3 legs, continuous in w; metres->km once | Z |
| 6 | Planner vs tracker within 3 points, same trial indices, same boarding rule; no At risk at the 95% departure | Z |
| 7 | All 27 feed x movement x schedule combos hit exactly one rule; dwell definition | Z |
| 8 | Alternatives: never padded, 70% inclusive, +10 over staying, late group separate | Z |
| 9 | Manual report between claim and commit fails commit once; recompute includes it | Z+P |
| 10 | Tick idempotency: duplicate/overlapping ticks give one snapshot; crash between commit and send drained by maintenance; two drainers send once | Z |
| 11 | Start vs structural edit race: exactly one wins; start vs stop vs delete race; PROFILE/HEADER failure x2 stops visibly | Z+P |
| 12 | Cold container fetches missing Routes values | Z |
| 13 | Beam ratio near 1 clear, near 0 fog; sunrise hour no spike; cloud fallback replaces whole window; overcast gate 0.30; north heading sun east = right | H |
| 14 | DhoopShift shortcut == exhaustive on generated terraces; partial intervals; rain and low-sun precedence | H |
| 15 | Two devices same local trip ids; cross-owner reads/writes; expired/revoked/tampered tokens | P |
| 16 | Refresh day 20..before day 44, expired token alone fails, lost-response retry ok; GET /deletions after revocation | P |
| 17 | DELETE /device lost response: 404 resend, found follow status; multi-page cleanup | P+A |
| 18 | Idempotent mutations; stale baseRev; replayed POST /trips same id; dangling selectedTripId = none | P+A |
| 19 | Item-writer allow-list test fails on any out-of-list write; every write txn has PROFILE check | P+Z |
| 20 | Scan: no per-leg duration/range/geometry persisted anywhere | P |
| 21 | Browser: two tabs one outbox + one poller; clock a day ahead; outbox >6 days; two queued edits rebased; stale write kept "not synced"; archived expired trip; local-deleted 410 discarded; offline restart | A |
| 22 | Overview stale rules: 60 min, other date, inputRevision, w differs by 0.10; missing weather shown as quality change | A |
| 23 | Voice/push (stretch): forged MIME, repeat upload, lost ack, expired endpoint, failed SNS | P+A+Z |
