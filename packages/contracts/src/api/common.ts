import { z } from 'zod';

export const ApiErrorCodeSchema = z.enum([
  'BAD_REQUEST',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'REPLAN_REQUIRED',
  'GONE',
  'UNPROCESSABLE_ENTITY',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
  'SERVICE_UNAVAILABLE',
]);

export const ErrorEnvelopeSchema = z.object({
  error: z.object({
    code: ApiErrorCodeSchema.or(z.string().min(1)),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});

export const MutationMetaSchema = z.object({
  clientMutationId: z.string().min(1).max(128),
  baseRev: z.number().int().min(0),
});

export const AppliedMutationResponseSchema = z.object({
  applied: z.literal(true),
  replayed: z.boolean().optional(),
  id: z.string().min(1),
  revision: z.number().int().min(0),
});

export const ReplayResponseSchema = z.object({
  replayed: z.literal(true),
  id: z.string().min(1),
  revision: z.number().int().min(0),
});

export const StaleWriteResponseSchema = z.object({
  applied: z.literal(false),
  reason: z.literal('stale'),
  currentRev: z.number().int().min(0),
});

export const MutationOutcomeSchema = z.union([
  AppliedMutationResponseSchema,
  ReplayResponseSchema,
  StaleWriteResponseSchema,
]);

export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;
export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;
export type MutationMeta = z.infer<typeof MutationMetaSchema>;
export type AppliedMutationResponse = z.infer<typeof AppliedMutationResponseSchema>;
export type ReplayResponse = z.infer<typeof ReplayResponseSchema>;
export type StaleWriteResponse = z.infer<typeof StaleWriteResponseSchema>;
export type MutationOutcome = z.infer<typeof MutationOutcomeSchema>;

