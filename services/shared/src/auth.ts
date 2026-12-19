import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { HttpError } from './http';
import { devicePk, SK } from './keys';
import type { DocumentStore } from './store';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const ACCESS_TOKEN_TTL_MS = 30 * DAY_MS;
export const REFRESH_FROM_MS = 20 * DAY_MS;
export const REFRESH_DEADLINE_MS = 44 * DAY_MS;

export interface AuthConfig {
  secret: string;
  issuer: string;
  audience: string;
}

export interface AccessTokenClaims {
  alg: 'HS256';
  iss: string;
  aud: string;
  sub: string;
  tv: number;
  iat: number;
  exp: number;
  rf: number;
  rd: number;
}

export interface AuthenticatedDevice {
  deviceId: string;
  tokenVersion: number;
  claims: AccessTokenClaims;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function hashIp(secret: string, ip: string): string {
  return createHmac('sha256', secret).update(`ip:${ip}`, 'utf8').digest('hex').slice(0, 32);
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export function generateOpaqueDeviceId(): string {
  return randomBytes(16).toString('hex');
}

export function generateRenewalCredential(): string {
  return randomBytes(32).toString('base64url');
}

function b64urlEncode(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

function b64urlDecode<T>(segment: string): T {
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as T;
}

function signSegment(secret: string, input: string): string {
  return createHmac('sha256', secret).update(input, 'utf8').digest('base64url');
}

export function signAccessToken(
  config: AuthConfig,
  params: { deviceId: string; tokenVersion: number; issuedAtMs: number },
): string {
  const header = b64urlEncode({ alg: 'HS256', typ: 'JWT' });
  const payload = b64urlEncode({
    alg: 'HS256',
    iss: config.issuer,
    aud: config.audience,
    sub: params.deviceId,
    tv: params.tokenVersion,
    iat: params.issuedAtMs,
    exp: params.issuedAtMs + ACCESS_TOKEN_TTL_MS,
    rf: params.issuedAtMs + REFRESH_FROM_MS,
    rd: params.issuedAtMs + REFRESH_DEADLINE_MS,
  } satisfies AccessTokenClaims);
  const sig = signSegment(config.secret, `${header}.${payload}`);
  return `${header}.${payload}.${sig}`;
}

export function verifyAccessTokenSignature(
  config: AuthConfig,
  token: string,
  nowMs: number,
  options?: { allowExpiredUntilRefreshDeadline?: boolean },
): AccessTokenClaims & { deviceId: string; tokenVersion: number } {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Invalid token format');
  }
  const [headerSeg, payloadSeg, sigSeg] = parts;
  const expectedSig = signSegment(config.secret, `${headerSeg}.${payloadSeg}`);
  if (!timingSafeEqualHex(sigSeg, expectedSig)) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Invalid token signature');
  }

  let header: { alg?: string };
  let claims: AccessTokenClaims;
  try {
    header = b64urlDecode<{ alg?: string }>(headerSeg);
    claims = b64urlDecode<AccessTokenClaims>(payloadSeg);
  } catch {
    throw new HttpError(401, 'UNAUTHORIZED', 'Invalid token payload');
  }

  if (header.alg !== 'HS256' || claims.alg !== 'HS256') {
    throw new HttpError(401, 'UNAUTHORIZED', 'Invalid token algorithm');
  }
  if (claims.iss !== config.issuer || claims.aud !== config.audience) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Invalid token issuer or audience');
  }
  if (typeof claims.sub !== 'string' || !claims.sub || typeof claims.tv !== 'number') {
    throw new HttpError(401, 'UNAUTHORIZED', 'Invalid token claims');
  }

  if (options?.allowExpiredUntilRefreshDeadline) {
    if (nowMs < claims.rf || nowMs >= claims.rd) {
      throw new HttpError(401, 'UNAUTHORIZED', 'Token is outside the refresh window (day 20 to before day 44)');
    }
  } else if (nowMs >= claims.exp) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Token expired');
  }

  return {
    ...claims,
    deviceId: claims.sub,
    tokenVersion: claims.tv,
  };
}

export function extractBearerToken(authorizationHeader: string | undefined): string {
  if (!authorizationHeader) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Missing Authorization header');
  }
  const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  if (!match) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Authorization header must be Bearer <token>');
  }
  return match[1];
}

/**
 * Spec v3.7 §11.1: verifies signature, expiry, then reads PROFILE strongly consistently.
 * Fails closed on missing, revoked (tokenVersion mismatch) or deleting status.
 */
export async function authenticateRequest(
  store: DocumentStore,
  config: AuthConfig,
  authorizationHeader: string | undefined,
  nowMs: number,
): Promise<AuthenticatedDevice> {
  const token = extractBearerToken(authorizationHeader);
  const claims = verifyAccessTokenSignature(config, token, nowMs);

  const profile = await store.get(
    { pk: devicePk(claims.deviceId), sk: SK.PROFILE },
    { consistentRead: true },
  );
  if (!profile) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Device profile missing');
  }
  if (profile.status === 'deleting') {
    throw new HttpError(401, 'UNAUTHORIZED', 'Device is deleting');
  }
  if (profile.status !== 'active') {
    throw new HttpError(401, 'UNAUTHORIZED', 'Device is not active');
  }
  if (profile.tokenVersion !== claims.tokenVersion) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Token revoked');
  }

  return {
    deviceId: claims.deviceId,
    tokenVersion: claims.tokenVersion,
    claims,
  };
}

