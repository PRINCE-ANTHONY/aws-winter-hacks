import { ErrorEnvelopeSchema, type ErrorEnvelope } from './api/common';
import type {
  ConfirmDraftRequest,
  CreateAnnouncementRequest,
  CreateDeviceResponse,
  DeleteDeviceRequest,
  DeleteDeviceResponse,
  DeletionStatusResponse,
  ListAnnouncementsResponse,
  ListTerracesResponse,
  OverviewResponse,
  RefreshDeviceRequest,
  RefreshDeviceResponse,
  UpdateAnnouncementRequest,
  UpdateSelectionRequest,
  UpsertTerraceRequest,
  VoiceUploadUrlRequest,
  VoiceUploadUrlResponse,
} from './api/overview';
import type {
  CommitChoiceRequest,
  CommitChoiceResponse,
  ComputePlanRequest,
  ComputePlanResponse,
  CreateTripRequest,
  CreateTripResponse,
  DuplicateTripRequest,
  GetPlanResponse,
  ListTripsResponse,
  ReplaceLegsRequest,
  TripTrafficResponse,
  UpdateTripRequest,
} from './api/route';
import type {
  FogModeStatusResponse,
  ReportLegDelayRequest,
  StartFogModeRequest,
  StartFogModeResponse,
  StopFogModeResponse,
  SubscribePushRequest,
  SubscribePushResponse,
  SwitchPlanRequest,
  SwitchPlanResponse,
  UndoSwitchResponse,
  UpdateProgressRequest,
} from './api/tracker';
import type { Announcement, AnnouncementDraft, Terrace, Trip } from './domain';
import type { MutationOutcome } from './api/common';

export class ApiClientError extends Error {
  readonly status: number;
  readonly envelope: ErrorEnvelope;

  constructor(status: number, envelope: ErrorEnvelope) {
    super(envelope.error.message);
    this.name = 'ApiClientError';
    this.status = status;
    this.envelope = envelope;
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  getToken?: () => string | null | Promise<string | null>;
  fetchImpl?: typeof fetch;
}

export interface ApiClient {
  // Overview & Device
  createDevice(): Promise<CreateDeviceResponse>;
  refreshDevice(body: RefreshDeviceRequest): Promise<RefreshDeviceResponse>;
  deleteDevice(body: DeleteDeviceRequest): Promise<DeleteDeviceResponse>;
  getDeletionStatus(receiptId: string): Promise<DeletionStatusResponse>;
  updateSelection(body: UpdateSelectionRequest): Promise<MutationOutcome>;
  getOverview(tripId?: string): Promise<OverviewResponse>;
  listAnnouncements(): Promise<ListAnnouncementsResponse>;
  createAnnouncement(body: CreateAnnouncementRequest): Promise<MutationOutcome>;
  updateAnnouncement(id: string, body: UpdateAnnouncementRequest): Promise<MutationOutcome>;
  deleteAnnouncement(id: string): Promise<{ deleted: boolean }>;
  listTerraces(): Promise<ListTerracesResponse>;
  upsertTerrace(body: UpsertTerraceRequest): Promise<MutationOutcome>;
  deleteTerrace(id: string): Promise<{ deleted: boolean }>;
  createVoiceUploadUrl(body: VoiceUploadUrlRequest): Promise<VoiceUploadUrlResponse>;
  getAnnouncementDraft(id: string): Promise<AnnouncementDraft>;
  confirmAnnouncementDraft(id: string, body: ConfirmDraftRequest): Promise<Announcement>;

  // Route & Planning
  listTrips(): Promise<ListTripsResponse>;
  createTrip(body: CreateTripRequest): Promise<CreateTripResponse>;
  getTrip(id: string): Promise<Trip>;
  updateTrip(id: string, body: UpdateTripRequest): Promise<MutationOutcome>;
  deleteTrip(id: string): Promise<{ deleted: boolean }>;
  replaceLegs(id: string, body: ReplaceLegsRequest): Promise<MutationOutcome>;
  duplicateTrip(id: string, body: DuplicateTripRequest): Promise<CreateTripResponse>;
  getTripTraffic(id: string): Promise<TripTrafficResponse>;
  computePlan(body: ComputePlanRequest): Promise<ComputePlanResponse>;
  commitChoice(id: string, body: CommitChoiceRequest): Promise<CommitChoiceResponse>;
  getPlan(id: string): Promise<GetPlanResponse>;

  // Tracker / Fog Mode
  startFogMode(id: string, body: StartFogModeRequest): Promise<StartFogModeResponse>;
  stopFogMode(id: string): Promise<StopFogModeResponse>;
  switchFogMode(id: string, body: SwitchPlanRequest): Promise<SwitchPlanResponse>;
  undoFogMode(id: string): Promise<UndoSwitchResponse>;
  getFogModeStatus(id: string): Promise<FogModeStatusResponse>;
  updateProgress(id: string, body: UpdateProgressRequest): Promise<MutationOutcome>;
  reportLegDelay(id: string, legId: string, body: ReportLegDelayRequest): Promise<MutationOutcome>;
  subscribePush(body: SubscribePushRequest): Promise<SubscribePushResponse>;
  deletePushSubscription(id: string): Promise<{ deleted: boolean }>;

