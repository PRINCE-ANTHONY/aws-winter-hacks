import { RefreshDeviceRequestSchema } from '@winterwise/contracts';
import {
  ACCESS_TOKEN_TTL_MS,
  DAY_MS,
  HttpError,
  IP_QUOTA_LIMITS,
  ItemWriter,
  REFRESH_DEADLINE_MS,
  REFRESH_FROM_MS,
  SK,
  TransactionCancelledError,
  devicePk,
  enforceQuota,
  errorResponse,
  generateOpaqueDeviceId,
  generateRenewalCredential,
  hashIp,
  jsonResponse,
  parseJsonBody,
  profileActiveCheck,
  sha256Hex,
  signAccessToken,
  timingSafeEqualHex,
  verifyAccessTokenSignature,
  type ApiResponse,
  type AuthConfig,
  type DocumentStore,
} from '@winterwise/shared';
import { overviewApiAllowList } from './allowlist';

export interface DeviceHandlerCtx {
  store: DocumentStore;
  auth: AuthConfig;
  nowMs?: number;
}

const NINETY_DAYS_SEC = Math.floor((90 * DAY_MS) / 1000);

/**
 * POST /v1/device (public, hashed-IP rate-limited 60/hour).
 * Issues 30-day HMAC access token and 256-bit renewal credential (only SHA-256 digest stored).
 */
export async function handleCreateDevice(
  ctx: DeviceHandlerCtx & { sourceIp: string },
): Promise<ApiResponse> {
  try {
    const nowMs = ctx.nowMs ?? Date.now();
    const ipHash = hashIp(ctx.auth.secret, ctx.sourceIp);
    await enforceQuota(ctx.store, {
      scope: 'ip',
      key: ipHash,
      quotaClass: 'device_create',
      limit: IP_QUOTA_LIMITS.device_create,
      nowMs,
    });

    const deviceId = generateOpaqueDeviceId();
    const renewalCredential = generateRenewalCredential();
    const renewalDigest = sha256Hex(renewalCredential);
    const tokenVersion = 1;
    const expireAt = Math.floor(nowMs / 1000) + NINETY_DAYS_SEC;

    const writer = new ItemWriter(ctx.store, overviewApiAllowList);
    // Only POST /device creates a brand-new PROFILE where none exists yet.
    await writer.transactWrite(
      deviceId,
      [
        {
          kind: 'put',
          key: { pk: devicePk(deviceId), sk: SK.PROFILE },
          itemType: 'PROFILE',
          item: {
            deviceId,
            status: 'active',
            tokenVersion,
            renewalDigest,
            selectedTripId: null,
            expireAt,
          },
          condition: { notExists: true },
        },
      ],
      { allowWithoutProfileCheck: true },
    );

    const accessToken = signAccessToken(ctx.auth, {
      deviceId,
      tokenVersion,
      issuedAtMs: nowMs,
    });

    return jsonResponse(201, {
      deviceId,
      accessToken,
      renewalCredential,
      issuedAtMs: nowMs,
      expiresAtMs: nowMs + ACCESS_TOKEN_TTL_MS,
      refreshFromMs: nowMs + REFRESH_FROM_MS,
      refreshDeadlineMs: nowMs + REFRESH_DEADLINE_MS,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * POST /v1/device/refresh (public exception; requires renewal credential + day 20 to < day 44 window).
 * Retry-safe rotation: if stored renewalDigest already matches newRenewalCredential, returns success again.
 */
export async function handleRefreshDevice(
  ctx: DeviceHandlerCtx & { rawBody: string | undefined },
): Promise<ApiResponse> {
  try {
    const nowMs = ctx.nowMs ?? Date.now();
    const body = parseJsonBody(ctx.rawBody, RefreshDeviceRequestSchema);

    const claims = verifyAccessTokenSignature(ctx.auth, body.accessToken, nowMs, {
      allowExpiredUntilRefreshDeadline: true,
    });

    const profileKey = { pk: devicePk(claims.deviceId), sk: SK.PROFILE };
    const profile = await ctx.store.get(profileKey, { consistentRead: true });
    if (!profile || profile.status !== 'active' || profile.tokenVersion !== claims.tokenVersion) {
      throw new HttpError(401, 'UNAUTHORIZED', 'Device profile missing, deleting, or token revoked');
    }

    const oldDigest = sha256Hex(body.renewalCredential);
    const newDigest = sha256Hex(body.newRenewalCredential);
    const storedDigest = typeof profile.renewalDigest === 'string' ? profile.renewalDigest : '';
    const expireAt = Math.floor(nowMs / 1000) + NINETY_DAYS_SEC;

    if (timingSafeEqualHex(storedDigest, newDigest)) {
      // Retry after lost response: digest already rotated to this new secret.
      const accessToken = signAccessToken(ctx.auth, {
        deviceId: claims.deviceId,
        tokenVersion: claims.tokenVersion,
        issuedAtMs: nowMs,
      });
      return jsonResponse(200, {
        accessToken,
        issuedAtMs: nowMs,
        expiresAtMs: nowMs + ACCESS_TOKEN_TTL_MS,
        refreshFromMs: nowMs + REFRESH_FROM_MS,
        refreshDeadlineMs: nowMs + REFRESH_DEADLINE_MS,
      });
    }

    if (!timingSafeEqualHex(storedDigest, oldDigest)) {
      throw new HttpError(401, 'UNAUTHORIZED', 'Invalid renewal credential');
    }

    const writer = new ItemWriter(ctx.store, overviewApiAllowList);
    // Keep previous digest and rotate conditionally.
    await writer.transactWrite(
      claims.deviceId,
      [
        {
          kind: 'update',
          key: profileKey,
          itemType: 'PROFILE',
          set: {
            renewalDigest: newDigest,
            previousRenewalDigest: storedDigest,
            expireAt,
          },
          condition: {
            equals: {
              status: 'active',
              tokenVersion: claims.tokenVersion,
              renewalDigest: storedDigest,
            },
          },
        },
      ],
      { allowWithoutProfileCheck: true }, // the Update itself checks PROFILE status='active' on the same key (no duplicate key)
    );

    const accessToken = signAccessToken(ctx.auth, {
      deviceId: claims.deviceId,
      tokenVersion: claims.tokenVersion,
      issuedAtMs: nowMs,
    });
    return jsonResponse(200, {
      accessToken,
      issuedAtMs: nowMs,
      expiresAtMs: nowMs + ACCESS_TOKEN_TTL_MS,
      refreshFromMs: nowMs + REFRESH_FROM_MS,
      refreshDeadlineMs: nowMs + REFRESH_DEADLINE_MS,
    });
  } catch (err) {
    if (err instanceof TransactionCancelledError) {
      return errorResponse(new HttpError(401, 'UNAUTHORIZED', 'Renewal credential rotation conflict'));
    }
    return errorResponse(err);
  }
}

export { profileActiveCheck };

