import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { DriverProfile } from '../fleet/entities/driver-profile.entity.js';
import { Role, User } from './entities/user.entity.js';
import { AuthService } from './auth.service.js';
import type { RegisterDto } from './dto/register.dto.js';
import { tooManyRequests } from './login-limits.service.js';
import { OtpPurpose } from './otp.service.js';

const NOW = new Date('2026-11-19T10:00:00Z');

function storedUser(overrides: Partial<User> = {}): User {
  return {
    id: 7,
    fullName: 'Rahim Uddin',
    phone: '+8801712345678',
    email: null,
    passwordHash: '$2b$12$stored-hash',
    role: Role.RIDER,
    isActive: true,
    suspendedUntil: null,
    phoneVerifiedAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

const TOKENS = {
  accessToken: 'signed.jwt.token',
  tokenType: 'Bearer' as const,
  expiresIn: '15m',
  refreshToken: 'refresh-token',
  refreshExpiresInDays: 30,
  sessionId: '1b4e28ba-2fa1-11d2-883f-0016d3cca427',
};

function setup() {
  const runner = {
    connect: vi.fn(),
    startTransaction: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    release: vi.fn(),
    query: vi.fn().mockResolvedValue({ records: [{ id: 7 }] }),
    manager: {
      insert: vi.fn().mockResolvedValue({ identifiers: [{ id: 7 }] }),
    },
  };
  const loginQuery = {
    addSelect: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    getOne: vi.fn(),
  };
  const users = {
    exists: vi.fn().mockResolvedValue(false),
    findOneByOrFail: vi.fn(),
    createQueryBuilder: vi.fn(() => loginQuery),
  };
  const drivers = { findOneBy: vi.fn() };
  const dataSource = { createQueryRunner: vi.fn(() => runner) };
  const passwords = {
    hash: vi.fn().mockResolvedValue('$2b$12$new-hash'),
    compare: vi.fn(),
    compareWithDummy: vi.fn(),
  };
  const otp = {
    send: vi.fn().mockResolvedValue({ sentTo: '+8801•••••5678', expiresInSeconds: 300, resendAfterSeconds: 60 }),
    check: vi.fn().mockResolvedValue(41),
    consume: vi.fn(),
  };
  const sessions = { start: vi.fn().mockResolvedValue(TOKENS) };
  const limits = { begin: vi.fn().mockResolvedValue(55), release: vi.fn(), clear: vi.fn() };
  const audit = { record: vi.fn() };
  const notify = { sendEmail: vi.fn().mockResolvedValue(true) };
  const service = new AuthService(
    users as never,
    drivers as never,
    dataSource as never,
    passwords as never,
    otp as never,
    sessions as never,
    limits as never,
    audit as never,
    notify as never,
  );
  return { service, runner, users, drivers, passwords, otp, sessions, limits, audit, notify, loginQuery };
}

function registration(overrides: Partial<RegisterDto> = {}): RegisterDto {
  return {
    fullName: 'Rahim Uddin',
    phone: '+8801712345678',
    password: 'Str0ngPass!',
    role: Role.RIDER,
    otp: '123456',
    ...overrides,
  };
}

const rider = registration();

describe('AuthService.requestOtp', () => {
  it.each([
    [OtpPurpose.SIGN_UP, false, 'CODE'],
    [OtpPurpose.SIGN_UP, true, 'ACCOUNT_EXISTS'],
    [OtpPurpose.PASSWORD_RESET, true, 'CODE'],
    [OtpPurpose.PASSWORD_RESET, false, 'NONE'],
  ])('%s for a phone with an account: %s texts %s, with the same answer', async (purpose, account, delivery) => {
    const { service, users, otp } = setup();
    users.exists.mockResolvedValue(account);

    const sent = await service.requestOtp({ phone: '+8801712345678', purpose }, '10.0.0.1');

    expect(otp.send).toHaveBeenCalledWith('+8801712345678', purpose, '10.0.0.1', delivery);
    expect(sent).toEqual({ sentTo: '+8801•••••5678', expiresInSeconds: 300, resendAfterSeconds: 60 });
  });
});

describe('AuthService.register', () => {
  it('checks the code, then creates a verified rider and uses the code up in the same transaction', async () => {
    const { service, runner, users, passwords, otp } = setup();
    users.findOneByOrFail.mockResolvedValue(storedUser());

    const result = await service.register(rider);

    expect(otp.check).toHaveBeenCalledWith('+8801712345678', OtpPurpose.SIGN_UP, '123456');
    expect(passwords.hash).toHaveBeenCalledWith('Str0ngPass!');
    expect(otp.consume).toHaveBeenCalledWith(runner, 41);
    expect(runner.manager.insert).toHaveBeenCalledTimes(1);
    expect(runner.manager.insert).toHaveBeenCalledWith(User, {
      fullName: 'Rahim Uddin',
      phone: '+8801712345678',
      email: null,
      passwordHash: '$2b$12$new-hash',
      role: Role.RIDER,
      phoneVerifiedAt: expect.any(Date),
    });
    expect(runner.commitTransaction).toHaveBeenCalled();
    expect(runner.release).toHaveBeenCalled();
    expect(result.driverProfile).toBeNull();
    expect(result).not.toHaveProperty('passwordHash');
  });

  it('creates a driver and the driver profile in the same transaction', async () => {
    const { service, runner, users, drivers } = setup();
    users.findOneByOrFail.mockResolvedValue(storedUser({ role: Role.DRIVER }));
    drivers.findOneBy.mockResolvedValue({
      userId: 7,
      licenceNo: 'DK-0123456789',
      verification: 'PENDING',
      status: 'OFFLINE',
    });

    const result = await service.register(
      registration({ role: Role.DRIVER, licenceNo: 'DK-0123456789' }),
    );

    expect(runner.manager.insert).toHaveBeenNthCalledWith(2, DriverProfile, {
      userId: 7,
      licenceNo: 'DK-0123456789',
    });
    expect(runner.startTransaction).toHaveBeenCalledTimes(1);
    expect(runner.commitTransaction).toHaveBeenCalledTimes(1);
    expect(result.driverProfile).toEqual({
      licenceNo: 'DK-0123456789',
      verification: 'PENDING',
      status: 'OFFLINE',
    });
  });

  it('rolls back the user, and the use of the code, when the licence number is taken', async () => {
    const { service, runner, otp } = setup();
    const taken = new QueryFailedError(
      'INSERT INTO driver_profiles ...',
      [],
      Object.assign(new Error('duplicate'), {
        code: '23505',
        constraint: 'uq_driver_profiles_licence_no',
      }),
    );
    runner.manager.insert
      .mockResolvedValueOnce({ identifiers: [{ id: 7 }] })
      .mockRejectedValueOnce(taken);

    await expect(
      service.register(registration({ role: Role.DRIVER, licenceNo: 'DK-1' })),
    ).rejects.toBe(taken);

    expect(otp.consume).toHaveBeenCalledWith(runner, 41);
    expect(runner.rollbackTransaction).toHaveBeenCalled();
    expect(runner.commitTransaction).not.toHaveBeenCalled();
    expect(runner.release).toHaveBeenCalled();
  });

  it('refuses a licence number on a rider account before looking at the code', async () => {
    const { service, passwords, otp } = setup();
    await expect(
      service.register(registration({ licenceNo: 'DK-1' })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(otp.check).not.toHaveBeenCalled();
    expect(passwords.hash).not.toHaveBeenCalled();
  });

  it('creates nothing with a wrong code', async () => {
    const { service, passwords, otp, runner } = setup();
    otp.check.mockRejectedValue(new BadRequestException({ code: 'OTP_INVALID', message: 'Wrong code' }));
    await expect(service.register(rider)).rejects.toBeInstanceOf(BadRequestException);
    expect(passwords.hash).not.toHaveBeenCalled();
    expect(runner.startTransaction).not.toHaveBeenCalled();
  });
});

describe('AuthService.register: welcome email', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('emails a welcome, once per account, when the new user gave an email address', async () => {
    const { service, users, notify } = setup();
    users.findOneByOrFail.mockResolvedValue(storedUser({ email: 'rahim@example.com' }));

    await service.register(registration({ email: 'rahim@example.com' }));

    expect(notify.sendEmail).toHaveBeenCalledTimes(1);
    expect(notify.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'rahim@example.com',
        subject: 'Welcome to Bhorsha',
        fromName: 'Bhorsha',
        idempotencyKey: 'welcome-user/7',
        html: expect.stringContaining('Rahim Uddin'),
      }),
    );
  });

  it('sends nothing when the account has no email address', async () => {
    const { service, users, notify } = setup();
    users.findOneByOrFail.mockResolvedValue(storedUser());

    await service.register(rider);

    expect(notify.sendEmail).not.toHaveBeenCalled();
  });

  it('still answers with the new account when the email fails or throws', async () => {
    const { service, users, notify } = setup();
    users.findOneByOrFail.mockResolvedValue(storedUser({ email: 'rahim@example.com' }));
    notify.sendEmail.mockRejectedValueOnce(new Error('network down'));

    const result = await service.register(registration({ email: 'rahim@example.com' }));
    await new Promise((resolve) => setImmediate(resolve));

    expect(result.id).toBe(7);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('welcome email for user #7'));
  });

  it('does not wait for the email before answering', async () => {
    const { service, users, notify } = setup();
    users.findOneByOrFail.mockResolvedValue(storedUser({ email: 'rahim@example.com' }));
    notify.sendEmail.mockReturnValue(new Promise(() => undefined));

    await expect(service.register(registration({ email: 'rahim@example.com' }))).resolves.toMatchObject({ id: 7 });
  });
});

