/** A place on the map. */
export interface GeoPoint {
  lat: number;
  lng: number;
}

/** A flat map in metres around a reference latitude: accurate to well under 1% at Dhaka's scale. */
const METERS_PER_DEG_LAT = 111_320;

interface Flat {
  x: number;
  y: number;
}

function flattener(refLat: number): (p: GeoPoint) => Flat {
  const kx = METERS_PER_DEG_LAT * Math.cos((refLat * Math.PI) / 180);
  return (p) => ({ x: p.lng * kx, y: p.lat * METERS_PER_DEG_LAT });
}

function pointToSegment(p: Flat, a: Flat, b: Flat): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

const cross = (o: Flat, a: Flat, b: Flat) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

function segmentsCross(a: Flat, b: Flat, c: Flat, d: Flat): boolean {
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  // Touching or collinear overlap: an endpoint that lies on the other segment.
  return (
    pointToSegment(a, c, d) < 1e-6 ||
    pointToSegment(b, c, d) < 1e-6 ||
    pointToSegment(c, a, b) < 1e-6 ||
    pointToSegment(d, a, b) < 1e-6
  );
}

function pointInPolygon(p: Flat, ring: Flat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** Distance in metres from a point to the segment a-b (0 when it lies on it). */
export function pointToSegmentMeters(p: GeoPoint, a: GeoPoint, b: GeoPoint): number {
  const flat = flattener(p.lat);
  return pointToSegment(flat(p), flat(a), flat(b));
}

/** Distance in metres from the segment a-b to a circle's edge (0 when the segment touches or enters it). */
export function segmentToCircleMeters(a: GeoPoint, b: GeoPoint, center: GeoPoint, radiusM: number): number {
  return Math.max(0, pointToSegmentMeters(center, a, b) - radiusM);
}

/** Distance in metres from the segment a-b to a polygon (0 when it crosses, touches or lies inside it). */
export function segmentToPolygonMeters(a: GeoPoint, b: GeoPoint, polygon: GeoPoint[]): number {
  if (polygon.length < 3) {
    return Infinity;
  }
  const flat = flattener(a.lat);
  const fa = flat(a);
  const fb = flat(b);
  const ring = polygon.map(flat);
  if (pointInPolygon(fa, ring) || pointInPolygon(fb, ring)) {
    return 0;
  }
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const c = ring[i];
    const d = ring[(i + 1) % ring.length];
    if (segmentsCross(fa, fb, c, d)) {
      return 0;
    }
    best = Math.min(best, pointToSegment(fa, c, d), pointToSegment(fb, c, d), pointToSegment(c, fa, fb), pointToSegment(d, fa, fb));
  }
  return best;
}

/** The area of a zone rule or hazard: a circle or a simple polygon. */
export type Area =
  | { kind: 'circle'; center: GeoPoint; radiusM: number }
  | { kind: 'polygon'; points: GeoPoint[] };

/** Distance in metres from a route (a polyline of 2 or more points) to an area; 0 when it crosses it. */
export function routeToAreaMeters(route: GeoPoint[], area: Area): number {
  let best = Infinity;
  const last = Math.max(route.length - 1, 1);
  for (let i = 0; i < last; i++) {
    const a = route[i];
    const b = route[i + 1] ?? route[i];
    const d =
      area.kind === 'circle'
        ? segmentToCircleMeters(a, b, area.center, area.radiusM)
        : segmentToPolygonMeters(a, b, area.points);
    best = Math.min(best, d);
  }
  return best;
}

/** True when no two edges of the polygon cross (a simple polygon). Edges that share a corner do not count. */
export function isSimplePolygon(points: GeoPoint[]): boolean {
  if (points.length < 3) {
    return false;
  }
  const flat = flattener(points[0].lat);
  const ring = points.map(flat);
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) {
        continue;
      }
      if (segmentsCross(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n])) {
        return false;
      }
    }
  }
  return true;
}
