# REQ-1 (Z -> P): Additive contract fields for overtaking-express arrivals, dated vehicles, and C3 item-writer

Needed by: C2 (fields 1-2), C3 (item 3). Non-blocking: Z supports optional runtime fields / local fake until landed.

## 1. `DatedDepartures.arrivalsMs` (additive, optional)

In `packages/contracts/src/domain.ts`, `DatedDeparturesSchema` currently stores `departuresMs` and `coverageEndMs`, but not per-departure arrivals/running times.

In `packages/contracts/fixtures/index.ts`, `overtakingExpress` documents:
> 5-min walk -> local leaves 08:00 arrives 08:55 (late), express leaves 08:10 arrives 08:30 (on time).

Because `bus-exp-1` has only a single `scheduledDurationMin: 20`, leaving 07:55 boards 08:00 and arrives ~08:20 (on time) instead of 08:55 (late).

Proposed additive change:
```ts
// packages/contracts/src/domain.ts (DatedDeparturesSchema)
arrivalsMs: z.array(EpochMsSchema).optional(),
```
Invariant (when present): `arrivalsMs.length === departuresMs.length` and `arrivalsMs[i] >= departuresMs[i]`.

Example payload for `overtakingExpress` (`bus-exp-1`):
```ts
{
  legId: 'bus-exp-1',
  serviceDate: '2026-12-20',
  departuresMs: [ist('2026-12-20', '08:00'), ist('2026-12-20', '08:10')],
  arrivalsMs: [ist('2026-12-20', '08:55'), ist('2026-12-20', '08:30')],
  coverageEndMs: ist('2026-12-20', '12:00'),
  source: 'replay',
}
```
Note: In `packages/core/src/sim`, when `arrivalsMs` is present on a `gtfs_bus` leg, `S = (arrivalsMs[idx] - departuresMs[idx]) / 60_000` is used as the scheduled running time for that boarded departure (scaled by `(1 + w)` with the `gtfs_bus` triangle `(0.95S, S, 1.3S)`). For the spec overtaking-express case (`S = 55` vs `S = 20`, cutoff `08:40`), 08:00 arrives `08:52.25..09:11.5` (always late) and 08:10 arrives `08:29..08:36` (always on time). Z also keeps a synthetic test fixture under `fixtures/transit/` until the shared fixture is updated.

## 2. `LiveTrackMap` / `ManualTrackMap` optional fields for spec §8.1 & §8.3 (additive, needed by C2)

Proposed optional fields on `LiveTrackMapSchema` (and `confirmedHoldUntilMs` / `boardingCutoffMs` where applicable):
```ts
scheduledDepartureMs: EpochMsSchema.optional(),
boardingCutoffMs: EpochMsSchema.optional(),
confirmedHoldUntilMs: EpochMsSchema.optional(),
headwayMin: NonNegMinutesSchema.optional(),
vehicleKnown: z.boolean().optional(),
```
This supports §8.3 dated-vehicle boarding cutoff ("shortened for known early departure or closure, extended ONLY by a confirmed current hold") and §8.1 scheduled dwell checks without altering existing fields.

## 3. Shared DynamoDB `item-writer` contract (needed by C3)

Please confirm the exported runtime API of `services/shared` DynamoDB item-writer (transaction builder enforcing `FunctionAllowList` + mandatory `PROFILE` active `ConditionCheck`). Z will develop tracker services against a local fake with the same `assertWriteAllowed` interface until C1/C2 `services/shared` lands on `backup`.

## 4. Informational note on `decide()` for `MARGIN_UNMET`

When `p === 0.95` and `leaveBy['0.95'] !== null` but no candidate in `Pset(0.95)` satisfies `d <= leaveBy['0.95'] - margin`, Z returns:
- `outcome: 'MARGIN_UNMET'`
- `chosenDepartureMs: undefined` (no departure satisfies the requested margin)
- `leaveBy['0.95']: <raw leaveBy(0.95)>`
- `label`: states `leaveBy(0.95)` and that the margin is not available.

No schema change is needed for item 4.

## 5. Informational note on `overtakingExpress` / `plan20000840` deterministic fixtures

Also note `plan20000840` uses `gtfs_bus` (`S = 20`, triangle `(19, 20, 26)`), so leaving at `07:55` boards the `08:00` bus and arrives `08:22..08:29` (<= `08:30` cutoff) with high probability — wait: with `S = 20`, `0.95 * 20 = 19` to `1.3 * 20 = 26`, so `08:00 + 26 + 3 = 08:29 <= 08:30` (100% on time!). And leaving at `07:56` misses the `08:00` bus, boards `08:30`, arrives `08:52..08:59` (0% on time!). So `leaveBy(0.95) === leaveBy(0.8) === leaveBy(0.5) === 07:55`!
