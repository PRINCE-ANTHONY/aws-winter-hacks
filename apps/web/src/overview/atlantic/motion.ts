/** Pure timing, phase transition, and meteor math ported from WinterWise-Dusk-and-Dawn.html. */

export const WISH_DURATION_MS = 1750;
export const WISH_PAUSED_OFFSET_MS = 850;
export const PHASE_CROSS_SECONDS = 1.65;
export const PHASE_VELOCITY_RATE = 19;
export const MAX_FRAME_DT_S = 0.05;
export const MIN_FRAME_DT_S = 0.014;

export const clamp01 = (z: number) => Math.max(0, Math.min(1, z));

export const ease = (z: number) => (1 - Math.cos(Math.PI * clamp01(z))) / 2;

export const daylightAlpha = (phase: number) => ease((phase - 0.5) / 0.36);

export const starsOpacity = (phase: number) => 1 - ease((phase - 0.03) / 0.45);

export const snowFade = (phase: number) => ease((phase - 0.52) / 0.48);

export interface PhaseState {
  phase: number;
  goal: number;
  speed: number;
}

/** Smooth continuous velocity step allowing mid-transition reversal without jumping. */
export function stepPhase(state: PhaseState, rawDtSec: number): PhaseState {
  const dt = Math.min(MAX_FRAME_DT_S, Math.max(0, rawDtSec));
  if (state.phase === state.goal || dt === 0) return state;
  const targetDir = state.goal * 2 - 1;
  let speed = state.speed + (targetDir - state.speed) * (1 - Math.exp(-dt * PHASE_VELOCITY_RATE));
  const phase = clamp01(state.phase + (speed * dt) / PHASE_CROSS_SECONDS);
  if (phase === state.goal) speed = 0;
  return { phase, goal: state.goal, speed };
}

export interface WishMeteorGeometry {
  f: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  tailLen: number;
  alpha: number;
}

/**
 * Exact manual "Make a wish" meteor trajectory from the reference specification:
 * - Origin: x = 0.79 * width, y = mobile ? moonY - 95 : 75
 * - Span: min(0.40 * width, 420)
 * - Active only when 0 <= f <= 1 where f = (tMs - startMs) / 1750
 */
export function computeWishMeteor(
  tMs: number,
  startMs: number,
  width: number,
  mobile: boolean,
  moonY: number,
): WishMeteorGeometry | null {
  if (!Number.isFinite(startMs) || startMs <= -9999) return null;
  const f = (tMs - startMs) / WISH_DURATION_MS;
  if (f < 0 || f > 1) return null;
  const originX = width * 0.79;
  const originY = mobile ? moonY - 95 : 75;
  const span = Math.min(width * 0.4, 420);
  const dx = originX - span * f;
  const dy = originY + span * 0.52 * f;
  const tailLen = span * 0.46 * Math.sin(Math.PI * f);
  return { f, x: originX, y: originY, dx, dy, tailLen, alpha: Math.sin(Math.PI * f) ** 0.55 };
}

export function shouldKeepLoopRunning(paused: boolean, phase: number, goal: number): boolean {
  return !paused || phase !== goal;
}
