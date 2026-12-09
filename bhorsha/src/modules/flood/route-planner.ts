import { Injectable } from '@nestjs/common';
import type { GeoPoint } from './geometry.js';

/**
 * The port for "the planned route from pickup to drop-off" as a polyline (README §15 step 1).
 * There is no routing provider yet, so StraightLineRoutePlanner is bound to it; a Barikoi or OSRM
 * planner replaces the binding in FloodModule without touching the corridor check.
 */
export abstract class RoutePlanner {
  abstract plan(from: GeoPoint, to: GeoPoint): GeoPoint[] | Promise<GeoPoint[]>;
}

/** The straight segment from pickup to drop-off. */
@Injectable()
export class StraightLineRoutePlanner extends RoutePlanner {
  plan(from: GeoPoint, to: GeoPoint): GeoPoint[] {
    return [from, to];
  }
}