  // Convenience getter for H's terrace lookup typing
  getTerrace?(id: string): Promise<Terrace>;
}

const isPublicRequest = (method: string, path: string): boolean => {
  const m = method.toUpperCase();
  return (m === 'POST' && (path === '/device' || path === '/device/refresh')) || (m === 'GET' && path.startsWith('/deletions/'));
};

export function createApiClient(options: ApiClientOptions): ApiClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  async function request<T>(method: string, path: string, body?: unknown, skipAuth = false): Promise<T> {
    const headers: Record<string, string> = {
      accept: 'application/json',
    };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    const isPublic = skipAuth || isPublicRequest(method, path);
    if (!isPublic && options.getToken) {
      const token = await options.getToken();
      if (token) headers.authorization = `Bearer ${token}`;
    }

    const res = await fetchFn(`${baseUrl}/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    const text = await res.text();
    const json: unknown = text ? JSON.parse(text) : undefined;

    if (!res.ok) {
      const parsed = ErrorEnvelopeSchema.safeParse(json);
      if (parsed.success) {
        throw new ApiClientError(res.status, parsed.data);
      }
      throw new ApiClientError(res.status, {
        error: {
          code: res.status === 401 ? 'UNAUTHORIZED' : res.status === 404 ? 'NOT_FOUND' : res.status === 410 ? 'GONE' : 'INTERNAL_ERROR',
          message: `HTTP ${res.status}`,
          details: json,
        },
      });
    }

    return json as T;
  }

  return {
    createDevice: () => request('POST', '/device', undefined, true),
    refreshDevice: (body) => request('POST', '/device/refresh', body, true),
    deleteDevice: (body) => request('DELETE', '/device', body),
    getDeletionStatus: (receiptId) => request('GET', `/deletions/${encodeURIComponent(receiptId)}`, undefined, true),
    updateSelection: (body) => request('PUT', '/device/selection', body),
    getOverview: (tripId) => request('GET', tripId ? `/overview?tripId=${encodeURIComponent(tripId)}` : '/overview'),
    listAnnouncements: () => request('GET', '/announcements'),
    createAnnouncement: (body) => request('POST', '/announcements', body),
    updateAnnouncement: (id, body) => request('PUT', `/announcements/${encodeURIComponent(id)}`, body),
    deleteAnnouncement: (id) => request('DELETE', `/announcements/${encodeURIComponent(id)}`),
    listTerraces: () => request('GET', '/terrace'),
    upsertTerrace: (body) => request('PUT', '/terrace', body),
    deleteTerrace: (id) => request('DELETE', `/terrace/${encodeURIComponent(id)}`),
    createVoiceUploadUrl: (body) => request('POST', '/voice/upload-url', body),
    getAnnouncementDraft: (id) => request('GET', `/announcements/drafts/${encodeURIComponent(id)}`),
    confirmAnnouncementDraft: (id, body) => request('POST', `/announcements/drafts/${encodeURIComponent(id)}/confirm`, body),

    listTrips: () => request('GET', '/trips'),
    createTrip: (body) => request('POST', '/trips', body),
    getTrip: (id) => request('GET', `/trips/${encodeURIComponent(id)}`),
    updateTrip: (id, body) => request('PUT', `/trips/${encodeURIComponent(id)}`, body),
    deleteTrip: (id) => request('DELETE', `/trips/${encodeURIComponent(id)}`),
    replaceLegs: (id, body) => request('PUT', `/trips/${encodeURIComponent(id)}/legs`, body),
    duplicateTrip: (id, body) => request('POST', `/trips/${encodeURIComponent(id)}/duplicate`, body),
    getTripTraffic: (id) => request('GET', `/trips/${encodeURIComponent(id)}/traffic`),
    computePlan: (body) => request('POST', '/fogbudget/plan', body),
    commitChoice: (id, body) => request('PUT', `/trips/${encodeURIComponent(id)}/choice`, body),
    getPlan: (id) => request('GET', `/trips/${encodeURIComponent(id)}/plan`),

    startFogMode: (id, body) => request('POST', `/fogmode/${encodeURIComponent(id)}/start`, body),
    stopFogMode: (id) => request('POST', `/fogmode/${encodeURIComponent(id)}/stop`),
    switchFogMode: (id, body) => request('POST', `/fogmode/${encodeURIComponent(id)}/switch`, body),
    undoFogMode: (id) => request('POST', `/fogmode/${encodeURIComponent(id)}/undo`),
    getFogModeStatus: (id) => request('GET', `/fogmode/${encodeURIComponent(id)}/status`),
    updateProgress: (id, body) => request('PUT', `/trips/${encodeURIComponent(id)}/progress`, body),
    reportLegDelay: (id, legId, body) =>
      request('POST', `/trips/${encodeURIComponent(id)}/legs/${encodeURIComponent(legId)}/report`, body),
    subscribePush: (body) => request('POST', '/push/subscribe', body),
    deletePushSubscription: (id) => request('DELETE', `/push/${encodeURIComponent(id)}`),
  };
}

