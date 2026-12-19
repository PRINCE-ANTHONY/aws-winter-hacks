import { z } from 'zod';
import {
  DirectionSchema,
  EpochMsSchema,
  LegDefSchema,
  PlanSchema,
  TransferSchema,
  TripSchema,
  WeatherSnapshotSchema,
} from '../domain';
import { MutationMetaSchema } from './common';

// GET /v1/trips
export const ListTripsResponseSchema = z.object({
  items: z.array(TripSchema),
});

// POST /v1/trips
export const CreateTripRequestSchema = z.object({
  clientMutationId: z.string().min(1).max(128),
  tempId: z.string().optional(),
  name: z.string().min(1).max(120),
  timeZone: z.string().min(1).max(64),
  targetMs: EpochMsSchema,
  campusBufferMin: z.number().finite().min(0).max(60),
  marginMin: z.number().finite().min(0).max(15).default(0),
  usualCommuteMin: z.number().finite().min(1).max(300).optional(),
  expectedReturnMs: EpochMsSchema.optional(),
  terraceId: z.string().min(1).max(64).optional(),
  outboundLegs: z.array(LegDefSchema).max(12).default([]),
  returnLegs: z.array(LegDefSchema).max(12).default([]),
  transfers: z.array(TransferSchema).default([]),
});

export const CreateTripResponseSchema = z.object({
  trip: TripSchema,
  replayed: z.boolean().optional(),
});

// PUT /v1/trips/{id}
export const UpdateTripRequestSchema = MutationMetaSchema.extend({
  name: z.string().min(1).max(120).optional(),
  timeZone: z.string().min(1).max(64).optional(),
  targetMs: EpochMsSchema.optional(),
  campusBufferMin: z.number().finite().min(0).max(60).optional(),
  marginMin: z.number().finite().min(0).max(15).optional(),
  usualCommuteMin: z.number().finite().min(1).max(300).optional(),
  expectedReturnMs: EpochMsSchema.nullable().optional(),
  terraceId: z.string().min(1).max(64).nullable().optional(),
  transfers: z.array(TransferSchema).optional(),
});

// PUT /v1/trips/{id}/legs
export const ReplaceLegsRequestSchema = MutationMetaSchema.extend({
  outboundLegs: z.array(LegDefSchema).max(12),
  returnLegs: z.array(LegDefSchema).max(12),
  transfers: z.array(TransferSchema).default([]),
});

// POST /v1/trips/{id}/duplicate
export const DuplicateTripRequestSchema = z.object({
  clientMutationId: z.string().min(1).max(128).optional(),
  newTargetMs: EpochMsSchema,
});

// GET /v1/trips/{id}/traffic (ephemeral, never persisted in DynamoDB)
export const TripTrafficResponseSchema = z.object({
  tripId: z.string().min(1),
  fetchedAtMs: EpochMsSchema,
  summaryDurationMin: z.number().finite().min(0).nullable(),
  source: z.enum(['google_routes_best_guess', 'unavailable']),
  quality: z.enum(['fresh', 'stale', 'unavailable']),
});

// POST /v1/fogbudget/plan (NOT a mutation; returns signed 10-min scenario in memory only)
export const ComputePlanRequestSchema = z.object({
  tripId: z.string().min(1),
  direction: DirectionSchema.default('outbound'),
  threshold: z.union([z.literal(0.5), z.literal(0.8), z.literal(0.95)]).default(0.95),
  weatherSnapshot: WeatherSnapshotSchema,
});

export const ComputePlanResponseSchema = z.object({
  tripId: z.string().min(1),
  inputRevision: z.number().int().min(0),
  planRevision: z.number().int().min(0),
  seed: z.string().min(1),
  w: z.number().finite().min(0).max(0.5),
  wQuality: z.enum(['full', 'partial', 'none']),
  outcome: z.enum([
    'OK',
    'LEAVE_NOW',
    'MARGIN_UNMET',
    'TARGET_UNMET',
    'INDETERMINATE',
    'NO_SERVICE',
    'NO_DATA',
    'EMPTY_WINDOW',
  ]),
  threshold: z.union([z.literal(0.5), z.literal(0.8), z.literal(0.95)]),
  chosenDepartureMs: EpochMsSchema.nullable(),
  leaveBy: z.object({
    '0.5': EpochMsSchema.nullable(),
    '0.8': EpochMsSchema.nullable(),
    '0.95': EpochMsSchema.nullable(),
  }),
  windowMs: z.tuple([EpochMsSchema, EpochMsSchema]),
  label: z.string(),
  converged: z.boolean(),
  approximate: z.boolean(),
  legFetchTimesMs: z.record(z.string(), EpochMsSchema),
  /** Opaque signed 10-minute scenario holding ephemeral road (m, M); memory only (spec 7.2, 11.5). */
  signedScenario: z.string().min(1),
  scenarioExpiresAtMs: EpochMsSchema,
});

// PUT /v1/trips/{id}/choice (commits choice to PLAN with inputRevision + planRevision)
export const CommitChoiceRequestSchema = z.object({
  clientMutationId: z.string().min(1).max(128),
  expectedInputRevision: z.number().int().min(0),
  expectedPlanRevision: z.number().int().min(0),
  chosenDepartureMs: EpochMsSchema,
  manualChoice: z.boolean().default(false),
  signedScenario: z.string().min(1).optional(),
  expectedReturnMs: EpochMsSchema.optional(),
});

export const CommitChoiceResponseSchema = z.object({
  applied: z.boolean(),
  replayed: z.boolean().optional(),
  plan: PlanSchema,
});

// GET /v1/trips/{id}/plan
export const GetPlanResponseSchema = z.object({
  plan: PlanSchema.nullable(),
});

export type ListTripsResponse = z.infer<typeof ListTripsResponseSchema>;
export type CreateTripRequest = z.infer<typeof CreateTripRequestSchema>;
export type CreateTripResponse = z.infer<typeof CreateTripResponseSchema>;
export type UpdateTripRequest = z.infer<typeof UpdateTripRequestSchema>;
export type ReplaceLegsRequest = z.infer<typeof ReplaceLegsRequestSchema>;
export type DuplicateTripRequest = z.infer<typeof DuplicateTripRequestSchema>;
export type TripTrafficResponse = z.infer<typeof TripTrafficResponseSchema>;
export type ComputePlanRequest = z.infer<typeof ComputePlanRequestSchema>;
export type ComputePlanResponse = z.infer<typeof ComputePlanResponseSchema>;
export type CommitChoiceRequest = z.infer<typeof CommitChoiceRequestSchema>;
export type CommitChoiceResponse = z.infer<typeof CommitChoiceResponseSchema>;
export type GetPlanResponse = z.infer<typeof GetPlanResponseSchema>;

