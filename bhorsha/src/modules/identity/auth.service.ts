import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, type QueryResult, Repository } from 'typeorm';
import { runInTransaction } from '../../common/transaction.js';
import { AuditLogsService } from '../audit/audit-logs.service.js';
import { DriverProfile } from '../fleet/entities/driver-profile.entity.js';
import { NotifyService } from '../notify/notify.service.js';
import { Role, User } from './entities/user.entity.js';
import type { LoginDto } from './dto/login.dto.js';
import type { RegisterDto } from './dto/register.dto.js';
import type { RequestOtpDto } from './dto/request-otp.dto.js';
import type { ResetPasswordDto } from './dto/reset-password.dto.js';
import { LoginLimitsService } from './login-limits.service.js';
import { OtpPurpose, type OtpSent, OtpService } from './otp.service.js';
import { PasswordService } from './password.service.js';
import { type DeviceInfo, type SessionTokens, SessionsService } from './sessions.service.js';
import {
  type PublicDriverProfile,
  type PublicUser,
  toPublicDriverProfile,
  toPublicUser,
} from './user-response.js';
import { welcomeEmail } from './welcome-email.js';

export type { JwtPayload } from './sessions.service.js';

export type LoginResult = SessionTokens & { user: PublicUser };

export type RegisteredUser = PublicUser & {
  driverProfile: PublicDriverProfile | null;
};

