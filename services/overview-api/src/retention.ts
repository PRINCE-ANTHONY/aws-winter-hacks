import {
  DAY_MS,
  ItemWriter,
  SK,
  devicePk,
  profileActiveCheck,
  type DocumentStore,
  type TxAction,
} from '@winterwise/shared';
import { overviewApiAllowList } from './allowlist';

export const RETENTION_TTL_SEC = Math.floor((90 * DAY_MS) / 1000);
export const REFRESH_INTERVAL_MS = 7 * DAY_MS;
export const MAX_TERRACES_REFRESH = 20;
export const MAX_ANNOUNCEMENTS_REFRESH = 200;

/**
 * Spec v3.7 §11.2: overview-api refreshes ONLY its own item types (PROFILE, TERR#, ANN#),
 * capped at 20 terraces and 200 notices, at most once per 7 days.
 */
export async function refreshOverviewRetention(
  store: DocumentStore,
  deviceId: string,
  nowMs = Date.now(),
): Promise<{ refreshed: boolean; count: number }> {
  const devPk = devicePk(deviceId);
  const profile = await store.get({ pk: devPk, sk: SK.PROFILE }, { consistentRead: true });
  if (!profile || profile.status !== 'active') return { refreshed: false, count: 0 };

  const lastRefresh = typeof profile.lastRetentionRefreshMs === 'number' ? profile.lastRetentionRefreshMs : 0;
  if (lastRefresh > 0 && nowMs - lastRefresh < REFRESH_INTERVAL_MS) {
    return { refreshed: false, count: 0 };
  }

  const expireAt = Math.floor(nowMs / 1000) + RETENTION_TTL_SEC;
  const terraces = (await store.queryPrefix(devPk, 'TERR#', { consistentRead: true })).slice(0, MAX_TERRACES_REFRESH);
  const anns = (await store.queryPrefix(devPk, 'ANN#', { consistentRead: true })).slice(0, MAX_ANNOUNCEMENTS_REFRESH);

  const writer = new ItemWriter(store, overviewApiAllowList);
  // Update PROFILE directly (same key check ensures active status).
  await writer.transactWrite(
    deviceId,
    [
      {
        kind: 'update',
        key: { pk: devPk, sk: SK.PROFILE },
        itemType: 'PROFILE',
        set: { expireAt, lastRetentionRefreshMs: nowMs },
        condition: { equals: { status: 'active' } },
      },
    ],
    { allowWithoutProfileCheck: true },
  );

  const children: Array<{ sk: string; itemType: 'TERR#' | 'ANN#' }> = [
    ...terraces.map((t) => ({ sk: t.sk, itemType: 'TERR#' as const })),
    ...anns.map((a) => ({ sk: a.sk, itemType: 'ANN#' as const })),
  ];

  for (let i = 0; i < children.length; i += 25) {
    const batch = children.slice(i, i + 25);
    const actions: TxAction[] = [
      profileActiveCheck(deviceId),
      ...batch.map((c): TxAction => ({
        kind: 'update',
        key: { pk: devPk, sk: c.sk },
        itemType: c.itemType,
        set: { expireAt },
      })),
    ];
    await writer.transactWrite(deviceId, actions);
  }

  return { refreshed: true, count: 1 + children.length };
}

