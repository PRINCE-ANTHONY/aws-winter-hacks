#!/usr/bin/env node
// Spec v3.7 §15 offline pre-flight verification script (owner: P).
// Checks repo invariants, ownership, SAM wiring, and forbidden Google-derived persistence patterns.
import { readFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

// 1. ownership.json self-check
try {
  execSync('node scripts/check-ownership.mjs --self-test', { stdio: 'pipe' });
  check('ownership.json self-test', true);
} catch {
  check('ownership.json self-test', false, 'duplicate path ownership detected');
}

// 2. Root template.yaml invariants (spec 5.3 & REQ-2)
const rootTpl = readFileSync('template.yaml', 'utf8');
check('template.yaml defines winterwise-trips group', rootTpl.includes('winterwise-trips'));
check('template.yaml defines winterwise-maint group', rootTpl.includes('winterwise-maint'));
check('template.yaml defines SchedulerDlq + TickFailureQueue', rootTpl.includes('SchedulerDlq') && rootTpl.includes('TickFailureQueue'));
check('template.yaml passes TripScheduleGroupName & HttpApiId to nested stack', rootTpl.includes('TripScheduleGroupName:') && rootTpl.includes('HttpApiId:'));
check('template.yaml defines CloudWatch alarms', rootTpl.includes('AWS::CloudWatch::Alarm'));

// 3. Frozen spec present
check('docs/spec/WinterWise_Architecture_v3_7_final.pdf present', existsSync('docs/spec/WinterWise_Architecture_v3_7_final.pdf'));

// 4. Static scan for Google-derived fixture persistence (spec 11.5)
const fixtureTxt = readFileSync('packages/contracts/fixtures/index.ts', 'utf8');
check('shared fixtures contain no encodedPolyline', !fixtureTxt.includes('encodedPolyline') && !fixtureTxt.includes('polylines:'));

// 5. External manual pre-flight reminders (spec §15)
console.log('\nMANUAL AWS / PROVIDER PRE-FLIGHT (§15, requires live account/keys):');
console.log('  - Confirm Bedrock Nova Lite, Amazon Location, Transcribe in ap-south-1');
console.log('  - Test Scheduler groups, DLQ/failure destination, iam:PassRole condition, Lambda invoke perms');
console.log('  - Confirm Scheduler <aws.scheduler.scheduled-time> attribute & MaximumRetryAttempts=0');
console.log('  - Confirm Google Routes accepts OPTIMISTIC & PESSIMISTIC + TRANSIT alternatives');
console.log('  - Confirm Open-Meteo hourly DNI availability & preceding-hour mean semantics');
console.log('  - Confirm BMTC GTFS licence & Open-Meteo attribution/limits');

if (failures.length > 0) {
  console.error(`\nPre-flight failed (${failures.length} check(s)).`);
  process.exit(1);
}
console.log('\nOffline pre-flight passed.');
