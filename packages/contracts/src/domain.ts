import { z } from 'zod';

// --- Primitives & shared enums ---

export const EpochMsSchema = z.number().int().finite();
export const NonNegMinutesSchema = z.number().finite().min(0);
export const DirectionSchema = z.enum(['outbound', 'return']);
export const LegModeSchema = z.enum(['walk', 'car', 'auto', 'two_wheeler', 'bus', 'metro', 'train']);
export const LegSourceSchema = z.enum(['road_drive', 'walk', 'gtfs_bus', 'live_eta_bus', 'metro', 'train', 'headway_only']);
export const DataQualitySchema = z.enum(['full', 'partial', 'none', 'schedule_only', 'estimated', 'unavailable', 'unknown']);
export const FreshnessSchema = z.enum(['fresh', 'stale', 'lost']);
export const MovementSchema = z.enum(['moving', 'stationary', 'unknown']);
export const ScheduleStateSchema = z.enum(['on_time', 'delayed', 'unknown']);
export const ObservationSourceSchema = z.enum(['official_live', 'app_live', 'manual', 'cached', 'scheduled']);
export const DeviceStatusSchema = z.enum(['active', 'deleting']);
export const RunLifecycleStateSchema = z.enum(['STARTING', 'ACTIVE', 'STOPPING', 'STOPPED', 'FAILED']);
export const DeliveryStatusSchema = z.enum(['PENDING', 'SENDING', 'SENT', 'FAILED', 'EXPIRED', 'CANCELLED']);
export const ReceiptStatusSchema = z.enum(['deleting', 'complete']);
export const ProbabilityBandLabelSchema = z.enum(['At risk', 'Tight', 'On track']);

export const LatLngSchema = z.object({
  lat: z.number().finite().min(-90).max(90),
  lon: z.number().finite().min(-180).max(180),
});

export const TransferSchema = z
  .object({
    fromLegId: z.string().min(1),
    toLegId: z.string().min(1),
    minMin: NonNegMinutesSchema,
    typMin: NonNegMinutesSchema,
    maxMin: NonNegMinutesSchema,
    headwayMin: NonNegMinutesSchema.optional(),
    confirmedHoldUntilMs: EpochMsSchema.optional(),
  })
  .refine((t) => t.minMin <= t.typMin && t.typMin <= t.maxMin, {
    message: 'Transfer triple must satisfy 0 <= minMin <= typMin <= maxMin',
  });

export const LegDefSchema = z.object({
  legId: z.string().min(1).max(64),
  direction: DirectionSchema,
  order: z.number().int().min(0).max(11),
  mode: LegModeSchema,
  source: LegSourceSchema,
  label: z.string().min(1).max(120),
  fromPlaceId: z.string().min(1).max(128).optional(),
  toPlaceId: z.string().min(1).max(128).optional(),
  fromStopId: z.string().min(1).max(64).optional(),
  toStopId: z.string().min(1).max(64).optional(),
  fromCoord: LatLngSchema.optional(),
  toCoord: LatLngSchema.optional(),
  routeRef: z.string().min(1).max(64).optional(),
  /** Manual / scheduled duration hint in minutes (user-supplied or licensed GTFS, never Google-persisted). */
  scheduledDurationMin: NonNegMinutesSchema.optional(),
  /** Road legs: ephemeral in-memory bounds only; NEVER persisted in DynamoDB (spec 11.5). */
  ephemeralM: NonNegMinutesSchema.optional(),
  ephemeralMaxM: NonNegMinutesSchema.optional(),
  /** Live bus remaining ETA in minutes (ephemeral / live feed). */
  liveEtaMin: NonNegMinutesSchema.optional(),
  /** Headway in minutes for headway-only legs. */
  headwayMin: NonNegMinutesSchema.optional(),
  operatingWindowMs: z.tuple([EpochMsSchema, EpochMsSchema]).optional(),
  /** Rail delay triangular parameters (min=0, typ, max) in minutes. */
  delayTypMin: NonNegMinutesSchema.optional(),
  delayMaxMin: NonNegMinutesSchema.optional(),
  /** Scheduled dwell stops / underground flag for SunSide. */
  underground: z.boolean().optional(),
  headingDeg: z.number().finite().min(0).max(360).optional(),
  lengthMeters: z.number().finite().min(0).optional(),
  /** Whether road-drive bus factor f=1.5 applies (only on raw DRIVE). */
  busRawDriveFactor: z.boolean().optional(),
  /** Optional dated stops/scheduled arrival for tracker assumed progress. */
  scheduledStartMs: EpochMsSchema.optional(),
  scheduledEndMs: EpochMsSchema.optional(),
});

