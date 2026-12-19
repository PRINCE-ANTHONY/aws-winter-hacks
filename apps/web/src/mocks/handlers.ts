import { http, HttpResponse } from 'msw';
import { z } from 'zod';
import * as c from '@winterwise/contracts';
import { weatherClear } from '@winterwise/contracts/fixtures';
import { Device, applied, codes, day, fail, issue, minute, stale } from './state';
import { tripRoutes, trackerRoutes } from './journeys';

// Version 1.2 publishes schemas and an ApiClient, but no runtime endpoint registry.
// Check coverage against every required method, and parse both sides of each handler.
type Method = Exclude<keyof c.ApiClient, 'getTerrace'>;
export type MockOptions = {
  baseUrl?: string;
  now?: () => number;
  failures?: Partial<Record<Method, keyof typeof codes>>;
};
type Context = { device: Device; id: string; legId: string; url: URL; now: number };
const deleted = z.object({ deleted: z.boolean() });
export const list = <T>(map: Map<string, T>) => ({ items: [...map.values()] });

export function route<T extends z.ZodTypeAny, R extends z.ZodTypeAny>(
  verb: 'get' | 'post' | 'put' | 'delete',
  path: string,
  input: T,
  output: R,
  handle: (ctx: Context, body: z.output<T>) => z.input<R>,
  status = 200,
) {
  return { verb, path, input, output, handle, status };
}
export const empty = z.undefined();
export { deleted };

