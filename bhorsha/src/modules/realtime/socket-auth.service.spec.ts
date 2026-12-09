import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Role } from '../identity/entities/user.entity.js';
import type { SessionsService } from '../identity/sessions.service.js';
import { SocketAuthService } from './socket-auth.service.js';
import { InMemoryTicketStore } from './ticket-store.js';

const SECRET = 'test-secret-test-secret-test-secret-32';
const SID = '1b4e28ba-2fa1-11d2-883f-0016d3cca427';

function setup(role: Role = Role.DRIVER) {
  const jwt = new JwtService({ secret: SECRET, signOptions: { algorithm: 'HS256', expiresIn: '15m' } });
  const authenticate = vi.fn(async (payload: { sub?: number; sid?: string }) => ({
    id: Number(payload.sub),
    role,
    suspendedUntil: null,
    sessionId: payload.sid,
  }));
  const tickets = new InMemoryTicketStore();
  const service = new SocketAuthService(jwt, { authenticate } as unknown as SessionsService, tickets);
  const token = (payload: object = { sub: 5, role, sid: SID }, options: object = {}) => jwt.signAsync(payload, options);
  return { service, jwt, authenticate, tickets, token };
}

describe('SocketAuthService.authenticate with an access token', () => {
  it('accepts a valid token in the auth object and loads the user through the session check', async () => {
    const { service, token, authenticate } = setup();
    const user = await service.authenticate({ auth: { token: await token() } }, [Role.DRIVER]);
    expect(user).toMatchObject({ id: 5, role: Role.DRIVER, sessionId: SID });
    expect(authenticate).toHaveBeenCalledWith(expect.objectContaining({ sub: 5, sid: SID }));
  });

  it('accepts a Bearer Authorization header (non-browser clients)', async () => {
    const { service, token } = setup();
    const header = `Bearer ${await token()}`;
    await expect(service.authenticate({ headers: { authorization: header } }, [Role.DRIVER])).resolves.toMatchObject({ id: 5 });
  });

  it('accepts a Bearer prefix in the auth token', async () => {
    const { service, token } = setup();
    await expect(service.authenticate({ auth: { token: `Bearer ${await token()}` } }, [Role.DRIVER])).resolves.toMatchObject({ id: 5 });
  });

  it.each([
    ['nothing', {}],
    ['an empty token', { auth: { token: '' } }],
    ['a token that is not a string', { auth: { token: 42 } }],
    ['garbage', { auth: { token: 'not.a.jwt' } }],
  ])('refuses %s', async (_name, handshake) => {
    const { service } = setup();
    await expect(service.authenticate(handshake, [Role.DRIVER])).rejects.toThrow(UnauthorizedException);
  });

  it('refuses a token signed with another secret', async () => {
    const { service } = setup();
    const other = await new JwtService({ secret: 'another-secret-another-secret-123456' }).signAsync({ sub: 5, sid: SID });
    await expect(service.authenticate({ auth: { token: other } }, [Role.DRIVER])).rejects.toThrow('Missing or invalid');
  });

  it('refuses an unsigned (alg none) token', async () => {
    const { service } = setup();
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const none = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: 5, sid: SID })}.`;
    await expect(service.authenticate({ auth: { token: none } }, [Role.DRIVER])).rejects.toThrow(UnauthorizedException);
  });

  it('says so when the token expired', async () => {
    const { service, token } = setup();
    const expired = await token({ sub: 5, sid: SID }, { expiresIn: -10 });
    await expect(service.authenticate({ auth: { token: expired } }, [Role.DRIVER])).rejects.toThrow('Access token expired');
  });

  it('refuses a revoked session or a deactivated user: the session check throws', async () => {
    const { service, token, authenticate } = setup();
    authenticate.mockRejectedValue(new UnauthorizedException('This login was ended'));
    await expect(service.authenticate({ auth: { token: await token() } }, [Role.DRIVER])).rejects.toThrow('This login was ended');
  });

  it('refuses a role the namespace does not allow (a rider on /ops)', async () => {
    const { service, token } = setup(Role.RIDER);
    await expect(service.authenticate({ auth: { token: await token() } }, [Role.SUPPORT, Role.ADMIN])).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('lets Support and Admin onto /ops', async () => {
    for (const role of [Role.SUPPORT, Role.ADMIN]) {
      const { service, token } = setup(role);
      await expect(service.authenticate({ auth: { token: await token() } }, [Role.SUPPORT, Role.ADMIN])).resolves.toMatchObject({ role });
    }
  });

  it('the role comes from the database, not from the token', async () => {
    const { service, token } = setup(Role.RIDER);
    const claimsAdmin = await token({ sub: 5, role: Role.ADMIN, sid: SID });
    await expect(service.authenticate({ auth: { token: claimsAdmin } }, [Role.ADMIN])).rejects.toThrow(ForbiddenException);
  });
});

describe('SocketAuthService tickets', () => {
  const driver = { id: 5, role: Role.DRIVER, suspendedUntil: null, sessionId: SID };

  it('issues a ticket for the session that works once', async () => {
    const { service, authenticate } = setup();
    const { ticket, expiresInSeconds } = await service.issueTicket(driver);
    expect(expiresInSeconds).toBe(60);
    const user = await service.authenticate({ auth: { ticket } }, [Role.DRIVER]);
    expect(user).toMatchObject({ id: 5, sessionId: SID });
    expect(authenticate).toHaveBeenCalledWith({ sub: 5, sid: SID });
  });

  it('refuses a reused ticket', async () => {
    const { service } = setup();
    const { ticket } = await service.issueTicket(driver);
    await service.authenticate({ auth: { ticket } }, [Role.DRIVER]);
    await expect(service.authenticate({ auth: { ticket } }, [Role.DRIVER])).rejects.toThrow('invalid, used or expired');
  });

  it('refuses an expired ticket', async () => {
    let now = 0;
    const jwt = new JwtService({ secret: SECRET });
    const tickets = new InMemoryTicketStore(() => now);
    const service = new SocketAuthService(jwt, { authenticate: vi.fn() } as unknown as SessionsService, tickets);
    const { ticket } = await service.issueTicket(driver);
    now = 61_000;
    await expect(service.authenticate({ auth: { ticket } }, [Role.DRIVER])).rejects.toThrow(UnauthorizedException);
  });

  it('refuses an unknown ticket, even with a valid token next to it', async () => {
    const { service, token } = setup();
    await expect(service.authenticate({ auth: { ticket: 'made-up', token: await token() } }, [Role.DRIVER])).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('a ticket of a session ended meanwhile is refused (the session is checked again)', async () => {
    const { service, authenticate } = setup();
    const { ticket } = await service.issueTicket(driver);
    authenticate.mockRejectedValue(new UnauthorizedException('This login was ended'));
    await expect(service.authenticate({ auth: { ticket } }, [Role.DRIVER])).rejects.toThrow('This login was ended');
  });

  it('a ticket cannot open a namespace of another role', async () => {
    const { service } = setup(Role.DRIVER);
    const { ticket } = await service.issueTicket(driver);
    await expect(service.authenticate({ auth: { ticket } }, [Role.SUPPORT, Role.ADMIN])).rejects.toThrow(ForbiddenException);
  });

  it('is not issued to a request without a login session (the dev x-user-id header)', async () => {
    const { service } = setup();
    await expect(service.issueTicket({ id: 5, role: Role.DRIVER, suspendedUntil: null })).rejects.toThrow(BadRequestException);
  });
});

describe('SocketAuthService.recheck', () => {
  it('asks the session check again', async () => {
    const { service, authenticate } = setup();
    await service.recheck({ id: 5, role: Role.DRIVER, suspendedUntil: null, sessionId: SID });
    expect(authenticate).toHaveBeenCalledWith({ sub: 5, sid: SID });
  });
});