describe('AuthService.login', () => {
  const credentials = { phone: '+8801712345678', password: 'Str0ngPass!' };
  const device = { ip: '10.0.0.1', userAgent: 'BhorshaDriver/1.0' };

  it('counts the try first, and stops a phone over its limit before looking it up', async () => {
    const { service, limits, loginQuery, passwords } = setup();
    limits.begin.mockRejectedValue(tooManyRequests('Too many wrong passwords', 600));

    await expect(service.login(credentials, device)).rejects.toBeInstanceOf(HttpException);
    expect(limits.begin).toHaveBeenCalledWith('+8801712345678', '10.0.0.1');
    expect(loginQuery.getOne).not.toHaveBeenCalled();
    expect(passwords.compare).not.toHaveBeenCalled();
  });

  it('answers an unknown phone like a wrong password, after a dummy compare; the try stays counted', async () => {
    const { service, loginQuery, passwords, limits } = setup();
    loginQuery.getOne.mockResolvedValue(null);

    await expect(service.login(credentials, device)).rejects.toThrow(
      new UnauthorizedException('Invalid phone or password'),
    );
    expect(passwords.compareWithDummy).toHaveBeenCalledWith('Str0ngPass!');
    expect(limits.release).not.toHaveBeenCalled();
    expect(limits.clear).not.toHaveBeenCalled();
  });

  it('rejects a wrong password with 401; the try stays counted', async () => {
    const { service, loginQuery, passwords, limits, sessions } = setup();
    loginQuery.getOne.mockResolvedValue(storedUser());
    passwords.compare.mockResolvedValue(false);

    await expect(service.login(credentials, device)).rejects.toThrow(
      new UnauthorizedException('Invalid phone or password'),
    );
    expect(limits.release).not.toHaveBeenCalled();
    expect(limits.clear).not.toHaveBeenCalled();
    expect(sessions.start).not.toHaveBeenCalled();
  });

  it('rejects a deactivated account with 403 once the password matched, taking the try back', async () => {
    const { service, loginQuery, passwords, sessions, limits } = setup();
    loginQuery.getOne.mockResolvedValue(storedUser({ isActive: false }));
    passwords.compare.mockResolvedValue(true);

    await expect(service.login(credentials, device)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(limits.release).toHaveBeenCalledWith(55);
    expect(sessions.start).not.toHaveBeenCalled();
  });

  it('starts a session for the right password, clears the failures and never returns the hash', async () => {
    const { service, loginQuery, passwords, limits, sessions } = setup();
    const admin = storedUser({ role: Role.ADMIN });
    loginQuery.getOne.mockResolvedValue(admin);
    passwords.compare.mockResolvedValue(true);

    const result = await service.login(
      { ...credentials, deviceId: 'android-7f3c2a', deviceName: 'Galaxy A15' },
      device,
    );

    expect(loginQuery.addSelect).toHaveBeenCalledWith('u.passwordHash');
    expect(passwords.compare).toHaveBeenCalledWith(
      'Str0ngPass!',
      '$2b$12$stored-hash',
    );
    expect(limits.clear).toHaveBeenCalledWith('+8801712345678');
    expect(sessions.start).toHaveBeenCalledWith(admin, {
      ip: '10.0.0.1',
      userAgent: 'BhorshaDriver/1.0',
      deviceId: 'android-7f3c2a',
      deviceName: 'Galaxy A15',
    });
    expect(result).toMatchObject({
      accessToken: 'signed.jwt.token',
      refreshToken: 'refresh-token',
      tokenType: 'Bearer',
      expiresIn: '15m',
    });
    expect(result.user).not.toHaveProperty('passwordHash');
  });
});

describe('AuthService.resetPassword', () => {
  const reset = { phone: '+8801712345678', otp: '654321', newPassword: 'N3wStr0ngPass!' };

  it('sets the new password, logs every device out and forgets failed logins, in one transaction', async () => {
    const { service, runner, otp, passwords, audit } = setup();
    runner.query
      .mockResolvedValueOnce({ records: [{ id: 7 }] })
      .mockResolvedValueOnce({ records: [{ id: 'a' }, { id: 'b' }] })
      .mockResolvedValueOnce({ records: [] });

    const result = await service.resetPassword(reset, { requestId: 'req-9', ip: '10.0.0.1' });

    expect(otp.check).toHaveBeenCalledWith('+8801712345678', OtpPurpose.PASSWORD_RESET, '654321');
    expect(passwords.hash).toHaveBeenCalledWith('N3wStr0ngPass!');
    expect(otp.consume).toHaveBeenCalledWith(runner, 41);
    const sql = runner.query.mock.calls.map(([text]) => String(text));
    expect(sql[0]).toContain('UPDATE users SET password_hash');
    expect(runner.query.mock.calls[0][1]).toEqual(['+8801712345678', '$2b$12$new-hash']);
    expect(sql[1]).toContain("revoked_reason = 'PASSWORD_RESET'");
    expect(runner.query.mock.calls[1][1]).toEqual([7]);
    expect(sql[2]).toContain('DELETE FROM login_failures');
    // Audited here, with the account: the route is public.
    expect(audit.record).toHaveBeenCalledWith(
      runner.manager,
      { userId: 7, requestId: 'req-9', ip: '10.0.0.1' },
      'PASSWORD_RESET',
      'users',
      7,
      null,
      { devicesLoggedOut: 2 },
    );
    expect(runner.commitTransaction).toHaveBeenCalledTimes(1);
    expect(result.message).toContain('Every device was logged out');
  });

  it('changes nothing for a phone with no account', async () => {
    const { service, runner, audit } = setup();
    runner.query.mockResolvedValueOnce({ records: [] });

    await expect(service.resetPassword(reset)).rejects.toBeInstanceOf(BadRequestException);
    expect(audit.record).not.toHaveBeenCalled();
    expect(runner.rollbackTransaction).toHaveBeenCalled();
    expect(runner.commitTransaction).not.toHaveBeenCalled();
  });
});
