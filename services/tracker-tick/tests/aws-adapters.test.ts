import { describe, expect, it } from 'vitest';
import { createLambdaTrackerApiInvoker, createSnsDeliveryPort } from '../src/index';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

describe('tracker-tick AWS adapters (spec 5.1)', () => {
  it('invokes tracker-api stop/endTrip internally and throws on FunctionError or ok:false', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const invoker = createLambdaTrackerApiInvoker({
      functionArn: 'arn:aws:lambda:ap-south-1:0:function:tracker-api',
      lambda: {
        async invoke(input) {
          const payload = JSON.parse(decoder.decode(input.Payload)) as Record<string, unknown>;
          sent.push(payload);
          if (payload.reason === 'fn_err') {
            return { FunctionError: 'Unhandled' };
          }
          if (payload.reason === 'rejected') {
            return { Payload: encoder.encode(JSON.stringify({ ok: false, detail: 'stale' })) };
          }
          return { Payload: encoder.encode(JSON.stringify({ ok: true })) };
        },
      },
    });

    await invoker.stop({ deviceId: 'd1', tripId: 't1', generation: 1, reason: 'failStreak' });
    await invoker.endTrip({ deviceId: 'd1', tripId: 't1', generation: 1, reason: 'horizon' });
    expect(sent).toEqual([
      { internal: true, op: 'stop', deviceId: 'd1', tripId: 't1', generation: 1, reason: 'failStreak' },
      { internal: true, op: 'endTrip', deviceId: 'd1', tripId: 't1', generation: 1, reason: 'horizon' },
    ]);

    await expect(
      invoker.stop({ deviceId: 'd1', tripId: 't1', generation: 1, reason: 'fn_err' }),
    ).rejects.toThrow(/Unhandled/);
    await expect(
      invoker.endTrip({ deviceId: 'd1', tripId: 't1', generation: 1, reason: 'rejected' }),
    ).rejects.toThrow(/stale/);
  });

  it('publishes minimal alert payloads to SNS and handles unconfigured web push safely', async () => {
    const messages: Array<{ TopicArn: string; Message: string }> = [];
    const port = createSnsDeliveryPort({
      topicArn: 'arn:aws:sns:ap-south-1:0:alerts',
      sns: {
        async publish(input) {
          messages.push(input);
          if (input.Message.includes('fail')) throw new Error('sns down');
          return { MessageId: 'm-1' };
        },
      },
    });

    expect(await port.publishSns({ alertId: 'a1', band: 'At risk', tripId: 't1' })).toEqual({ status: 'sent' });
    expect(JSON.parse(messages[0]!.Message)).toEqual({ alertId: 'a1', band: 'At risk', tripId: 't1' });
    expect(await port.publishSns({ alertId: 'fail', band: 'At risk', tripId: 't1' })).toEqual({
      status: 'failed',
      error: 'sns down',
    });
    expect(
      await port.sendWebPush({
        subscriptionId: 'p1',
        endpoint: 'https://push.example/1',
        keys: { p256dh: 'p', auth: 'a' },
        alertId: 'a1',
        band: 'At risk',
        tripId: 't1',
      }),
    ).toEqual({ status: 'failed', error: 'web_push_not_configured' });
  });
});
