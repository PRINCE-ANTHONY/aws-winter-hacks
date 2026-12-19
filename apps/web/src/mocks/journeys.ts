import * as c from '@winterwise/contracts';
import { weatherFactor } from '@winterwise/core';
import { route, deleted, empty, list } from './handlers';
import { applied, fail, minute, stale } from './state';

export function tripRoutes() {
  return {
    listTrips: route('get', '/trips', empty, c.ListTripsResponseSchema, ({ device }) => list(device.trips)),
    createTrip: route(
      'post',
      '/trips',
      c.CreateTripRequestSchema,
      c.CreateTripResponseSchema,
      ({ device, now }, b) => ({ trip: device.createTrip(b, now) }),
    ),
    getTrip: route('get', '/trips/:id', empty, c.TripSchema, ({ device, id }) => device.trip(id)),
    updateTrip: route(
      'put',
      '/trips/:id',
      c.UpdateTripRequestSchema,
      c.MutationOutcomeSchema,
      ({ device, id }, b) => device.revise(id, b),
    ),
    replaceLegs: route(
      'put',
      '/trips/:id/legs',
      c.ReplaceLegsRequestSchema,
      c.MutationOutcomeSchema,
      ({ device, id }, b) => device.revise(id, b),
    ),
    deleteTrip: route('delete', '/trips/:id', empty, deleted, ({ device, id }) => {
      if (device.run?.tripId === id) device.run = undefined;
      device.plans.delete(id);
      return { deleted: device.trips.delete(id) };
    }),
    duplicateTrip: route(
      'post',
      '/trips/:id/duplicate',
      c.DuplicateTripRequestSchema,
      c.CreateTripResponseSchema,
      ({ device, id, now }, b) => ({
        trip: device.createTrip(
          { ...device.trip(id), targetMs: b.newTargetMs, expectedReturnMs: undefined },
          now,
        ),
      }),
    ),
    getTripTraffic: route(
      'get',
      '/trips/:id/traffic',
      empty,
      c.TripTrafficResponseSchema,
      ({ device, id, now }) => ({
        tripId: device.trip(id).tripId,
        fetchedAtMs: now,
        summaryDurationMin: null,
        source: 'unavailable' as const,
        quality: 'unavailable' as const,
      }),
    ),
    computePlan: route(
      'post',
      '/fogbudget/plan',
      c.ComputePlanRequestSchema,
      c.ComputePlanResponseSchema,
      ({ device, now }, b) => {
        const t = device.trip(b.tripId);
        const { visibilityMetres, pm25, fetchedAtMs } = b.weatherSnapshot;
        if (now - fetchedAtMs > 60 * minute) fail(422, 'Refresh the weather');
        const { w, quality } = weatherFactor(visibilityMetres, pm25);
        const cutoff = t.targetMs - t.campusBufferMin * minute;
        const departure = cutoff - 35 * minute;
        const value = c.ComputePlanResponseSchema.parse({
          tripId: t.tripId,
          inputRevision: t.inputRevision,
          planRevision: t.planRevision,
          seed: 'mock-campus',
          w,
          wQuality: quality,
          outcome: departure > now ? 'OK' : 'EMPTY_WINDOW',
          threshold: b.threshold,
          chosenDepartureMs: departure > now ? departure : null,
          leaveBy: { '0.5': departure, '0.8': departure, '0.95': departure },
          windowMs: [Math.max(now, cutoff - 120 * minute), cutoff],
          label: 'Synthetic 07:55 campus example',
          converged: true,
          approximate: false,
          legFetchTimesMs: {},
          signedScenario: crypto.randomUUID(),
          scenarioExpiresAtMs: now + 10 * minute,
        });
        device.scenarios.set(value.signedScenario, { ...value, direction: b.direction });
        return value;
      },
    ),
    commitChoice: route(
      'put',
      '/trips/:id/choice',
      c.CommitChoiceRequestSchema,
      c.CommitChoiceResponseSchema,
      ({ device, id, now }, b) => {
        const t = device.trip(id, true);
        const scenario = b.manualChoice ? undefined : device.scenarios.get(b.signedScenario ?? '');
        if (
          !b.manualChoice &&
          (!scenario ||
            scenario.tripId !== id ||
            scenario.scenarioExpiresAtMs <= now ||
            scenario.inputRevision !== t.inputRevision)
        )
          fail(409, 'Plan again', 'REPLAN_REQUIRED');
        if (t.inputRevision !== b.expectedInputRevision || t.planRevision !== b.expectedPlanRevision)
          fail(409, 'Plan changed');
        const plan = c.PlanSchema.parse({
          tripId: id,
          inputRevision: t.inputRevision,
          planRevision: t.planRevision + 1,
          direction: scenario?.direction ?? 'outbound',
          dataTimeMs: now,
          modelVersion: c.MODEL_VERSION,
          chosenDepartureMs: b.chosenDepartureMs,
          manualChoice: b.manualChoice,
          expectedReturnMs: b.expectedReturnMs ?? t.expectedReturnMs,
          qualityLabel: scenario?.label ?? 'Manual',
          w: scenario?.w ?? 0,
          wQuality: scenario?.wQuality ?? 'none',
          seed: scenario?.seed ?? 'manual',
        });
        device.trips.set(id, { ...t, planRevision: plan.planRevision });
        device.plans.set(id, plan);
        return { applied: true, plan };
      },
    ),
    getPlan: route('get', '/trips/:id/plan', empty, c.GetPlanResponseSchema, ({ device, id }) => ({
      plan: device.plans.get(device.trip(id).tripId) ?? null,
    })),
  };
}

