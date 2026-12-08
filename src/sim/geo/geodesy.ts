/**
 * Globe maths on the WGS84 ellipsoid.
 *
 * All angles are radians. Latitude is geodetic, positive north. Longitude is
 * positive east, kept in (-pi, pi]. Bearings and headings are measured
 * clockwise from true north, in [0, 2 pi).
 */

import { TAU, clamp, wrapPi, wrapTau } from '../units';

/** WGS84 semi-major axis (equatorial radius), metres. */
export const WGS84_A = 6378137.0;
/** WGS84 flattening. */
export const WGS84_F = 1 / 298.257223563;
/** WGS84 semi-minor axis (polar radius), metres. */
export const WGS84_B = WGS84_A * (1 - WGS84_F);
/** First eccentricity squared. */
export const WGS84_E2 = WGS84_F * (2 - WGS84_F);
/** Mean Earth radius (IUGG), metres. Used where a sphere is good enough. */
export const EARTH_MEAN_RADIUS = 6371008.8;

export interface GeoPoint {
  /** Geodetic latitude, radians. */
  lat: number;
  /** Longitude, radians. */
  lon: number;
}

export interface Pose extends GeoPoint {
  /** True heading, radians clockwise from north. */
  heading: number;
}

/** Radius of curvature along a meridian (north-south) at a latitude, metres. */
export function meridionalRadius(lat: number): number {
  const s = Math.sin(lat);
  const w = 1 - WGS84_E2 * s * s;
  return (WGS84_A * (1 - WGS84_E2)) / (w * Math.sqrt(w));
}

/** Radius of curvature in the prime vertical (east-west) at a latitude, metres. */
export function primeVerticalRadius(lat: number): number {
  const s = Math.sin(lat);
  return WGS84_A / Math.sqrt(1 - WGS84_E2 * s * s);
}

/** Inside this latitude the fast ellipsoidal step is used; beyond it, the pole-safe one. */
const POLE_LIMIT = (89.9 * Math.PI) / 180;

/**
 * Move a pose by a small displacement given in its local east/north frame.
 *
 * This is what advances the boat each physics step. The heading is carried
 * along with the motion (parallel transport): a boat that does not turn
 * follows a great circle, so its true heading drifts as meridians converge.
 * Accurate for steps up to a few kilometres; use `geodesicDirect` for more.
 */
export function moveOnGlobe(pose: Pose, east: number, north: number): Pose {
  if (east === 0 && north === 0) return { lat: pose.lat, lon: pose.lon, heading: wrapTau(pose.heading) };

  if (Math.abs(pose.lat) < POLE_LIMIT) {
    // A straight path (geodesic) changes its compass bearing as it goes,
    // because meridians converge. Estimate that change, then take the step
    // on the bearing half-way through it, at the latitude half-way along.
    const latMid0 = pose.lat + north / meridionalRadius(pose.lat) / 2;
    const halfTurn = (east / (primeVerticalRadius(latMid0) * Math.cos(latMid0))) * Math.sin(latMid0) * 0.5;
    const c = Math.cos(halfTurn), s = Math.sin(halfTurn);
    const e = east * c + north * s;
    const n = north * c - east * s;

    const dLat = n / meridionalRadius(pose.lat + n / meridionalRadius(pose.lat) / 2);
    const latMid = pose.lat + dLat / 2;
    const dLon = e / (primeVerticalRadius(latMid) * Math.cos(latMid));
    const lat = pose.lat + dLat;
    if (Math.abs(lat) < POLE_LIMIT) {
      return {
        lat,
        lon: wrapPi(pose.lon + dLon),
        heading: wrapTau(pose.heading + dLon * Math.sin(latMid)),
      };
    }
  }
  return moveOnSphere(pose, east, north);
}

/**
 * Pole-safe version of `moveOnGlobe` using 3D vectors on a sphere.
 * Slightly less accurate (spherical, not ellipsoidal) but valid everywhere,
 * including a path straight over a pole.
 */
