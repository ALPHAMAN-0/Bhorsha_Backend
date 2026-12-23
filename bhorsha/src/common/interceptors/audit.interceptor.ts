import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  Logger,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { concatMap, type Observable } from 'rxjs';
import { DataSource } from 'typeorm';
import { AuditLogsService } from '../../modules/audit/audit-logs.service.js';
import { AUDIT_KEY, type AuditTarget } from '../decorators/audit.decorator.js';
import type { AuthenticatedRequest } from '../guards/auth-user.js';

/**
 * Keys that must never reach the audit log (the table also refuses most of them). An SOS link holds
 * its token: whoever has the link can follow the sender.
 */
const SECRET_KEY = /password|token|secret|pin$|^otp$|^tracking_url$/i;

/**
 * After a route marked with @Audit() succeeds, writes one row to audit_logs:
 * who did it, what happened, which row changed and the result without secrets.
 * A failed route writes nothing. If the audit row itself fails, the change is
 * already saved, so the request still succeeds and the error is logged.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  private readonly logger = new Logger('Audit');

  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AuditLogsService,
    private readonly dataSource: DataSource,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const target = this.reflector.get<AuditTarget | undefined>(
      AUDIT_KEY,
      context.getHandler(),
    );
    if (!target) {
      return next.handle();
    }
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    return next.handle().pipe(
      concatMap(async (result: unknown) => {
        await this.write(target, request, result);
        return result;
      }),
    );
  }

  private async write(
    target: AuditTarget,
    request: AuthenticatedRequest,
    result: unknown,
  ): Promise<void> {
    try {
      const newValue = result === undefined || target.hideValues ? null : withoutSecrets(result);
      await this.audit.record(
        this.dataSource.manager,
        {
          userId: request.user?.id ?? null,
          requestId: request.requestId,
          ip: request.ip,
        },
        target.action,
        target.entity,
        entityIdOf(request, result),
        null,
        newValue as object | null,
      );
    } catch (error) {
      this.logger.error(
        `Could not write the audit row for ${target.action}: ${(error as Error).message}`,
      );
    }
  }
}

/** The changed row's id: from the response, else from the path, else the user's own id. */
function entityIdOf(
  request: AuthenticatedRequest,
  result: unknown,
): number | null {
  const fromResult =
    result !== null && typeof result === 'object'
      ? (result as { id?: unknown }).id
      : undefined;
  const params = (request.params ?? {}) as Record<string, string | undefined>;
  for (const candidate of [
    fromResult,
    params.pid,
    params.id,
    request.user?.id,
  ]) {
    const id = Number(candidate);
    if (Number.isInteger(id) && id > 0) {
      return id;
    }
  }
  return null;
}

/** A plain copy of the value with every password, token and PIN removed. */
function withoutSecrets(value: unknown): unknown {
  const plain: unknown = JSON.parse(JSON.stringify(value));
  return strip(plain);
}

function strip(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(strip);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !SECRET_KEY.test(key))
      .map(([key, inner]) => [key, strip(inner)]),
  );
}
