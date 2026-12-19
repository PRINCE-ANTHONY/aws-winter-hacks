import type { TerraceBox } from '@winterwise/contracts';

export const SOLAR_MODEL_VERSION = 'suncalc-1.9.0-equiv';
export const MIN_SUN_ALTITUDE_DEG = 5;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const MS_PER_DAY = 86_400_000;
const J1970 = 2_440_588;
const J2000 = 2_451_545;
const OBLIQUITY_RAD = DEG_TO_RAD * 23.4397;
const EPS = 1e-9;
const PARALLEL_EPS = 1e-12;

export interface SolarPosition {
  altitudeRad: number;
  altitudeDeg: number;
  azimuthSouthWestRad: number;
  azimuthSouthWestDeg: number;
  compassBearingDeg: number;
}

export type Vec3 = [number, number, number];

/** Wrap any angle in degrees into [0, 360). */
export function wrap360(deg: number): number {
  const wrapped = ((deg % 360) + 360) % 360;
  return wrapped === 360 ? 0 : wrapped;
}

/**
 * Convert SunCalc azimuth (measured from South toward West, in degrees)
 * once into compass bearing (clockwise from North, in degrees).
 */
export function sunCalcAzimuthToCompassDeg(azSouthWestDeg: number): number {
  return wrap360(azSouthWestDeg + 180);
}

/**
 * Pure-TS solar position matching SunCalc v1.9.0 equations (zero external dependency).
 * Azimuth is computed south-toward-west, then converted once via sunCalcAzimuthToCompassDeg.
 */
export function solarPosition(timeMs: number, latDeg: number, lonDeg: number): SolarPosition {
  const d = timeMs / MS_PER_DAY - 0.5 + J1970 - J2000;
  const lw = DEG_TO_RAD * -lonDeg;
  const phi = DEG_TO_RAD * latDeg;

  const meanAnomaly = DEG_TO_RAD * (357.5291 + 0.98560028 * d);
  const center =
    DEG_TO_RAD *
    (1.9148 * Math.sin(meanAnomaly) +
      0.02 * Math.sin(2 * meanAnomaly) +
      0.0003 * Math.sin(3 * meanAnomaly));
  const perihelion = DEG_TO_RAD * 102.9372;
  const eclipticLon = meanAnomaly + center + perihelion + Math.PI;

  const sinDec = Math.sin(eclipticLon) * Math.sin(OBLIQUITY_RAD);
  const dec = Math.asin(sinDec);
  const ra = Math.atan2(Math.sin(eclipticLon) * Math.cos(OBLIQUITY_RAD), Math.cos(eclipticLon));

  const siderealTime = DEG_TO_RAD * (280.16 + 360.9856235 * d) - lw;
  const hourAngle = siderealTime - ra;

  const azimuthSouthWestRad = Math.atan2(
    Math.sin(hourAngle),
    Math.cos(hourAngle) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi),
  );
  const sinAlt = Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(hourAngle);
  const clampedSinAlt = Math.max(-1, Math.min(1, sinAlt));
  const altitudeRad = Math.asin(clampedSinAlt);

  const azimuthSouthWestDeg = azimuthSouthWestRad * RAD_TO_DEG;
  const altitudeDeg = altitudeRad * RAD_TO_DEG;
  const compassBearingDeg = sunCalcAzimuthToCompassDeg(azimuthSouthWestDeg);

  return {
    altitudeRad,
    altitudeDeg,
    azimuthSouthWestRad,
    azimuthSouthWestDeg,
    compassBearingDeg,
  };
}

/**
 * Unit ray pointing toward the sun in ENU frame (East, North, Up):
 * (cos h * sin A, cos h * cos A, sin h).
 */
export function sunDirectionENU(altitudeRad: number, compassBearingDeg: number): Vec3 {
  const cosH = Math.cos(altitudeRad);
  const aRad = compassBearingDeg * DEG_TO_RAD;
  return [cosH * Math.sin(aRad), cosH * Math.cos(aRad), Math.sin(altitudeRad)];
}

/**
 * Rotate a world ENU vector into a terrace's local grid frame.
 * rotationDeg is the clockwise compass bearing of terrace local +Y (depth axis).
 */
export function worldRayToTerraceLocal(rayENU: Vec3, rotationDeg: number): Vec3 {
  const theta = rotationDeg * DEG_TO_RAD;
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  const [e, n, u] = rayENU;
  return [e * cosT - n * sinT, e * sinT + n * cosT, u];
}

/**
 * Slab-test ray-AABB intersection for shadow casting.
 * Explicitly handles parallel axes (|d_axis| < PARALLEL_EPS).
 * Returns true if the forward ray (t > 0) hits or starts inside the box.
 */
export function rayIntersectsBox(origin: Vec3, dir: Vec3, box: TerraceBox): boolean {
  const mins: Vec3 = [
    Math.min(box.xMin, box.xMax),
    Math.min(box.yMin, box.yMax),
    Math.min(box.zMin, box.zMax),
  ];
  const maxs: Vec3 = [
    Math.max(box.xMin, box.xMax),
    Math.max(box.yMin, box.yMax),
    Math.max(box.zMin, box.zMax),
  ];

  let tEnter = -Infinity;
  let tExit = Infinity;

  for (let axis = 0; axis < 3; axis++) {
    const o = origin[axis];
    const d = dir[axis];
    const bMin = mins[axis];
    const bMax = maxs[axis];

    if (Math.abs(d) < PARALLEL_EPS) {
      if (o < bMin || o > bMax) {
        return false;
      }
      continue;
    }

    let t1 = (bMin - o) / d;
    let t2 = (bMax - o) / d;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tEnter) tEnter = t1;
    if (t2 < tExit) tExit = t2;
    if (tEnter > tExit) {
      return false;
    }
  }

  // Forward hit or origin strictly inside box; ignore touching faces exiting away from box.
  return tExit >= Math.max(tEnter, 0) && tExit > EPS;
}

/**
 * Returns true iff the point in terrace-local coordinates is sunlit:
 * altitude > 5° and the ray toward the sun misses every box.
 */
export function isPointSunlit(
  originLocal: Vec3,
  altitudeDeg: number,
  compassBearingDeg: number,
  terraceRotationDeg: number,
  boxes: readonly TerraceBox[],
): boolean {
  if (altitudeDeg <= MIN_SUN_ALTITUDE_DEG) {
    return false;
  }
  const rayENU = sunDirectionENU(altitudeDeg * DEG_TO_RAD, compassBearingDeg);
  const rayLocal = worldRayToTerraceLocal(rayENU, terraceRotationDeg);
  for (let i = 0; i < boxes.length; i++) {
    if (rayIntersectsBox(originLocal, rayLocal, boxes[i])) {
      return false;
    }
  }
  return true;
}
