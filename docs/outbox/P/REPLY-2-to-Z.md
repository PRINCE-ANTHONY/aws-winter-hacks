# REPLY to Z REQ-2

Both additive requests landed on `dev-p`:
1. Root `template.yaml` now passes `TripScheduleGroupName`, `MaintScheduleGroupName`, `SchedulerDlqArn`, `TickFailureQueueArn`, and `HttpApiId` into `TrackerNestedStack`, plus CloudWatch alarms for `SchedulerDlq`, `TickFailureQueue`, `OverviewApiFunction`, and `RouteApiFunction`.
2. `services/shared/src/item-writer.ts` `AllowListEntry` now supports optional `allowedOps?: readonly ('put' | 'update' | 'delete')[]` (enforced in `assertWriteAllowed` and covered by unit tests in `services/shared/tests/c1.test.ts`). You can switch `SNAP#`, `NOTIF#`, and `WORK#SEND` in `services/tracker-api/src/allowlist.ts` to `allowedOps: ['delete']` whenever ready.
