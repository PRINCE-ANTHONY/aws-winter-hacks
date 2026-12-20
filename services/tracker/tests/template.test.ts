import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('services/tracker nested SAM template invariants (spec 5.1, 5.3, 14)', () => {
  const tpl = readFileSync(new URL('../template.yaml', import.meta.url), 'utf8');

  it('declares required root params TableName and StageName and all 3 tracker functions', () => {
    expect(tpl).toContain('TableName:');
    expect(tpl).toContain('StageName:');
    expect(tpl).toContain('TrackerApiFunction:');
    expect(tpl).toContain('TrackerTickFunction:');
    expect(tpl).toContain('TrackerSweepFunction:');
  });

  it('scopes iam:PassRole ONLY to tracker-api and zero scheduler perms on tracker-tick', () => {
    const apiBlock = tpl.slice(tpl.indexOf('TrackerApiFunction:'), tpl.indexOf('TrackerTickFunction:'));
    const tickBlock = tpl.slice(tpl.indexOf('TrackerTickFunction:'), tpl.indexOf('TrackerSweepFunction:'));
    const sweepBlock = tpl.slice(tpl.indexOf('TrackerSweepFunction:'), tpl.indexOf('MaintSchedulerInvokeRole:'));

    expect(apiBlock).toContain('iam:PassRole');
    expect(apiBlock).toContain('scheduler:CreateSchedule');
    expect(tickBlock).not.toContain('scheduler:');
    expect(tickBlock).not.toContain('iam:PassRole');
    expect(tickBlock).toContain('MaximumRetryAttempts: 0');
    expect(sweepBlock).toContain('DynamoDBReadPolicy');
    expect(sweepBlock).not.toContain('DynamoDBCrudPolicy');
    expect(sweepBlock).toContain('scheduler:ListSchedules');
  });

  it('uses valid resource-level API Gateway v2 routes for all 9 tracker endpoints (no Condition inside Events)', () => {
    expect(tpl).toContain('Type: AWS::ApiGatewayV2::Integration');
    expect(tpl).toContain('Type: AWS::ApiGatewayV2::Route');
    expect(tpl).toContain('Type: AWS::Lambda::Permission');
    expect(tpl).not.toContain('Events:');
    for (const routeKey of [
      'POST /v1/fogmode/{id}/start',
      'POST /v1/fogmode/{id}/stop',
      'POST /v1/fogmode/{id}/switch',
      'POST /v1/fogmode/{id}/undo',
      'GET /v1/fogmode/{id}/status',
      'PUT /v1/trips/{id}/progress',
      'POST /v1/trips/{id}/legs/{legId}/report',
      'POST /v1/push/subscribe',
      'DELETE /v1/push/{id}',
    ]) {
      expect(tpl).toContain(routeKey);
    }
  });

  it('declares winterwise-maint schedules, env vars for Lambda factories, and CloudWatch alarms', () => {
    expect(tpl).toContain('AllowedOrigin:');
    expect(tpl).toContain('JwtSecret:');
    expect(tpl).toContain('ServerKey:');
    expect(tpl).toContain('GoogleRoutesApiKey:');
    expect(tpl).toContain('ALLOWED_ORIGIN: !Ref AllowedOrigin');
    expect(tpl).toContain('JWT_SECRET: !Ref JwtSecret');
    expect(tpl).toContain('SERVER_KEY: !Ref ServerKey');
    expect(tpl).toContain('GOOGLE_ROUTES_API_KEY: !Ref GoogleRoutesApiKey');
    expect(tpl).toContain('ALARM_TOPIC_ARN: !Ref TrackerAlarmTopic');
    expect(tpl).toContain('MaintenanceDrainSchedule:');
    expect(tpl).toContain('DailySweepSchedule:');
    expect(tpl).toContain('TickErrorsAlarm:');
    expect(tpl).toContain('TickThrottlesAlarm:');
    expect(tpl).toContain('StaleHeartbeatAlarm:');
  });
});