export function moveOnSphere(pose: Pose, east: number, north: number): Pose {
  const dist = Math.hypot(east, north);
  if (dist === 0) return { lat: pose.lat, lon: pose.lon, heading: wrapTau(pose.heading) };
  const ang = dist / EARTH_MEAN_RADIUS;

  const sl = Math.sin(pose.lat), cl = Math.cos(pose.lat);
  const so = Math.sin(pose.lon), co = Math.cos(pose.lon);
  // Position, east and north unit vectors in Earth-centred coordinates.
  const px = cl * co, py = cl * so, pz = sl;
  const ex = -so, ey = co, ez = 0;
  const nx = -sl * co, ny = -sl * so, nz = cl;

  // Unit direction of travel.
  const de = east / dist, dn = north / dist;
  const dx = ex * de + nx * dn, dy = ey * de + ny * dn, dz = ez * de + nz * dn;
  // Binormal: perpendicular to the great circle, constant along it.
  const bx = py * dz - pz * dy, by = pz * dx - px * dz, bz = px * dy - py * dx;

  const ca = Math.cos(ang), sa = Math.sin(ang);
  // New position and new direction of travel.
  const qx = px * ca + dx * sa, qy = py * ca + dy * sa, qz = pz * ca + dz * sa;
  const tx = -px * sa + dx * ca, ty = -py * sa + dy * ca, tz = -pz * sa + dz * ca;

  // Heading vector, split into along-track and cross-track parts, then carried along.
  const ch = Math.cos(pose.heading), sh = Math.sin(pose.heading);
  const hx = nx * ch + ex * sh, hy = ny * ch + ey * sh, hz = nz * ch + ez * sh;
  const along = hx * dx + hy * dy + hz * dz;
  const cross = hx * bx + hy * by + hz * bz;
  const gx = tx * along + bx * cross, gy = ty * along + by * cross, gz = tz * along + bz * cross;

  const lat = Math.asin(clamp(qz, -1, 1));
  const lon = Math.atan2(qy, qx);
  const sl2 = Math.sin(lat), cl2 = Math.cos(lat);
  const so2 = Math.sin(lon), co2 = Math.cos(lon);
  const hEast = gx * -so2 + gy * co2;
  const hNorth = gx * (-sl2 * co2) + gy * (-sl2 * so2) + gz * cl2;
  return { lat, lon, heading: wrapTau(Math.atan2(hEast, hNorth)) };
}

export interface GeodesicInverse {
  /** Shortest-path distance along the ellipsoid, metres. */
  distance: number;
  /** Bearing to steer at the start point. */
  initialBearing: number;
  /** Bearing of travel on arrival at the end point. */
  finalBearing: number;
}

/**
 * Distance and bearings between two points (Vincenty's inverse formula).
 * Falls back to a spherical great circle for the rare nearly-antipodal
 * pairs where the iteration does not converge.
 */
export function geodesicInverse(from: GeoPoint, to: GeoPoint): GeodesicInverse {
  const L = wrapPi(to.lon - from.lon);
  if (Math.abs(L) < 1e-15 && Math.abs(to.lat - from.lat) < 1e-15) {
    return { distance: 0, initialBearing: 0, finalBearing: 0 };
  }
  const U1 = Math.atan((1 - WGS84_F) * Math.tan(from.lat));
  const U2 = Math.atan((1 - WGS84_F) * Math.tan(to.lat));
  const sinU1 = Math.sin(U1), cosU1 = Math.cos(U1);
  const sinU2 = Math.sin(U2), cosU2 = Math.cos(U2);

  let lambda = L;
  for (let i = 0; i < 200; i++) {
    const sinLam = Math.sin(lambda), cosLam = Math.cos(lambda);
    const sinSigma = Math.hypot(cosU2 * sinLam, cosU1 * sinU2 - sinU1 * cosU2 * cosLam);
    if (sinSigma === 0) return { distance: 0, initialBearing: 0, finalBearing: 0 };
    const cosSigma = sinU1 * sinU2 + cosU1 * cosU2 * cosLam;
    const sigma = Math.atan2(sinSigma, cosSigma);
    const sinAlpha = (cosU1 * cosU2 * sinLam) / sinSigma;
    const cos2Alpha = 1 - sinAlpha * sinAlpha;
    const cos2SigmaM = cos2Alpha === 0 ? 0 : cosSigma - (2 * sinU1 * sinU2) / cos2Alpha;
    const C = (WGS84_F / 16) * cos2Alpha * (4 + WGS84_F * (4 - 3 * cos2Alpha));
    const next =
      L +
      (1 - C) * WGS84_F * sinAlpha *
        (sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM)));
    const converged = Math.abs(next - lambda) < 1e-12;
    lambda = next;
    if (!converged) continue;

    const u2 = (cos2Alpha * (WGS84_A * WGS84_A - WGS84_B * WGS84_B)) / (WGS84_B * WGS84_B);
    const A = 1 + (u2 / 16384) * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)));
    const B = (u2 / 1024) * (256 + u2 * (-128 + u2 * (74 - 47 * u2)));
    const deltaSigma =
      B * sinSigma *
      (cos2SigmaM +
        (B / 4) *
          (cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM) -
            (B / 6) * cos2SigmaM * (-3 + 4 * sinSigma * sinSigma) * (-3 + 4 * cos2SigmaM * cos2SigmaM)));
    const sl = Math.sin(lambda), clm = Math.cos(lambda);
    return {
      distance: WGS84_B * A * (sigma - deltaSigma),
      initialBearing: wrapTau(Math.atan2(cosU2 * sl, cosU1 * sinU2 - sinU1 * cosU2 * clm)),
      finalBearing: wrapTau(Math.atan2(cosU1 * sl, -sinU1 * cosU2 + cosU1 * sinU2 * clm)),
    };
  }
  return sphericalInverse(from, to);
}

