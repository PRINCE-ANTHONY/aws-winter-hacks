import type { DeliveryOutcome, DeliveryPort, TrackerApiInvokerPort } from './ports';

/**
 * Minimal structural subset of @aws-sdk/client-lambda for zero-dependency deployment wiring.
 */
export interface LambdaInvokeClientLike {
  invoke(input: {
    FunctionName: string;
    InvocationType: 'RequestResponse';
    Payload: Uint8Array;
  }): Promise<{ FunctionError?: string; Payload?: Uint8Array }>;
}

/**
 * Minimal structural subset of @aws-sdk/client-sns for zero-dependency deployment wiring.
 */
export interface SnsPublishClientLike {
  publish(input: {
    TopicArn: string;
    Message: string;
  }): Promise<{ MessageId?: string }>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Invokes tracker-api internal stop/endTrip operations via IAM RequestResponse Lambda invoke (spec v3.7 §5.1).
 */
export function createLambdaTrackerApiInvoker(opts: {
  lambda: LambdaInvokeClientLike;
  functionArn: string;
}): TrackerApiInvokerPort {
  if (!opts.functionArn?.trim()) {
    throw new Error('TRACKER_API_ARN must be non-empty');
  }

  const callInternal = async (
    payload:
      | { internal: true; op: 'stop'; deviceId: string; tripId: string; generation: number; reason: string }
      | { internal: true; op: 'endTrip'; deviceId: string; tripId: string; generation: number; reason: string },
  ): Promise<void> => {
    const res = await opts.lambda.invoke({
      FunctionName: opts.functionArn,
      InvocationType: 'RequestResponse',
      Payload: encoder.encode(JSON.stringify(payload)),
    });
    if (res.FunctionError) {
      throw new Error(`tracker-api ${payload.op} failed: ${res.FunctionError}`);
    }
    if (res.Payload) {
      const parsed = JSON.parse(decoder.decode(res.Payload)) as { ok?: boolean; detail?: string };
      if (parsed.ok === false) {
        throw new Error(`tracker-api ${payload.op} rejected: ${parsed.detail ?? 'unknown'}`);
      }
    }
  };

  return {
    stop: (params) => callInternal({ internal: true, op: 'stop', ...params }),
    endTrip: (params) => callInternal({ internal: true, op: 'endTrip', ...params }),
  };
}

/**
 * Production DeliveryPort publishing minimal alert JSON (alertId, band, tripId only — zero PII/Google data)
 * to SNS and delegating Web Push transport to an injected sender.
 */
export function createSnsDeliveryPort(opts: {
  sns: SnsPublishClientLike;
  topicArn: string;
  sendWebPush?: DeliveryPort['sendWebPush'];
}): DeliveryPort {
  if (!opts.topicArn?.trim()) {
    throw new Error('ALARM_TOPIC_ARN must be non-empty');
  }

  return {
    async sendWebPush(params): Promise<DeliveryOutcome> {
      if (!opts.sendWebPush) {
        return { status: 'failed', error: 'web_push_not_configured' };
      }
      return opts.sendWebPush(params);
    },
    async publishSns({ alertId, band, tripId }): Promise<DeliveryOutcome> {
      try {
        await opts.sns.publish({
          TopicArn: opts.topicArn,
          Message: JSON.stringify({ alertId, band, tripId }),
        });
        return { status: 'sent' };
      } catch (err) {
        return {
          status: 'failed',
          error: err instanceof Error ? err.message : 'sns_publish_failed',
        };
      }
    },
  };
}
