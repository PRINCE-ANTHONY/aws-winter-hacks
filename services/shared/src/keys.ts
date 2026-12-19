import { createHmac } from 'node:crypto';

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

function assertSafeId(value: string, label: string): string {
  if (!value || value.includes('#') || value.includes('\0')) {
    throw new Error(`INVALID_ID: ${label} must be non-empty and free of delimiter characters`);
  }
  return value;
}

export function zeroPad(n: number, width: number): string {
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`INVALID_NUMBER: expected non-negative integer, got ${n}`);
  }
  return String(n).padStart(width, '0');
}

export function encodeBase32LowerNoPad(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

// --- Partition keys (spec v3.7 §6.2) ---

export const devicePk = (deviceId: string): string => `DEVICE#${assertSafeId(deviceId, 'deviceId')}`;
export const tripPk = (deviceId: string, tripId: string): string =>
  `TRIP#${assertSafeId(deviceId, 'deviceId')}#${assertSafeId(tripId, 'tripId')}`;
export const workPk = (kind: 'RUN' | 'SEND'): string => `WORK#${kind}`;
export const receiptPk = (receiptId: string): string => `RECEIPT#${assertSafeId(receiptId, 'receiptId')}`;
export const slotPk = (slotId: number): string => `SLOT#${slotId}`;
export const cachePk = (provider: string, key: string): string =>
  `CACHE#${assertSafeId(provider, 'provider')}#${assertSafeId(key, 'key')}`;
export const quotaPk = (scope: 'device' | 'ip', id: string, hourBucket: string): string =>
  `QUOTA#${scope}#${assertSafeId(id, 'quotaId')}#${assertSafeId(hourBucket, 'hourBucket')}`;

// --- Sort keys (spec v3.7 §6.2) ---

export const SK = {
  PROFILE: 'PROFILE',
  RECEIPT_STATUS: 'STATUS',
  HEADER: 'HEADER',
  PLAN: 'PLAN',
  PLANSWITCH: 'PLANSWITCH',
  PROGRESS: 'PROGRESS',
  RUN: 'RUN',
  TRACKSTATE: 'TRACKSTATE',
  tripPointer: (tripId: string) => `TRIP#${assertSafeId(tripId, 'tripId')}`,
  leg: (legId: string) => `LEG#${assertSafeId(legId, 'legId')}`,
  track: (gen: number, epoch: number, legId: string) =>
    `TRACK#${zeroPad(gen, 4)}#${zeroPad(epoch, 4)}#${assertSafeId(legId, 'legId')}`,
  snap: (gen: number, epoch: number, slot: number) =>
    `SNAP#${zeroPad(gen, 4)}#${zeroPad(epoch, 4)}#${zeroPad(slot, 6)}`,
  notif: (alertId: string) => `NOTIF#${assertSafeId(alertId, 'alertId')}`,
  terr: (terraceId: string) => `TERR#${assertSafeId(terraceId, 'terraceId')}`,
  ann: (annId: string) => `ANN#${assertSafeId(annId, 'annId')}`,
  push: (hash: string) => `PUSH#${assertSafeId(hash, 'pushHash')}`,
  mut: (clientMutationId: string) => `MUT#${assertSafeId(clientMutationId, 'clientMutationId')}`,
  job: (uploadId: string) => `JOB#${assertSafeId(uploadId, 'uploadId')}`,
  draft: (draftId: string) => `DRAFT#${assertSafeId(draftId, 'draftId')}`,
  work: (owner: string, tripId: string, run: number, job: string) =>
    `${assertSafeId(owner, 'owner')}#${assertSafeId(tripId, 'tripId')}#${zeroPad(run, 4)}#${assertSafeId(job, 'job')}`,
} as const;

// --- Deterministic HMAC identifiers (spec v3.7 §6.4, §9.2, §9.3) ---

/**
 * Spec v3.7 §6.4:
 * tripId = first 128 bits of HMAC(serverKey, "trip" + length-prefixed deviceId + clientMutationId),
 * lowercase base32, 26 chars.
 */
export function deriveTripId(serverKey: string, deviceId: string, clientMutationId: string): string {
  const mac = createHmac('sha256', serverKey);
  mac.update('trip');
  const devBuf = Buffer.from(deviceId, 'utf8');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(devBuf.length, 0);
  mac.update(lenBuf);
  mac.update(devBuf);
  mac.update(clientMutationId, 'utf8');
  const first16 = mac.digest().subarray(0, 16);
  return encodeBase32LowerNoPad(first16); // 128 bits -> exactly 26 base32 chars
}

/**
 * Spec v3.7 §9.2:
 * alertId = HMAC(owner, trip, generation, epoch, episode, alertOrdinal).
 */
export function computeAlertId(
  serverKey: string,
  owner: string,
  tripId: string,
  generation: number,
  epoch: number,
  episode: number,
  alertOrdinal: number,
): string {
  const payload = JSON.stringify([owner, tripId, generation, epoch, episode, alertOrdinal]);
  return createHmac('sha256', serverKey).update(payload).digest('hex').slice(0, 32);
}

export function shortOwnerHash(serverKey: string, deviceId: string): string {
  return createHmac('sha256', serverKey).update(`owner:${deviceId}`).digest('hex').slice(0, 10);
}

/**
 * Spec v3.7 §9.3:
 * Name = w-{ownerHash 10}-{tripId 26}-{generation}, at most 46 characters (Scheduler allows 64).
 */
export function formatScheduleName(ownerHash10: string, tripId26: string, generation: number): string {
  const name = `w-${ownerHash10}-${tripId26}-${generation}`;
  if (name.length > 46) {
    throw new Error(`SCHEDULE_NAME_TOO_LONG: "${name}" (${name.length} > 46)`);
  }
  return name;
}

