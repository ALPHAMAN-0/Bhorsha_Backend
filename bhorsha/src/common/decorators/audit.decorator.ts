import { SetMetadata } from '@nestjs/common';

export const AUDIT_KEY = 'audit';

export interface AuditOptions {
  /** Record that it happened but not what was saved: someone else's name and phone, for example. */
  hideValues?: boolean;
}

export interface AuditTarget extends AuditOptions {
  /** What happened, for example VEHICLE_CREATED. */
  action: string;
  /** The table that changed, for example vehicles. */
  entity: string;
}

/**
 * Marks a route that creates, changes or deletes data. After the route
 * succeeds, the global AuditInterceptor writes one row to audit_logs.
 */
export const Audit = (action: string, entity: string, options: AuditOptions = {}) =>
  SetMetadata(AUDIT_KEY, { action, entity, ...options } satisfies AuditTarget);
