import { z } from 'zod';
import {
  AnnouncementDraftSchema,
  AnnouncementSchema,
  EpochMsSchema,
  HourlyWeatherSchema,
  PlanSchema,
  ReceiptStatusSchema,
  TerraceSchema,
  TripSchema,
  WeatherSnapshotSchema,
} from '../domain';
import { MutationMetaSchema } from './common';

// POST /v1/device
export const CreateDeviceResponseSchema = z.object({
  deviceId: z.string().min(1),
  accessToken: z.string().min(1),
  renewalCredential: z.string().min(1),
  issuedAtMs: EpochMsSchema,
  expiresAtMs: EpochMsSchema,
  refreshFromMs: EpochMsSchema,
  refreshDeadlineMs: EpochMsSchema,
});

// POST /v1/device/refresh
export const RefreshDeviceRequestSchema = z.object({
  accessToken: z.string().min(1),
  renewalCredential: z.string().min(1),
  newRenewalCredential: z.string().min(16).max(256),
});

export const RefreshDeviceResponseSchema = z.object({
  accessToken: z.string().min(1),
  issuedAtMs: EpochMsSchema,
  expiresAtMs: EpochMsSchema,
  refreshFromMs: EpochMsSchema,
  refreshDeadlineMs: EpochMsSchema,
});

// DELETE /v1/device
export const DeleteDeviceRequestSchema = z.object({
  receiptId: z.string().regex(/^[a-f0-9]{32}$/i, 'receiptId must be a 128-bit hex string'),
});

export const DeleteDeviceResponseSchema = z.object({
  receiptId: z.string().min(1),
  status: ReceiptStatusSchema,
});

// GET /v1/deletions/{receiptId}
export const DeletionStatusResponseSchema = z.object({
  receiptId: z.string().min(1),
  status: ReceiptStatusSchema,
  step: z.number().int().min(0).max(8),
  updatedAtMs: EpochMsSchema,
  honestNotice: z.string(),
});

// PUT /v1/device/selection
export const UpdateSelectionRequestSchema = MutationMetaSchema.extend({
  selectedTripId: z.string().min(1).nullable(),
});

// GET /v1/overview?tripId=
export const OverviewResponseSchema = z.object({
  selectedTripId: z.string().nullable(),
  resolvedTrip: TripSchema.nullable(),
  plan: PlanSchema.nullable(),
  isTracked: z.boolean(),
  weather: WeatherSnapshotSchema.nullable(),
  /** Optional preceding-hour UTC series for SunSide & DhoopShift (H REQ-1, CONTRACT_VERSION 1.2.0). */
  hourlyWeather: z.array(HourlyWeatherSchema).optional(),
  announcements: z.array(AnnouncementSchema),
  terraces: z.array(TerraceSchema),
  serverTimeMs: EpochMsSchema,
});

// CRUD /v1/announcements
export const CreateAnnouncementRequestSchema = MutationMetaSchema.omit({ baseRev: true }).extend({
  baseRev: z.number().int().min(0).optional(),
  originalText: z.string().min(1).max(8000),
  source: z.string().min(1).max(200),
  author: z.string().max(200).optional(),
  publishedAtMs: EpochMsSchema.optional(),
  deadlineMs: EpochMsSchema.optional(),
  importance: z.enum(['low', 'normal', 'high', 'critical']).default('normal'),
  userNotes: z.string().max(2000).optional(),
  extractedFields: z.record(z.string(), z.unknown()).optional(),
});

export const UpdateAnnouncementRequestSchema = MutationMetaSchema.extend({
  userNotes: z.string().max(2000).optional(),
  importance: z.enum(['low', 'normal', 'high', 'critical']).optional(),
  deadlineMs: EpochMsSchema.optional(),
  extractedFields: z.record(z.string(), z.unknown()).optional(),
});

export const ListAnnouncementsResponseSchema = z.object({
  items: z.array(AnnouncementSchema),
});

// CRUD /v1/terrace
export const UpsertTerraceRequestSchema = MutationMetaSchema.omit({ baseRev: true }).extend({
  baseRev: z.number().int().min(0).optional(),
  terrace: TerraceSchema.omit({ rev: true, updatedAtMs: true }),
});

export const ListTerracesResponseSchema = z.object({
  items: z.array(TerraceSchema),
});

// Voice stretch
export const VoiceUploadUrlRequestSchema = z.object({
  contentType: z.string().min(1),
  sizeBytes: z.number().int().min(1).max(5_000_000),
});

export const VoiceUploadUrlResponseSchema = z.object({
  uploadId: z.string().min(1),
  draftId: z.string().min(1),
  url: z.string().url(),
  fields: z.record(z.string(), z.string()),
  expiresAtMs: EpochMsSchema,
});

export const ConfirmDraftRequestSchema = MutationMetaSchema.omit({ baseRev: true }).extend({
  originalText: z.string().min(1).max(8000),
  source: z.string().min(1).max(200),
});

export { AnnouncementDraftSchema, AnnouncementSchema, TerraceSchema };

export type CreateDeviceResponse = z.infer<typeof CreateDeviceResponseSchema>;
export type RefreshDeviceRequest = z.infer<typeof RefreshDeviceRequestSchema>;
export type RefreshDeviceResponse = z.infer<typeof RefreshDeviceResponseSchema>;
export type DeleteDeviceRequest = z.infer<typeof DeleteDeviceRequestSchema>;
export type DeleteDeviceResponse = z.infer<typeof DeleteDeviceResponseSchema>;
export type DeletionStatusResponse = z.infer<typeof DeletionStatusResponseSchema>;
export type UpdateSelectionRequest = z.infer<typeof UpdateSelectionRequestSchema>;
export type OverviewResponse = z.infer<typeof OverviewResponseSchema>;
export type CreateAnnouncementRequest = z.infer<typeof CreateAnnouncementRequestSchema>;
export type UpdateAnnouncementRequest = z.infer<typeof UpdateAnnouncementRequestSchema>;
export type ListAnnouncementsResponse = z.infer<typeof ListAnnouncementsResponseSchema>;
export type UpsertTerraceRequest = z.infer<typeof UpsertTerraceRequestSchema>;
export type ListTerracesResponse = z.infer<typeof ListTerracesResponseSchema>;
export type VoiceUploadUrlRequest = z.infer<typeof VoiceUploadUrlRequestSchema>;
export type VoiceUploadUrlResponse = z.infer<typeof VoiceUploadUrlResponseSchema>;
export type ConfirmDraftRequest = z.infer<typeof ConfirmDraftRequestSchema>;