const INVALID_LOGIN = 'Invalid phone or password';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(DriverProfile)
    private readonly drivers: Repository<DriverProfile>,
    private readonly dataSource: DataSource,
    private readonly passwords: PasswordService,
    private readonly otp: OtpService,
    private readonly sessions: SessionsService,
    private readonly limits: LoginLimitsService,
    private readonly audit: AuditLogsService,
    private readonly notify: NotifyService,
  ) {}

  /**
   * Texts a code for sign-up or a password reset. The answer never says whether the phone has an
   * account: sign-up with a phone that has one texts its owner a note instead of a code, and a
   * reset for a phone with none texts nothing. Either way it counts toward the limits.
   */
  async requestOtp(dto: RequestOtpDto, ip: string | null): Promise<OtpSent> {
    const account = await this.users.exists({ where: { phone: dto.phone } });
    const delivery =
      dto.purpose === OtpPurpose.SIGN_UP ? (account ? 'ACCOUNT_EXISTS' : 'CODE') : account ? 'CODE' : 'NONE';
    return this.otp.send(dto.phone, dto.purpose, ip, delivery);
  }

  /**
   * Creates a rider or a driver once the phone's sign-up code is right (FR-ID-1). For a driver
   * the user and the driver profile are inserted in one transaction, so a taken licence number
   * leaves no user behind; the code is used up in that transaction too, so a sign-up refused for a
   * taken email or licence number (409, from the filter) can try the code again, within its 5 tries.
   */
  async register(dto: RegisterDto): Promise<RegisteredUser> {
    const isDriver = dto.role === Role.DRIVER;
    if (!isDriver && dto.licenceNo !== undefined) {
      throw new BadRequestException('Only drivers have a licence number');
    }
    if (isDriver && !dto.licenceNo) {
      throw new BadRequestException('licenceNo is required for drivers');
    }
    const otpId = await this.otp.check(dto.phone, OtpPurpose.SIGN_UP, dto.otp);
    // Hash before the transaction: bcrypt is slow and shouldn't hold a connection.
    const passwordHash = await this.passwords.hash(dto.password);
    const userId = await runInTransaction(this.dataSource, async (runner) => {
      await this.otp.consume(runner, otpId);
      const inserted = await runner.manager.insert(User, {
        fullName: dto.fullName,
        phone: dto.phone,
        email: dto.email ?? null,
        passwordHash,
        role: dto.role,
        phoneVerifiedAt: new Date(),
      });
      const [identifier] = inserted.identifiers as Array<{ id: number }>;
      const id = Number(identifier.id);
      if (isDriver && dto.licenceNo) {
        await runner.manager.insert(DriverProfile, { userId: id, licenceNo: dto.licenceNo });
      }
      return id;
    });
    const registered = await this.findRegistered(userId);
    // After the commit, and not awaited: a slow or failed email never holds up or undoes a sign-up.
    void this.sendWelcome(registered);
    return registered;
  }

  /** The welcome email, for a new account that gave an email address. Never throws. */
  private async sendWelcome(user: RegisteredUser): Promise<void> {
    if (!user.email) {
      return;
    }
    try {
      const sent = await this.notify.sendEmail({
        to: user.email,
        fromName: 'Bhorsha',
        // One welcome per account, even if a retry calls this twice (Resend keeps keys 24 h).
        idempotencyKey: `welcome-user/${user.id}`,
        ...welcomeEmail(user),
      });
      if (!sent) {
        this.logger.warn(`The welcome email for user #${user.id} was not delivered`);
      }
    } catch (error) {
      this.logger.warn(`Could not send the welcome email for user #${user.id}: ${(error as Error).message}`);
    }
  }

  /**
   * Phone and password for a session (README §18). The try is counted before the password is
   * checked, and too many wrong passwords for the phone, or from the network, is 429 without
   * checking it. A wrong password (or an unknown phone) stays counted. A driver's login ends their
   * other sessions (one device, FR-ID-3).
   */
  async login(dto: LoginDto, device: DeviceInfo): Promise<LoginResult> {
    const attempt = await this.limits.begin(dto.phone, device.ip ?? null);
    const user = await this.users
      .createQueryBuilder('u')
      .addSelect('u.passwordHash')
      .where('u.phone = :phone', { phone: dto.phone })
      .getOne();
    if (!user) {
      await this.passwords.compareWithDummy(dto.password);
      throw new UnauthorizedException(INVALID_LOGIN);
    }
    if (!(await this.passwords.compare(dto.password, user.passwordHash))) {
      throw new UnauthorizedException(INVALID_LOGIN);
    }
    // Only checked after the password matched, so it can't be used to probe phones.
    if (!user.isActive) {
      await this.limits.release(attempt);
      throw new ForbiddenException('Account is deactivated');
    }
    await this.limits.clear(dto.phone);
    const tokens = await this.sessions.start(user, {
      ...device,
      deviceId: dto.deviceId ?? null,
      deviceName: dto.deviceName ?? null,
    });
    return { ...tokens, user: toPublicUser(user) };
  }

  /**
   * A forgotten password: the phone's reset code, then the new password. Every device is logged
   * out, and the phone's failed logins are forgotten. The audit row is written here, in the same
   * transaction, because only here is it known whose password it was (the route is public).
   */
  async resetPassword(
    dto: ResetPasswordDto,
    request: { requestId?: string; ip?: string } = {},
  ): Promise<{ message: string }> {
    const otpId = await this.otp.check(dto.phone, OtpPurpose.PASSWORD_RESET, dto.otp);
    const passwordHash = await this.passwords.hash(dto.newPassword);
    await runInTransaction(this.dataSource, async (runner) => {
      await this.otp.consume(runner, otpId);
      const updated: QueryResult = await runner.query(
        'UPDATE users SET password_hash = $2 WHERE phone = $1 RETURNING id',
        [dto.phone, passwordHash],
        true,
      );
      const [account] = updated.records as { id: number }[];
      if (!account) {
        throw new BadRequestException({ code: 'OTP_INVALID', message: 'Wrong code: ask for a new one' });
      }
      const ended: QueryResult = await runner.query(
        `UPDATE auth_sessions SET revoked_at = now(), revoked_reason = 'PASSWORD_RESET'
          WHERE user_id = $1 AND revoked_at IS NULL RETURNING id`,
        [account.id],
        true,
      );
      await runner.query('DELETE FROM login_failures WHERE phone = $1', [dto.phone]);
      await this.audit.record(
        runner.manager,
        { userId: account.id, ...request },
        'PASSWORD_RESET',
        'users',
        account.id,
        null,
        { devicesLoggedOut: ended.records.length },
      );
    });
    return { message: 'Password changed: log in with the new one. Every device was logged out.' };
  }

  private async findRegistered(id: number): Promise<RegisteredUser> {
    const user = await this.users.findOneByOrFail({ id });
    const profile =
      user.role === Role.DRIVER
        ? await this.drivers.findOneBy({ userId: id })
        : null;
    return {
      ...toPublicUser(user),
      driverProfile: profile ? toPublicDriverProfile(profile) : null,
    };
  }
}
