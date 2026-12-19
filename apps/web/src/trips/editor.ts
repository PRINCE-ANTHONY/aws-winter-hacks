import { CreateTripRequestSchema } from '@winterwise/contracts';
import type { Draft } from '../sync/outbox';

export function localTime(ms: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(ms);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return get('year') + '-' + get('month') + '-' + get('day') + 'T' + get('hour') + ':' + get('minute');
}
export function instant(wall: string, zone: string) {
  const epoch = Date.parse(wall + 'Z');
  if (!Number.isFinite(epoch)) throw new Error('Enter a valid date and time.');
  const offset = (ms: number) => Date.parse(localTime(ms, zone) + 'Z') - ms;
  const time = epoch - offset(epoch);
  const midnight = time - (Number(wall.slice(11, 13)) * 60 + Number(wall.slice(14, 16))) * 60000;
  if (localTime(time, zone) !== wall || offset(midnight) !== offset(midnight + 1439 * 60000))
    throw new Error('Choose a day without a time zone offset change.');
  return time;
}
export function validateTrip(t: Draft): Draft {
  const result = CreateTripRequestSchema.safeParse({ ...t, clientMutationId: 'check' });
  if (!result.success) throw new Error(result.error.issues[0].message);
  instant(localTime(t.targetMs, t.timeZone), t.timeZone);
  if (t.expectedReturnMs !== undefined && t.expectedReturnMs < t.targetMs)
    throw new Error('Return cannot precede arrival.');
  for (const legs of [t.outboundLegs, t.returnLegs]) {
    if (legs.filter((l) => l.source === 'road_drive').length > 6)
      throw new Error('Use at most six road legs per direction.');
  }
  const ids = [...t.outboundLegs, ...t.returnLegs].map((l) => l.legId);
  if (new Set(ids).size !== ids.length) throw new Error('Each leg needs a unique ID.');
  const { clientMutationId, tempId, ...draft } = result.data;
  return draft;
}
