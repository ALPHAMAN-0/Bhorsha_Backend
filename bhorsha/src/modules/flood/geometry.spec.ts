import { describe, expect, it } from 'vitest';
import {
  isSimplePolygon,
  pointToSegmentMeters,
  routeToAreaMeters,
  segmentToCircleMeters,
  segmentToPolygonMeters,
} from './geometry.js';

// Near Dhaka: 0.001 degree of latitude is about 111 m; of longitude about 102 m.
const a = { lat: 23.78, lng: 90.4 };
const b = { lat: 23.78, lng: 90.42 }; // an east-west segment of about 2.04 km
const NORTH_50M = 50 / 111_320;

describe('pointToSegmentMeters', () => {
  it('is 0 on the segment, its endpoints included', () => {
    expect(pointToSegmentMeters(a, a, b)).toBeCloseTo(0, 3);
    expect(pointToSegmentMeters(b, a, b)).toBeCloseTo(0, 3);
    expect(pointToSegmentMeters({ lat: 23.78, lng: 90.41 }, a, b)).toBeCloseTo(0, 3);
  });

  it('measures the side distance beside the segment', () => {
    const d = pointToSegmentMeters({ lat: 23.78 + NORTH_50M, lng: 90.41 }, a, b);
    expect(d).toBeCloseTo(50, 0);
  });

  it('measures to the nearest endpoint beyond the segment end', () => {
    const d = pointToSegmentMeters({ lat: 23.78, lng: 90.42 + 0.001 }, a, b);
    expect(d).toBeGreaterThan(100);
    expect(d).toBeLessThan(105);
  });

  it('handles a zero-length segment', () => {
    expect(pointToSegmentMeters({ lat: 23.78 + NORTH_50M, lng: 90.4 }, a, a)).toBeCloseTo(50, 0);
  });
});

describe('segmentToCircleMeters', () => {
  it('is 0 when the segment passes through the circle', () => {
    expect(segmentToCircleMeters(a, b, { lat: 23.7802, lng: 90.41 }, 100)).toBe(0);
  });

  it('is the gap between the segment and the circle edge', () => {
    // center 150 m north of the segment, radius 100 m: 50 m from the edge
    const d = segmentToCircleMeters(a, b, { lat: 23.78 + 150 / 111_320, lng: 90.41 }, 100);
    expect(d).toBeCloseTo(50, 0);
  });
});

describe('segmentToPolygonMeters', () => {
  const square = [
    { lat: 23.781, lng: 90.409 },
    { lat: 23.781, lng: 90.411 },
    { lat: 23.783, lng: 90.411 },
    { lat: 23.783, lng: 90.409 },
  ]; // north of the segment, 111 m to 333 m

  it('is the gap when the segment misses the polygon', () => {
    expect(segmentToPolygonMeters(a, b, square)).toBeCloseTo(111, 0);
  });

  it('is 0 when the segment crosses the polygon', () => {
    const through = segmentToPolygonMeters({ lat: 23.7805, lng: 90.41 }, { lat: 23.785, lng: 90.41 }, square);
    expect(through).toBe(0);
  });

  it('is 0 when the whole segment lies inside the polygon', () => {
    expect(segmentToPolygonMeters({ lat: 23.7815, lng: 90.4095 }, { lat: 23.7825, lng: 90.4105 }, square)).toBe(0);
  });

  it('is 0 when the segment cuts across an edge with both ends outside', () => {
    expect(segmentToPolygonMeters({ lat: 23.782, lng: 90.408 }, { lat: 23.782, lng: 90.412 }, square)).toBe(0);
  });

  it('is infinite for fewer than 3 points', () => {
    expect(segmentToPolygonMeters(a, b, square.slice(0, 2))).toBe(Infinity);
  });
});

describe('routeToAreaMeters', () => {
  it('takes the nearest segment of a polyline', () => {
    const center = { lat: 23.79, lng: 90.43 };
    const route = [a, b, { lat: 23.79, lng: 90.42 }];
    expect(routeToAreaMeters(route, { kind: 'circle', center, radiusM: 10 })).toBeGreaterThan(900);
    expect(routeToAreaMeters(route, { kind: 'circle', center: { lat: 23.785, lng: 90.42 }, radiusM: 10 })).toBe(0);
  });

  it('works for a polygon area and a one-point route', () => {
    const tri = [
      { lat: 23.78, lng: 90.4 },
      { lat: 23.78, lng: 90.401 },
      { lat: 23.781, lng: 90.4005 },
    ];
    expect(routeToAreaMeters([{ lat: 23.7803, lng: 90.4005 }], { kind: 'polygon', points: tri })).toBe(0);
  });
});

describe('isSimplePolygon', () => {
  it('accepts a square and refuses a bow tie', () => {
    const square = [
      { lat: 0, lng: 0 },
      { lat: 0, lng: 1 },
      { lat: 1, lng: 1 },
      { lat: 1, lng: 0 },
    ];
    const bowTie = [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 0, lng: 1 },
      { lat: 1, lng: 0 },
    ];
    expect(isSimplePolygon(square)).toBe(true);
    expect(isSimplePolygon(bowTie)).toBe(false);
    expect(isSimplePolygon(square.slice(0, 2))).toBe(false);
  });
});
