import type { ApiClient, MutationOutcome, Terrace, TerraceBox } from '@winterwise/contracts';

export const TERRACE_MAX_USABLE_CELLS = 400;

export interface TerraceDraft {
  terraceId: string;
  name: string;
  lat: number;
  lon: number;
  rotationDeg: number;
  widthMeters: number;
  depthMeters: number;
  gridStepMeters: number;
  boxes: TerraceBox[];
  usableCellIds?: string[];
}

export interface TerraceValidationResult {
  valid: boolean;
  errors: string[];
  estimatedCells: number;
}

export function createTerraceDraft(source?: Partial<Terrace>): TerraceDraft {
  return {
    terraceId: source?.terraceId ?? 'terrace-new',
    name: source?.name ?? 'My Terrace',
    lat: source?.lat ?? 12.9716,
    lon: source?.lon ?? 77.5946,
    rotationDeg: source?.rotationDeg ?? 0,
    widthMeters: source?.widthMeters ?? 10,
    depthMeters: source?.depthMeters ?? 8,
    gridStepMeters: source?.gridStepMeters ?? 1,
    boxes: source?.boxes ? source.boxes.map((b) => ({ ...b })) : [],
    usableCellIds: source?.usableCellIds ? [...source.usableCellIds] : undefined,
  };
}

export function updateTerraceBox(draft: TerraceDraft, box: TerraceBox): TerraceDraft {
  const existing = draft.boxes.findIndex((b) => b.id === box.id);
  const nextBoxes =
    existing >= 0
      ? draft.boxes.map((b, i) => (i === existing ? { ...box } : b))
      : [...draft.boxes, { ...box }];
  return { ...draft, boxes: nextBoxes };
}

export function removeTerraceBox(draft: TerraceDraft, boxId: string): TerraceDraft {
  return { ...draft, boxes: draft.boxes.filter((b) => b.id !== boxId) };
}

export function validateTerraceDraft(draft: TerraceDraft): TerraceValidationResult {
  const errors: string[] = [];
  if (!draft.terraceId.trim()) errors.push('terraceId is required');
  if (!draft.name.trim()) errors.push('name is required');
  if (!Number.isFinite(draft.lat) || draft.lat < -90 || draft.lat > 90) {
    errors.push('latitude must be between -90 and 90');
  }
  if (!Number.isFinite(draft.lon) || draft.lon < -180 || draft.lon > 180) {
    errors.push('longitude must be between -180 and 180');
  }
  if (!Number.isFinite(draft.rotationDeg) || draft.rotationDeg < 0 || draft.rotationDeg > 360) {
    errors.push('rotationDeg must be between 0 and 360');
  }
  if (!Number.isFinite(draft.widthMeters) || draft.widthMeters <= 0) {
    errors.push('widthMeters must be positive');
  }
  if (!Number.isFinite(draft.depthMeters) || draft.depthMeters <= 0) {
    errors.push('depthMeters must be positive');
  }
  if (!Number.isFinite(draft.gridStepMeters) || draft.gridStepMeters <= 0) {
    errors.push('gridStepMeters must be positive');
  }
  if (draft.usableCellIds && draft.usableCellIds.length > TERRACE_MAX_USABLE_CELLS) {
    errors.push(`usableCellIds cannot exceed ${TERRACE_MAX_USABLE_CELLS}`);
  }
  for (const box of draft.boxes) {
    if (!box.id.trim()) errors.push('obstacle box id is required');
    if (box.xMax < box.xMin || box.yMax < box.yMin || box.zMax < box.zMin) {
      errors.push(`obstacle box ${box.id} has inverted bounds`);
    }
  }

  const estimatedCells =
    draft.widthMeters > 0 && draft.depthMeters > 0 && draft.gridStepMeters > 0
      ? Math.floor(draft.widthMeters / draft.gridStepMeters) *
        Math.floor(draft.depthMeters / draft.gridStepMeters)
      : 0;

  return {
    valid: errors.length === 0,
    errors,
    estimatedCells,
  };
}

export async function saveTerraceDraft(
  api: ApiClient,
  draft: TerraceDraft,
  clientMutationId: string,
  baseRev?: number,
): Promise<MutationOutcome> {
  const check = validateTerraceDraft(draft);
  if (!check.valid) {
    throw new Error(`Invalid terrace: ${check.errors.join('; ')}`);
  }
  return api.upsertTerrace({
    clientMutationId,
    baseRev,
    terrace: {
      terraceId: draft.terraceId,
      name: draft.name,
      lat: draft.lat,
      lon: draft.lon,
      rotationDeg: draft.rotationDeg,
      widthMeters: draft.widthMeters,
      depthMeters: draft.depthMeters,
      gridStepMeters: draft.gridStepMeters,
      boxes: draft.boxes,
      usableCellIds: draft.usableCellIds,
    },
  });
}

export async function deleteTerraceById(
  api: ApiClient,
  terraceId: string,
): Promise<{ deleted: boolean }> {
  return api.deleteTerrace(terraceId);
}
