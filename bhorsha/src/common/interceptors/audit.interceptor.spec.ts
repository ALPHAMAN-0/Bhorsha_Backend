import {
  type CallHandler,
  type ExecutionContext,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { firstValueFrom, of, throwError } from 'rxjs';
import type { DataSource } from 'typeorm';
import type { AuditLogsService } from '../../modules/audit/audit-logs.service.js';
import { Audit } from '../decorators/audit.decorator.js';
import { AuditInterceptor } from './audit.interceptor.js';

class DemoController {
  @Audit('VEHICLE_CREATED', 'vehicles')
  audited(this: void) {}

  notAudited(this: void) {}

  @Audit('EMERGENCY_CONTACT_SAVED', 'users', { hideValues: true })
  hidden(this: void) {}
}

const manager = { name: 'manager' };

function setup(handler: () => void, params: Record<string, string> = {}) {
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const interceptor = new AuditInterceptor(
    new Reflector(),
    audit as unknown as AuditLogsService,
    { manager } as unknown as DataSource,
  );
  const request = { user: { id: 5 }, requestId: 'req-1', ip: '::1', params };
  const context = {
    getHandler: () => handler,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return { audit, interceptor, context, request };
}

const returning = (value: unknown): CallHandler => ({
  handle: () => of(value),
});

describe('AuditInterceptor', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes one audit row after an audited route succeeds', async () => {
    const { audit, interceptor, context } = setup(
      DemoController.prototype.audited,
    );
    const vehicle = { id: 7, regNo: 'DHAKA METRO-GA 11-1111' };

    const result = await firstValueFrom(
      interceptor.intercept(context, returning(vehicle)),
    );

    expect(result).toBe(vehicle);
    expect(audit.record).toHaveBeenCalledWith(
      manager,
      { userId: 5, requestId: 'req-1', ip: '::1' },
      'VEHICLE_CREATED',
      'vehicles',
      7,
      null,
      vehicle,
    );
  });

  it('hideValues: records who did what, never what was saved', async () => {
    const { audit, interceptor, context } = setup(DemoController.prototype.hidden);
    const contact = { name: 'Ayesha Rahman', phone: '+8801711000099' };

    await expect(firstValueFrom(interceptor.intercept(context, returning(contact)))).resolves.toBe(contact);

    expect(audit.record).toHaveBeenCalledWith(
      manager,
      { userId: 5, requestId: 'req-1', ip: '::1' },
      'EMERGENCY_CONTACT_SAVED',
      'users',
      5,
      null,
      null,
    );
  });

  it('does nothing for a route without @Audit', async () => {
    const { audit, interceptor, context } = setup(
      DemoController.prototype.notAudited,
    );

    await firstValueFrom(interceptor.intercept(context, returning({ id: 1 })));

    expect(audit.record).not.toHaveBeenCalled();
  });

  it('writes nothing when the route fails', async () => {
    const { audit, interceptor, context } = setup(
      DemoController.prototype.audited,
    );
    const failing: CallHandler = {
      handle: () => throwError(() => new Error('409')),
    };

    await expect(
      firstValueFrom(interceptor.intercept(context, failing)),
    ).rejects.toThrow('409');
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('never stores passwords, tokens, PINs or the link of an SOS', async () => {
    const { audit, interceptor, context } = setup(
      DemoController.prototype.audited,
    );
    const body = {
      id: 3,
      accessToken: 'jwt',
      refreshToken: 'opaque',
      otp: '123456',
      tracking_url: 'https://api.example/api/v1/track/opaque',
      user: { id: 3, password: 'x', passwordHash: 'y', newPassword: 'z' },
      passengers: [{ id: 9, pickup_pin: '1234', pickupPin: '1234', seats: 1 }],
    };

    await firstValueFrom(interceptor.intercept(context, returning(body)));

    expect(audit.record.mock.calls[0][6]).toEqual({
      id: 3,
      user: { id: 3 },
      passengers: [{ id: 9, seats: 1 }],
    });
  });

  it('uses the id in the path when the response has none', async () => {
    const { audit, interceptor, context } = setup(
      DemoController.prototype.audited,
      { id: '12' },
    );

    await firstValueFrom(interceptor.intercept(context, returning(undefined)));

    expect(audit.record.mock.calls[0][4]).toBe(12);
    expect(audit.record.mock.calls[0][6]).toBeNull();
  });

  it('still answers the request when the audit row cannot be written', async () => {
    const logError = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const { audit, interceptor, context } = setup(
      DemoController.prototype.audited,
    );
    audit.record.mockRejectedValue(new Error('database down'));

    const result = await firstValueFrom(
      interceptor.intercept(context, returning({ id: 1 })),
    );

    expect(result).toEqual({ id: 1 });
    expect(logError).toHaveBeenCalledOnce();
  });
});
