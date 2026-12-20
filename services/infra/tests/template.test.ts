import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const template = readFileSync(resolve(__dirname, '../../../template.yaml'), 'utf8');

describe('root SAM template invariants (spec 5.3, 6.2, 12, REQ-2)', () => {
  it('defines DynamoDB table with pk/sk keys and expireAt TTL', () => {
    expect(template).toContain('AttributeName: pk');
    expect(template).toContain('AttributeName: sk');
    expect(template).toContain('AttributeName: expireAt');
    expect(template).toContain('Enabled: true');
  });

  it('defines separate Scheduler groups, SQS failure queues, and CloudWatch alarms', () => {
    expect(template).toContain("winterwise-trips-${StageName}");
    expect(template).toContain("winterwise-maint-${StageName}");
    expect(template).toContain('SchedulerDlq:');
    expect(template).toContain('TickFailureQueue:');
    expect(template).toContain('SchedulerDlqAlarm:');
    expect(template).toContain('TickFailureQueueAlarm:');
    expect(template).toContain('OverviewApiErrorsAlarm:');
    expect(template).toContain('RouteApiErrorsAlarm:');
  });

  it('passes all 9 nested stack parameters to TrackerNestedStack (REQ-2, Z REQ-3, Z deploy fix)', () => {
    for (const param of [
      'TripScheduleGroupName:',
      'MaintScheduleGroupName:',
      'SchedulerDlqArn:',
      'TickFailureQueueArn:',
      'HttpApiId:',
      'AllowedOrigin: !Ref AllowedOrigin',
      'JwtSecret: !Ref JwtSecret',
      'ServerKey: !Ref ServerKey',
      'GoogleRoutesApiKey: !Ref GoogleRoutesApiKey',
    ]) {
      expect(template).toContain(param);
    }
    expect(template).toContain("AllowOrigins: !Split [',', !Ref AllowedOrigin]");
    expect(template).toContain('NoEcho: true');
  });

  it('wires all overview-api and route-api HTTP API routes from spec §12', () => {
    for (const path of [
      '/v1/device',
      '/v1/device/refresh',
      '/v1/deletions/{receiptId}',
      '/v1/device/selection',
      '/v1/overview',
      '/v1/announcements',
      '/v1/announcements/{id}',
      '/v1/terrace',
      '/v1/terrace/{id}',
      '/v1/trips',
      '/v1/trips/{id}',
      '/v1/trips/{id}/legs',
      '/v1/trips/{id}/duplicate',
      '/v1/trips/{id}/traffic',
      '/v1/fogbudget/plan',
      '/v1/trips/{id}/choice',
      '/v1/trips/{id}/plan',
    ]) {
      expect(template).toContain(`Path: ${path}`);
    }
  });

  it('configures spec §5.3 timeouts and memory sizes for overview-api and route-api', () => {
    expect(template).toMatch(/OverviewApiFunction:[\s\S]*?Timeout:\s*10[\s\S]*?MemorySize:\s*512/);
    expect(template).toMatch(/RouteApiFunction:[\s\S]*?Timeout:\s*25[\s\S]*?MemorySize:\s*512/);
  });
});
