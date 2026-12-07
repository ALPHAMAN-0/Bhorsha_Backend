import { SetMetadata } from '@nestjs/common';

export const AUDIT_KEY = 'audit';

export interface AuditTarget {
  /** What happened, for example VEHICLE_CREATED. */
  action: string;
  /** The table that changed, for example vehicles. */
  entity: string;
}

/**
 * Marks a route that creates, changes or deletes data. After the route
 * succeeds, the global AuditInterceptor writes one row to audit_logs.
 */
export const Audit = (action: string, entity: string) =>
  SetMetadata(AUDIT_KEY, { action, entity } satisfies AuditTarget);
