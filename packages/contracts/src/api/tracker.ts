import { z } from 'zod';
import {
  AlternativeOptionSchema,
  EpochMsSchema,
  NonNegMinutesSchema,
  PlanSwitchSchema,
  ProbabilityBandLabelSchema,
  ProgressItemSchema,
  RunStateSchema,
  TrackItemSchema,
} from '../domain';
import { MutationMetaSchema } from './common';

// POST /v1/fogmode/{id}/start (no MUT marker; idempotent)
export const StartFogModeRequestSchema = z.object({
  expectedInputRevision: z.number().int().min(0),
  expectedPlanRevision: z.number().int().min(0),
});

export const StartFogModeResponseSchema = z.object({
  tripId: z.string().min(1),
  generation: z.number().int().min(0),
  epoch: z.number().int().min(0),
  state: RunStateSchema.shape.state,
  slotId: z.number().int().min(1).max(5).optional(),
});

// POST /v1/fogmode/{id}/stop
export const StopFogModeResponseSchema = z.object({
  tripId: z.string().min(1),
  stopped: z.boolean(),
  reason: z.string().optional(),
});

// POST /v1/fogmode/{id}/switch
export const SwitchPlanRequestSchema = z.object({
  alternativeId: z.string().min(1),
  stopIds: z.array(z.string()).default([]),
  timetableRef: z.string().optional(),
  fallbackId: z.string().optional(),
  confirmed: z.literal(true),
});

export const SwitchPlanResponseSchema = z.object({
  planSwitch: PlanSwitchSchema,
  epoch: z.number().int().min(1),
});

// POST /v1/fogmode/{id}/undo
export const UndoSwitchResponseSchema = z.object({
  tripId: z.string().min(1),
  epoch: z.number().int().min(0),
});

// GET /v1/fogmode/{id}/status
export const FogModeStatusResponseSchema = z.object({
  tripId: z.string().min(1),
  active: z.boolean(),
  state: RunStateSchema.shape.state.nullable(),
  generation: z.number().int().min(0).nullable(),
  epoch: z.number().int().min(0).nullable(),
  band: ProbabilityBandLabelSchema.nullable(),
  /** Present only when dominant source is live feed or fresh manual report (spec 8.3). */
  pRounded5: z.number().int().min(0).max(100).nullable(),
  bandOnly: z.boolean(),
  sourceLabel: z.string(),
  dataAgeMin: NonNegMinutesSchema.nullable(),
  heartbeatAtMs: EpochMsSchema.nullable(),
  stopReason: z.string().nullable(),
  progress: ProgressItemSchema.nullable(),
  tracks: z.array(TrackItemSchema),
  alternatives: z.array(AlternativeOptionSchema),
  alternativesStatus: z.enum(['ok', 'no_matches', 'provider_failure']).default('ok'),
});

// PUT /v1/trips/{id}/progress (manual / foreground GPS correction)
export const UpdateProgressRequestSchema = MutationMetaSchema.extend({
  legId: z.string().min(1),
  eventTimeMs: EpochMsSchema,
  elapsedMin: NonNegMinutesSchema.optional(),
  source: z.enum(['manual', 'gps']).default('manual'),
});

// POST /v1/trips/{id}/legs/{legId}/report (manual delay report; bumps RUN.manualRev)
export const ReportLegDelayRequestSchema = MutationMetaSchema.extend({
  eventTimeMs: EpochMsSchema,
  reportedLateMin: NonNegMinutesSchema.optional(),
  stationaryMin: NonNegMinutesSchema.optional(),
  note: z.string().max(400).optional(),
});

// POST /v1/push/subscribe
export const SubscribePushRequestSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
});

export const SubscribePushResponseSchema = z.object({
  id: z.string().min(1),
  subscribed: z.literal(true),
});

export type StartFogModeRequest = z.infer<typeof StartFogModeRequestSchema>;
export type StartFogModeResponse = z.infer<typeof StartFogModeResponseSchema>;
export type StopFogModeResponse = z.infer<typeof StopFogModeResponseSchema>;
export type SwitchPlanRequest = z.infer<typeof SwitchPlanRequestSchema>;
export type SwitchPlanResponse = z.infer<typeof SwitchPlanResponseSchema>;
export type UndoSwitchResponse = z.infer<typeof UndoSwitchResponseSchema>;
export type FogModeStatusResponse = z.infer<typeof FogModeStatusResponseSchema>;
export type UpdateProgressRequest = z.infer<typeof UpdateProgressRequestSchema>;
export type ReportLegDelayRequest = z.infer<typeof ReportLegDelayRequestSchema>;
export type SubscribePushRequest = z.infer<typeof SubscribePushRequestSchema>;
export type SubscribePushResponse = z.infer<typeof SubscribePushResponseSchema>;