export const DatedDeparturesSchema = z
  .object({
    legId: z.string().min(1),
    serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    departuresMs: z.array(EpochMsSchema),
    /** Optional per-departure scheduled arrival instants (REQ-1 from Z). */
    arrivalsMs: z.array(EpochMsSchema).optional(),
    coverageEndMs: EpochMsSchema,
    source: z.enum(['gtfs_static', 'replay', 'manual']).default('gtfs_static'),
  })
  .refine(
    (d) =>
      d.arrivalsMs === undefined ||
      (d.arrivalsMs.length === d.departuresMs.length && d.arrivalsMs.every((arr, i) => arr >= d.departuresMs[i])),
    { message: 'arrivalsMs must match departuresMs length with arrivalsMs[i] >= departuresMs[i]' },
  );

// --- Trip & revisions (spec 6.1) ---

export const TripHeaderSchema = z.object({
  owner: z.string().min(1),
  tripId: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  timeZone: z.string().min(1).max(64),
  targetMs: EpochMsSchema,
  campusBufferMin: z.number().finite().min(0).max(60),
  marginMin: z.number().finite().min(0).max(15).default(0),
  usualCommuteMin: z.number().finite().min(1).max(300).optional(),
  expectedReturnMs: EpochMsSchema.optional(),
  terraceId: z.string().min(1).max(64).optional(),
  transfers: z.array(TransferSchema).default([]),
  rev: z.number().int().min(0),
  inputRevision: z.number().int().min(0),
  structuralRev: z.number().int().min(0),
  planRevision: z.number().int().min(0),
  createdAtMs: EpochMsSchema,
  expireAt: EpochMsSchema,
});

export const TripSchema = TripHeaderSchema.extend({
  outboundLegs: z.array(LegDefSchema).max(12),
  returnLegs: z.array(LegDefSchema).max(12),
  /** Convenience flattened view optional for callers. */
  legs: z.array(LegDefSchema).max(24).optional(),
});

// --- PLAN item (spec 6.1 & 11.5: NO provider-derived durations, ranges, mode, low, high, polylines!) ---