/** Great-circle distance and bearings on a sphere of mean Earth radius. */
export function sphericalInverse(from: GeoPoint, to: GeoPoint): GeodesicInverse {
  const dLon = wrapPi(to.lon - from.lon);
  const s1 = Math.sin(from.lat), c1 = Math.cos(from.lat);
  const s2 = Math.sin(to.lat), c2 = Math.cos(to.lat);
  const sd = Math.sin(dLon), cd = Math.cos(dLon);
  const sigma = Math.atan2(Math.hypot(c2 * sd, c1 * s2 - s1 * c2 * cd), s1 * s2 + c1 * c2 * cd);
  return {
    distance: EARTH_MEAN_RADIUS * sigma,
    initialBearing: wrapTau(Math.atan2(sd * c2, c1 * s2 - s1 * c2 * cd)),
    finalBearing: wrapTau(Math.atan2(sd * c1, -s1 * c2 + c1 * s2 * cd)),
  };
}

/**
 * The point reached by travelling a distance along a geodesic from a start
 * point on an initial bearing (Vincenty's direct formula). `heading` in the
 * result is the bearing of travel on arrival.
 */
export function geodesicDirect(from: GeoPoint, bearing: number, distance: number): Pose {
  if (distance === 0) return { lat: from.lat, lon: from.lon, heading: wrapTau(bearing) };
  const sinA1 = Math.sin(bearing), cosA1 = Math.cos(bearing);
  const tanU1 = (1 - WGS84_F) * Math.tan(from.lat);
  const cosU1 = 1 / Math.sqrt(1 + tanU1 * tanU1);
  const sinU1 = tanU1 * cosU1;
  const sigma1 = Math.atan2(tanU1, cosA1);
  const sinAlpha = cosU1 * sinA1;
  const cos2Alpha = 1 - sinAlpha * sinAlpha;
  const u2 = (cos2Alpha * (WGS84_A * WGS84_A - WGS84_B * WGS84_B)) / (WGS84_B * WGS84_B);
  const A = 1 + (u2 / 16384) * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)));
  const B = (u2 / 1024) * (256 + u2 * (-128 + u2 * (74 - 47 * u2)));

  let sigma = distance / (WGS84_B * A);
  let cos2SigmaM = 0, sinSigma = 0, cosSigma = 0;
  for (let i = 0; i < 100; i++) {
    cos2SigmaM = Math.cos(2 * sigma1 + sigma);
    sinSigma = Math.sin(sigma);
    cosSigma = Math.cos(sigma);
    const deltaSigma =
      B * sinSigma *
      (cos2SigmaM +
        (B / 4) *
          (cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM) -
            (B / 6) * cos2SigmaM * (-3 + 4 * sinSigma * sinSigma) * (-3 + 4 * cos2SigmaM * cos2SigmaM)));
    const next = distance / (WGS84_B * A) + deltaSigma;
    const done = Math.abs(next - sigma) < 1e-12;
    sigma = next;
    if (done) break;
  }
  cos2SigmaM = Math.cos(2 * sigma1 + sigma);
  sinSigma = Math.sin(sigma);
  cosSigma = Math.cos(sigma);

  const tmp = sinU1 * sinSigma - cosU1 * cosSigma * cosA1;
  const lat = Math.atan2(
    sinU1 * cosSigma + cosU1 * sinSigma * cosA1,
    (1 - WGS84_F) * Math.hypot(sinAlpha, tmp),
  );
  const lambda = Math.atan2(sinSigma * sinA1, cosU1 * cosSigma - sinU1 * sinSigma * cosA1);
  const C = (WGS84_F / 16) * cos2Alpha * (4 + WGS84_F * (4 - 3 * cos2Alpha));
  const L =
    lambda -
    (1 - C) * WGS84_F * sinAlpha *
      (sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM)));
  return {
    lat,
    lon: wrapPi(from.lon + L),
    heading: wrapTau(Math.atan2(sinAlpha, -tmp)),
  };
}

/** Earth-centred, Earth-fixed coordinates of a point, metres. */
export function geodeticToEcef(p: GeoPoint, height = 0): [number, number, number] {
  const n = primeVerticalRadius(p.lat);
  const cl = Math.cos(p.lat), sl = Math.sin(p.lat);
  return [
    (n + height) * cl * Math.cos(p.lon),
    (n + height) * cl * Math.sin(p.lon),
    (n * (1 - WGS84_E2) + height) * sl,
  ];
}

/**
 * Position of `p` in the local east/north/up frame centred on `origin`,
 * metres. Used by the renderer, which draws everything relative to the boat
 * so that the GPU never sees planet-sized numbers.
 */
export function geodeticToLocal(origin: GeoPoint, p: GeoPoint, height = 0): [number, number, number] {
  const [ox, oy, oz] = geodeticToEcef(origin);
  const [x, y, z] = geodeticToEcef(p, height);
  const dx = x - ox, dy = y - oy, dz = z - oz;
  const sl = Math.sin(origin.lat), cl = Math.cos(origin.lat);
  const so = Math.sin(origin.lon), co = Math.cos(origin.lon);
  return [
    -so * dx + co * dy,
    -sl * co * dx - sl * so * dy + cl * dz,
    cl * co * dx + cl * so * dy + sl * dz,
  ];
}

/** Smallest signed difference `a - b` between two bearings, in (-pi, pi]. */
export function bearingDiff(a: number, b: number): number {
  return wrapPi(a - b);
}

export { TAU };