export function createHandlers({ baseUrl = '*', now = Date.now, failures = {} }: MockOptions = {}) {
  const devices = new Set<Device>();
  const receipts = new Map<string, c.DeletionStatusResponse>();
  function saveNotice(device: Device, fields: Partial<c.Announcement>, time: number) {
    const item = c.AnnouncementSchema.parse({
      ...fields,
      id: crypto.randomUUID(),
      receivedAtMs: time,
      comparisonStatus: 'unavailable',
      rev: 1,
    });
    device.notices.set(item.id, item);
    return item;
  }

  const routes = {
    createDevice: route('post', '/device', empty, c.CreateDeviceResponseSchema, (ctx) => {
      const device = new Device(ctx.now);
      devices.add(device);
      return device.session;
    }),
    refreshDevice: route(
      'post',
      '/device/refresh',
      c.RefreshDeviceRequestSchema,
      c.RefreshDeviceResponseSchema,
      (ctx, b) => {
        const device = [...devices].find(
          (d) => d.session.accessToken === b.accessToken || d.previous?.accessToken === b.accessToken,
        );
        if (!device) fail(401, 'Unknown device');
        const old = device.session.accessToken === b.accessToken ? device.session : device.previous!;
        if (
          ctx.now < old.refreshFromMs ||
          ctx.now >= old.refreshDeadlineMs ||
          old.renewalCredential !== b.renewalCredential ||
          old.renewalCredential === b.newRenewalCredential
        )
          fail(401, 'Invalid renewal');
        if (old === device.previous) {
          if (device.session.renewalCredential !== b.newRenewalCredential) fail(401, 'Renewal mismatch');
        } else {
          device.previous = old;
          device.session = {
            ...issue(ctx.now),
            deviceId: old.deviceId,
            renewalCredential: b.newRenewalCredential,
          };
        }
        return device.session;
      },
    ),
    deleteDevice: route(
      'delete',
      '/device',
      c.DeleteDeviceRequestSchema,
      c.DeleteDeviceResponseSchema,
      ({ device, now }, { receiptId }) => {
        if (receipts.has(receiptId)) fail(409, 'Receipt already used');
        devices.delete(device);
        receipts.set(receiptId, {
          receiptId,
          status: 'complete',
          step: 8,
          updatedAtMs: now,
          honestNotice: 'Synthetic cleanup complete',
        });
        return { receiptId, status: 'deleting' as const };
      },
      202,
    ),
    getDeletionStatus: route(
      'get',
      '/deletions/:id',
      empty,
      c.DeletionStatusResponseSchema,
      ({ id, now }) => {
        const receipt = receipts.get(id);
        return receipt && now < receipt.updatedAtMs + day ? receipt : fail(404, 'Unknown receipt');
      },
    ),
    updateSelection: route(
      'put',
      '/device/selection',
      c.UpdateSelectionRequestSchema,
      c.MutationOutcomeSchema,
      ({ device }, b) => {
        if (b.baseRev !== device.selectionRev) return stale(device.selectionRev);
        if (b.selectedTripId) device.trip(b.selectedTripId);
        device.selected = b.selectedTripId;
        return applied(device.session.deviceId, ++device.selectionRev);
      },
    ),
    getOverview: route('get', '/overview', empty, c.OverviewResponseSchema, ({ device: d, url, now }) => {
      const selectedTripId = d.selected && d.trips.has(d.selected) ? d.selected : null;
      const tripId = url.searchParams.get('tripId') || d.run?.tripId || selectedTripId;
      const isTracked = !!tripId && d.run?.tripId === tripId;
      return {
        selectedTripId,
        isTracked,
        serverTimeMs: now,
        resolvedTrip: isTracked ? d.run!.snapshot : tripId ? d.trip(tripId) : null,
        plan: isTracked ? d.run!.plan : tripId ? (d.plans.get(tripId) ?? null) : null,
        announcements: list(d.notices).items,
        terraces: list(d.terraces).items,
        weather: { ...weatherClear.snapshot, fetchedAtMs: now, source: 'Synthetic weather' },
        hourlyWeather: weatherClear.hourly,
      };
    }),
    listAnnouncements: route(
      'get',
      '/announcements',
      empty,
      c.ListAnnouncementsResponseSchema,
      ({ device }) => list(device.notices),
    ),
    createAnnouncement: route(
      'post',
      '/announcements',
      c.CreateAnnouncementRequestSchema,
      c.MutationOutcomeSchema,
      ({ device, now }, b) => applied(saveNotice(device, b, now).id, 1),
    ),
    updateAnnouncement: route(
      'put',
      '/announcements/:id',
      c.UpdateAnnouncementRequestSchema,
      c.MutationOutcomeSchema,
      ({ device, id }, b) => {
        const old = device.notices.get(id) ?? fail(404, 'Unknown notice');
        if (old.rev !== b.baseRev) return stale(old.rev);
        device.notices.set(id, c.AnnouncementSchema.parse({ ...old, ...b, rev: old.rev + 1 }));
        return applied(id, old.rev + 1);
      },
    ),
    deleteAnnouncement: route('delete', '/announcements/:id', empty, deleted, ({ device, id }) => ({
      deleted: device.notices.delete(id),
    })),
    listTerraces: route('get', '/terrace', empty, c.ListTerracesResponseSchema, ({ device }) =>
      list(device.terraces),
    ),
    upsertTerrace: route(
      'put',
      '/terrace',
      c.UpsertTerraceRequestSchema,
      c.MutationOutcomeSchema,
      ({ device, now }, b) => {
        const id = b.terrace.terraceId;
        const rev = device.terraces.get(id)?.rev ?? 0;
        if ((b.baseRev ?? 0) !== rev) return stale(rev);
        device.terraces.set(id, { ...b.terrace, rev: rev + 1, updatedAtMs: now });
        return applied(id, rev + 1);
      },
    ),
    deleteTerrace: route('delete', '/terrace/:id', empty, deleted, ({ device, id }) => ({
      deleted: device.terraces.delete(id),
    })),
    createVoiceUploadUrl: route(
      'post',
      '/voice/upload-url',
      c.VoiceUploadUrlRequestSchema,
      c.VoiceUploadUrlResponseSchema,
      ({ device, now }, b) => {
        if (!b.contentType.startsWith('audio/')) fail(422, 'Audio expected');
        const uploadId = crypto.randomUUID(),
          draftId = crypto.randomUUID();
        device.drafts.set(draftId, {
          draftId,
          uploadId,
          status: 'ready',
          createdAtMs: now,
          extractedFields: {},
        });
        return {
          uploadId,
          draftId,
          url: 'https://mock.invalid/upload',
          fields: {},
          expiresAtMs: now + 5 * minute,
        };
      },
    ),
    getAnnouncementDraft: route(
      'get',
      '/announcements/drafts/:id',
      empty,
      c.AnnouncementDraftSchema,
      ({ device, id }) => device.drafts.get(id) ?? fail(404, 'Unknown draft'),
    ),
    confirmAnnouncementDraft: route(
      'post',
      '/announcements/drafts/:id/confirm',
      c.ConfirmDraftRequestSchema,
      c.AnnouncementSchema,
      ({ device, id, now }, b) => {
        if (!device.drafts.delete(id)) fail(404, 'Unknown draft');
        return saveNotice(device, b, now);
      },
    ),
    ...tripRoutes(),
    ...trackerRoutes(),
  } satisfies Record<Method, unknown>;

  return (Object.keys(routes) as Method[]).map((name) => {
    const r = routes[name];
    const path = baseUrl.replace(/\/$/, '') + '/v1' + r.path;
    return http[r.verb](path, async ({ request, params }) => {
      try {
        const time = now();
        const device = [...devices].find(
          (d) => request.headers.get('authorization') === 'Bearer ' + d.session.accessToken,
        );
        if (
          !['createDevice', 'refreshDevice', 'getDeletionStatus'].includes(name) &&
          (!device || time >= device.session.expiresAtMs)
        )
          fail(401, 'Device token required');
        const forced = failures[name];
        if (forced) fail(forced, 'Synthetic error');
        const raw = await request.text();
        let body: unknown;
        try {
          body = raw ? JSON.parse(raw) : undefined;
        } catch {
          fail(400, 'Invalid JSON');
        }
        const parsed = r.input.safeParse(body);
        if (!parsed.success) fail(422, 'Invalid request');
        const ctx = {
          device: device!,
          id: String(params.id),
          legId: String(params.legId),
          now: time,
          url: new URL(request.url),
        };
        const invoke = () => r.handle(ctx, parsed.data as never);
        const mutation =
          parsed.data && 'clientMutationId' in parsed.data ? parsed.data.clientMutationId : undefined;
        let result: unknown;
        if (device && mutation && name !== 'duplicateTrip') {
          const key = JSON.stringify([request.method, ctx.url.pathname, parsed.data]);
          const prior = device.receipts.get(mutation);
          if (prior && prior.expires > time) {
            if (prior.key !== key) fail(409, 'Mutation ID reused');
            const { id, revision } = prior;
            if (name === 'createTrip') result = { trip: device.trip(id), replayed: true };
            else if (name === 'commitChoice')
              result = {
                plan: device.plans.get(id) ?? fail(409, 'Plan invalidated'),
                applied: true,
                replayed: true,
              };
            else if (name === 'confirmAnnouncementDraft')
              result = device.notices.get(id) ?? fail(404, 'Notice deleted');
            else result = { replayed: true, id, revision };
          } else {
            const value = invoke();
            result = value;
            const receipt =
              'trip' in value
                ? applied(value.trip.tripId, value.trip.rev)
                : 'plan' in value && value.plan
                  ? applied(value.plan.tripId, value.plan.planRevision)
                  : 'rev' in value && 'id' in value
                    ? applied(value.id, value.rev)
                    : 'revision' in value
                      ? value
                      : null;
            if (receipt)
              device.receipts.set(mutation, {
                key,
                id: receipt.id,
                revision: receipt.revision,
                expires: time + 7 * day,
              });
          }
        } else result = invoke();
        return HttpResponse.json(r.output.parse(result), {
          status: r.status,
          headers: { 'Cache-Control': 'no-store' },
        });
      } catch (error) {
        if (error instanceof c.ApiClientError)
          return HttpResponse.json(error.envelope, { status: error.status });
        return HttpResponse.json(
          c.ErrorEnvelopeSchema.parse({
            error: { code: 'INTERNAL_ERROR', message: 'Mock response failed validation' },
          }),
          { status: 500 },
        );
      }
    });
  });
}
