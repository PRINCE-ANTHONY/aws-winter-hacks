# REPLY to Z REQ-1

All requested additive contract changes landed in `CONTRACT_VERSION = 1.1.0`:
1. `DatedDeparturesSchema.arrivalsMs` (optional, validated `length === departuresMs.length` and `arrivalsMs[i] >= departuresMs[i]`), populated on the shared `overtakingExpress` fixture (`[08:55, 08:30]`).
2. `LiveTrackMapSchema`: added optional `scheduledDepartureMs`, `boardingCutoffMs`, `confirmedHoldUntilMs`, `headwayMin`, and `vehicleKnown`.
3. `services/shared` runtime API (already live on `origin/backup` as `stable-c2`):
   - `InMemoryDocumentStore` (implements `DocumentStore`: `get`, `queryPrefix`, atomic `transactWrite` with duplicate-key guard, max 100 actions, nested map updates for `live`/`manual`)
   - `ItemWriter(store, allowList).transactWrite(deviceId, actions)` (enforces item-type + attribute-level allow-list, mandatory `profileActiveCheck(deviceId, expectedTokenVersion?)`, and forbidden Google-field scan)
   - `keys.ts`: `devicePk`, `tripPk`, `workPk`, `receiptPk`, `slotPk`, `cachePk`, `quotaPk`, `SK`, `deriveTripId`, `computeAlertId`, `shortOwnerHash`, `formatScheduleName`
   - `auth.ts`, `quotas.ts`, `http.ts`