export function trackerRoutes() {
  return {
    startFogMode: route(
      'post',
      '/fogmode/:id/start',
      c.StartFogModeRequestSchema,
      c.StartFogModeResponseSchema,
      ({ device, id }, b) => {
        const snapshot = device.trip(id);
        const plan = device.plans.get(id) ?? fail(409, 'Commit a plan first');
        if (
          plan.planRevision !== b.expectedPlanRevision ||
          plan.inputRevision !== b.expectedInputRevision ||
          (device.run && device.run.tripId !== id)
        )
          fail(409, 'Tracking conflict');
        device.run ??= {
          tripId: id,
          generation: ++device.generation,
          epoch: 0,
          tracks: new Map(),
          revisions: new Map(),
          snapshot,
          plan,
        };
        return {
          tripId: id,
          generation: device.run.generation,
          epoch: device.run.epoch,
          state: 'ACTIVE' as const,
        };
      },
    ),
    stopFogMode: route('post', '/fogmode/:id/stop', empty, c.StopFogModeResponseSchema, ({ device, id }) => {
      if (device.run?.tripId === id) device.run = undefined;
      return { tripId: id, stopped: true };
    }),
    switchFogMode: route(
      'post',
      '/fogmode/:id/switch',
      c.SwitchPlanRequestSchema,
      c.SwitchPlanResponseSchema,
      ({ device, id, now }, b) => {
        const r = device.active(id);
        const previousEpoch = r.epoch++;
        r.progress = undefined;
        r.tracks.clear();
        return {
          epoch: r.epoch,
          planSwitch: {
            ...b,
            tripId: id,
            generation: r.generation,
            epoch: r.epoch,
            previousEpoch,
            createdAtMs: now,
          },
        };
      },
    ),
    undoFogMode: route('post', '/fogmode/:id/undo', empty, c.UndoSwitchResponseSchema, ({ device, id }) => ({
      tripId: id,
      epoch: ++device.active(id).epoch,
    })),
    getFogModeStatus: route(
      'get',
      '/fogmode/:id/status',
      empty,
      c.FogModeStatusResponseSchema,
      ({ device, id, now }) => {
        device.trip(id);
        const r = device.run?.tripId === id ? device.run : undefined;
        return {
          tripId: id,
          active: !!r,
          state: r ? ('ACTIVE' as const) : null,
          generation: r?.generation ?? null,
          epoch: r?.epoch ?? null,
          band: null,
          pRounded5: null,
          bandOnly: true,
          sourceLabel: 'Synthetic schedule only',
          dataAgeMin: null,
          heartbeatAtMs: r ? now : null,
          stopReason: null,
          progress: r?.progress ?? null,
          tracks: r ? [...r.tracks.values()] : [],
          alternatives: [],
          alternativesStatus: 'no_matches' as const,
        };
      },
    ),
    updateProgress: route(
      'put',
      '/trips/:id/progress',
      c.UpdateProgressRequestSchema,
      c.MutationOutcomeSchema,
      ({ device, id }, b) => {
        const r = device.active(id);
        const rev = r.revisions.get('progress') ?? 0;
        if (rev !== b.baseRev) return stale(rev);
        r.progress = { tripId: id, generation: r.generation, epoch: r.epoch, manual: b };
        r.revisions.set('progress', rev + 1);
        return applied(id, rev + 1);
      },
    ),
    reportLegDelay: route(
      'post',
      '/trips/:id/legs/:legId/report',
      c.ReportLegDelayRequestSchema,
      c.MutationOutcomeSchema,
      ({ device, id, legId }, b) => {
        const r = device.active(id);
        const rev = r.revisions.get('leg:' + legId) ?? 0;
        if (rev !== b.baseRev) return stale(rev);
        r.tracks.set(legId, {
          tripId: id,
          legId,
          generation: r.generation,
          epoch: r.epoch,
          manual: { ...b, source: 'manual' },
        });
        r.revisions.set('leg:' + legId, rev + 1);
        return applied(legId, rev + 1);
      },
    ),
    subscribePush: route(
      'post',
      '/push/subscribe',
      c.SubscribePushRequestSchema,
      c.SubscribePushResponseSchema,
      ({ device }, b) => {
        const id =
          [...device.subscriptions].find(([, url]) => url === b.endpoint)?.[0] ?? crypto.randomUUID();
        device.subscriptions.set(id, b.endpoint);
        return { id, subscribed: true as const };
      },
    ),
    deletePushSubscription: route('delete', '/push/:id', empty, deleted, ({ device, id }) => ({
      deleted: device.subscriptions.delete(id),
    })),
  };
}
