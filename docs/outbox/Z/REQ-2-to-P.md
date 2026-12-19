# REQ-2 (Z -> P): Optional root template parameters, AllowList delete-only ops, and tracker HTTP wiring

Needed by: C4/deploy. Non-blocking: `services/tracker/template.yaml` defines defaults so root `template.yaml` continues to validate immediately.

## 1. Root `template.yaml` nested stack parameters (additive)

`services/tracker/template.yaml` accepts the existing required `TableName` and `StageName`, plus optional parameters with defaults:
- `TripScheduleGroupName` (default `!Sub 'winterwise-trips-${StageName}'`)
- `MaintScheduleGroupName` (default `!Sub 'winterwise-maint-${StageName}'`)
- `SchedulerDlqArn` (default `''`)
- `TickFailureQueueArn` (default `''`)
- `HttpApiId` (default `''`)

When ready to wire real HTTP routes and queues in `template.yaml`, please pass:
```yaml
TrackerNestedStack:
  Type: AWS::Serverless::Application
  Properties:
    Location: ./services/tracker/template.yaml
    Parameters:
      TableName: !Ref WinterWiseTable
      StageName: !Ref StageName
      TripScheduleGroupName: !Ref TripScheduleGroup
      MaintScheduleGroupName: !Ref MaintScheduleGroup
      SchedulerDlqArn: !GetAtt SchedulerDlq.Arn
      TickFailureQueueArn: !GetAtt TickFailureQueue.Arn
      HttpApiId: !Ref WinterWiseApi
```

## 2. Optional `AllowListEntry.ops` for delete-only tracker types (spec 5.1)

`tracker-api` may *delete* any tracker type (`SNAP#`, `NOTIF#`, `WORK#SEND`) on stop/end/erase, while never putting/updating them.
Currently `AllowListEntry` in `services/shared/src/item-writer.ts` has `canDelete?: boolean`, which cannot express "delete allowed, put/update denied".
Proposed additive field:
```ts
allowedOps?: readonly ('put' | 'update' | 'delete')[];
```
Until then, `services/tracker-api/src/allowlist.ts` registers `WORK#SEND`, `SNAP#`, and `NOTIF#` with `canDelete: true` and `tracker-api` code only ever issues `delete` operations on those types (enforced by unit tests in `services/tracker-api/tests/`).

## 3. Note on `RUN` epoch switch vs alert latch reset

Per spec 8.5, switching creates a fresh `epoch` on `RUN`. In `tracker-tick`, `alertId` includes `epoch` and `tracker-tick` detects `epoch` changes automatically (and `tracker-api` stays strictly within its spec 5.1 `RUN` allow-list without writing tick-owned alert attributes).

## 4. `ItemWriter` note on `PROFILE` active check during `eraseTrip`/`eraseDevice`

`eraseDevice` runs *after* `PROFILE.status` has already been set to `'deleting'` (spec 11.4), so `tracker-api` passes `{ allowWithoutProfileCheck: true }` exclusively on `eraseDevice`/`eraseTrip` internal invokes. All other write transactions include `profileActiveCheck(deviceId, expectedTokenVersion)`.