export const PlanSchema = z.object({
  tripId: z.string().min(1),
  inputRevision: z.number().int().min(0),
  planRevision: z.number().int().min(0),
  direction: DirectionSchema,
  dataTimeMs: EpochMsSchema,
  modelVersion: z.string().min(1),
  chosenDepartureMs: EpochMsSchema.optional(),
  manualChoice: z.boolean().default(false),
  expectedReturnMs: EpochMsSchema.optional(),
  qualityLabel: z.string().min(1),
  w: z.number().finite().min(0).max(0.5),
  wQuality: z.enum(['full', 'partial', 'none']),
  wAgeMinutes: NonNegMinutesSchema.optional(),
  seed: z.string().min(1),
  legFetchTimesMs: z.record(z.string(), EpochMsSchema).default({}),
  converged: z.boolean().default(false),
  approximate: z.boolean().default(false),
  tripDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export const PlanSwitchSchema = z.object({
  tripId: z.string().min(1),
  generation: z.number().int().min(0),
  epoch: z.number().int().min(1),
  previousEpoch: z.number().int().min(0),
  stopIds: z.array(z.string()),
  timetableRef: z.string().optional(),
  fallbackId: z.string().optional(),
  createdAtMs: EpochMsSchema,
});

// --- Weather ---

export const WeatherSnapshotSchema = z.object({
  lat: z.number().finite().min(-90).max(90),
  lon: z.number().finite().min(-180).max(180),
  fetchedAtMs: EpochMsSchema,
  visibilityMetres: z.number().finite().min(0).nullable(),
  pm25: z.number().finite().min(0).nullable(),
  cloudCoverPct: z.number().finite().min(0).max(100).nullable().optional(),
  precipProbPct: z.number().finite().min(0).max(100).nullable().optional(),
  dniWm2: z.number().finite().min(0).nullable().optional(),
  source: z.string().min(1).default('open-meteo'),
  quality: z.enum(['full', 'partial', 'none']),
});

export const HourlyWeatherSchema = z.object({
  /** UTC epoch ms at the END of the preceding-hour interval [t - 1h, t] (spec 10.1). */
  timeMs: EpochMsSchema,
  dniWm2: z.number().finite().min(0).nullable(),
  cloudCoverPct: z.number().finite().min(0).max(100).nullable(),
  visibilityMetres: z.number().finite().min(0).nullable().optional(),
  precipProbPct: z.number().finite().min(0).max(100).nullable().optional(),
});

// --- Terrace (for DhoopShift) ---

export const TerraceBoxSchema = z.object({
  id: z.string().min(1),
  xMin: z.number().finite(),
  yMin: z.number().finite(),
  zMin: z.number().finite().default(0),
  xMax: z.number().finite(),
  yMax: z.number().finite(),
  zMax: z.number().finite(),
});

export const TerraceSchema = z.object({
  terraceId: z.string().min(1),
  name: z.string().min(1).max(120),
  lat: z.number().finite().min(-90).max(90),
  lon: z.number().finite().min(-180).max(180),
  rotationDeg: z.number().finite().min(0).max(360).default(0),
  widthMeters: z.number().finite().positive(),
  depthMeters: z.number().finite().positive(),
  gridStepMeters: z.number().finite().positive().default(1),
  boxes: z.array(TerraceBoxSchema).default([]),
  usableCellIds: z.array(z.string()).max(400).optional(),
  rev: z.number().int().min(0),
  updatedAtMs: EpochMsSchema,
});

// --- Announcements / Notices ---

export const AnnouncementSchema = z.object({
  id: z.string().min(1),
  originalText: z.string().min(1).max(8000),
  source: z.string().min(1).max(200),
  author: z.string().max(200).optional(),
  publishedAtMs: EpochMsSchema.optional(),
  receivedAtMs: EpochMsSchema,
  deadlineMs: EpochMsSchema.optional(),
  importance: z.enum(['low', 'normal', 'high', 'critical']).default('normal'),
  userNotes: z.string().max(2000).optional(),
  extractedFields: z.record(z.string(), z.unknown()).default({}),
  possibleConflictIds: z.array(z.string()).default([]),
  comparisonStatus: z.enum(['ok', 'unavailable']).default('ok'),
  verified: z.boolean().default(false),
  rev: z.number().int().min(0),
});

export const AnnouncementDraftSchema = z.object({
  draftId: z.string().min(1),
  uploadId: z.string().optional(),
  status: z.enum(['pending', 'ready', 'failed', 'confirmed']),
  transcriptText: z.string().optional(),
  extractedFields: z.record(z.string(), z.unknown()).default({}),
  createdAtMs: EpochMsSchema,
});

// --- Device, Receipt, Tracker state (spec 6.2, 8.1, 9.2, 11.1, 11.4) ---

export const DeviceProfileSchema = z.object({
  deviceId: z.string().min(1),
  status: DeviceStatusSchema,
  tokenVersion: z.number().int().min(0),
  renewalDigest: z.string().optional(),
  previousRenewalDigest: z.string().optional(),
  selectedTripId: z.string().nullable().optional(),
  deleteStep: z.number().int().min(0).optional(),
  expireAt: EpochMsSchema,
});

export const DeletionReceiptSchema = z.object({
  receiptId: z.string().min(1),
  deviceId: z.string().min(1),
  status: ReceiptStatusSchema,
  step: z.number().int().min(0).max(8),
  updatedAtMs: EpochMsSchema,
  expireAt: EpochMsSchema,
});

export const LiveTrackMapSchema = z.object({
  freshness: FreshnessSchema,
  movement: MovementSchema,
  schedule: ScheduleStateSchema,
  observedAtMs: EpochMsSchema,
  movementAtMs: EpochMsSchema.optional(),
  reportedLateMin: NonNegMinutesSchema.optional(),
  stationaryMin: NonNegMinutesSchema.optional(),
  inScheduledDwell: z.boolean().optional(),
  liveEtaMin: NonNegMinutesSchema.optional(),
  /** Additive fields for spec §8.1 & §8.3 dated-vehicle boarding cutoffs (REQ-1 from Z). */
  scheduledDepartureMs: EpochMsSchema.optional(),
  boardingCutoffMs: EpochMsSchema.optional(),
  confirmedHoldUntilMs: EpochMsSchema.optional(),
  headwayMin: NonNegMinutesSchema.optional(),
  vehicleKnown: z.boolean().optional(),
  source: ObservationSourceSchema,
  vehicleId: z.string().optional(),
});

export const ManualTrackMapSchema = z.object({
  eventTimeMs: EpochMsSchema,
  reportedLateMin: NonNegMinutesSchema.optional(),
  stationaryMin: NonNegMinutesSchema.optional(),
  source: z.literal('manual').default('manual'),
  note: z.string().max(400).optional(),
});

export const TrackItemSchema = z.object({
  tripId: z.string().min(1),
  generation: z.number().int().min(0),
  epoch: z.number().int().min(0),
  legId: z.string().min(1),
  live: LiveTrackMapSchema.optional(),
  manual: ManualTrackMapSchema.optional(),
});

export const ProgressItemSchema = z.object({
  tripId: z.string().min(1),
  generation: z.number().int().min(0).optional(),
  epoch: z.number().int().min(0).optional(),
  live: z
    .object({
      legId: z.string().min(1),
      startedAtMs: EpochMsSchema,
      observedAtMs: EpochMsSchema,
      source: ObservationSourceSchema,
    })
    .optional(),
  manual: z
    .object({
      legId: z.string().min(1),
      eventTimeMs: EpochMsSchema,
      elapsedMin: NonNegMinutesSchema.optional(),
      source: z.enum(['manual', 'gps']),
    })
    .optional(),
});

export const RunStateSchema = z.object({
  owner: z.string().min(1),
  tripId: z.string().min(1),
  state: RunLifecycleStateSchema,
  generation: z.number().int().min(0),
  epoch: z.number().int().min(0),
  manualRev: z.number().int().min(0),
  structuralRev: z.number().int().min(0),
  seed: z.string().min(1),
  w: z.number().finite().min(0).max(0.5),
  chosenDepartureMs: EpochMsSchema,
  targetMs: EpochMsSchema,
  campusBufferMin: NonNegMinutesSchema,
  marginMin: NonNegMinutesSchema,
  label: z.string().min(1),
  modelVersion: z.string().min(1),
  outboundLegs: z.array(LegDefSchema).max(12),
  transfers: z.array(TransferSchema),
  timetables: z.array(DatedDeparturesSchema),
  scheduleName: z.string().max(46).optional(),
  leaseOwner: z.string().optional(),
  leaseExpiresAtMs: EpochMsSchema.optional(),
  lastCommittedScheduledTimeMs: EpochMsSchema.optional(),
  heartbeatAtMs: EpochMsSchema.optional(),
  failStreak: z.number().int().min(0).default(0),
  stopReason: z.string().optional(),
  riskLatched: z.boolean().default(false),
  episode: z.number().int().min(0).default(0),
  alertOrdinal: z.number().int().min(0).default(0),
  lastAlertP: z.number().finite().min(0).max(1).optional(),
  lastAlertAtMs: EpochMsSchema.optional(),
  slotId: z.number().int().min(1).max(5).optional(),
});

export const NotificationDestinationStateSchema = z.object({
  status: DeliveryStatusSchema,
  attempts: z.number().int().min(0),
  owner: z.string().optional(),
  leaseExpiresAtMs: EpochMsSchema.optional(),
  lastError: z.string().optional(),
  updatedAtMs: EpochMsSchema,
});

export const NotificationItemSchema = z.object({
  alertId: z.string().min(1),
  tripId: z.string().min(1),
  generation: z.number().int().min(0),
  epoch: z.number().int().min(0),
  episode: z.number().int().min(0),
  alertOrdinal: z.number().int().min(0),
  createdAtMs: EpochMsSchema,
  expiresAtMs: EpochMsSchema,
  band: ProbabilityBandLabelSchema,
  destinations: z.record(z.string(), NotificationDestinationStateSchema),
});

export const PushSubscriptionSchema = z.object({
  id: z.string().min(1),
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
  updatedAtMs: EpochMsSchema,
});

export const AlternativeOptionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  source: z.enum(['gtfs_static', 'google_transit', 'fallback', 'replay']),
  pOnTime: z.number().finite().min(0).max(1),
  meanSuccessArrivalMs: EpochMsSchema.optional(),
  qualifies: z.boolean(),
  late: z.boolean(),
  googleOnly: z.boolean().default(false),
  stopIds: z.array(z.string()).default([]),
});

// --- Inferred Types ---

export type Direction = z.infer<typeof DirectionSchema>;
export type LegMode = z.infer<typeof LegModeSchema>;
export type LegSource = z.infer<typeof LegSourceSchema>;
export type DataQuality = z.infer<typeof DataQualitySchema>;
export type Freshness = z.infer<typeof FreshnessSchema>;
export type Movement = z.infer<typeof MovementSchema>;
export type ScheduleState = z.infer<typeof ScheduleStateSchema>;
export type ObservationSource = z.infer<typeof ObservationSourceSchema>;
export type DeviceStatus = z.infer<typeof DeviceStatusSchema>;
export type RunLifecycleState = z.infer<typeof RunLifecycleStateSchema>;
export type DeliveryStatus = z.infer<typeof DeliveryStatusSchema>;
export type ReceiptStatus = z.infer<typeof ReceiptStatusSchema>;
export type ProbabilityBandLabel = z.infer<typeof ProbabilityBandLabelSchema>;
export type LatLng = z.infer<typeof LatLngSchema>;
export type Transfer = z.infer<typeof TransferSchema>;
export type LegDef = z.infer<typeof LegDefSchema>;
export type DatedDepartures = z.infer<typeof DatedDeparturesSchema>;
export type TripHeader = z.infer<typeof TripHeaderSchema>;
export type Trip = z.infer<typeof TripSchema>;
export type Plan = z.infer<typeof PlanSchema>;
export type PlanSwitch = z.infer<typeof PlanSwitchSchema>;
export type WeatherSnapshot = z.infer<typeof WeatherSnapshotSchema>;
export type HourlyWeather = z.infer<typeof HourlyWeatherSchema>;
export type TerraceBox = z.infer<typeof TerraceBoxSchema>;
export type Terrace = z.infer<typeof TerraceSchema>;
export type Announcement = z.infer<typeof AnnouncementSchema>;
export type AnnouncementDraft = z.infer<typeof AnnouncementDraftSchema>;
export type DeviceProfile = z.infer<typeof DeviceProfileSchema>;
export type DeletionReceipt = z.infer<typeof DeletionReceiptSchema>;
export type LiveTrackMap = z.infer<typeof LiveTrackMapSchema>;
export type ManualTrackMap = z.infer<typeof ManualTrackMapSchema>;
export type TrackItem = z.infer<typeof TrackItemSchema>;
export type ProgressItem = z.infer<typeof ProgressItemSchema>;
export type RunState = z.infer<typeof RunStateSchema>;
export type NotificationDestinationState = z.infer<typeof NotificationDestinationStateSchema>;
export type NotificationItem = z.infer<typeof NotificationItemSchema>;
export type PushSubscription = z.infer<typeof PushSubscriptionSchema>;
export type AlternativeOption = z.infer<typeof AlternativeOptionSchema>;

