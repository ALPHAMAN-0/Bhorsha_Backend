import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, type JwtSignOptions } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { DriverProfile } from '../fleet/entities/driver-profile.entity.js';
import { AuditModule } from '../audit/audit.module.js';
import { NotifyModule } from '../notify/notify.module.js';
import { User } from './entities/user.entity.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { DriverVerificationController } from './driver-verification.controller.js';
import { DriverVerificationService } from './driver-verification.service.js';
import { EmergencyContactController } from './emergency-contact.controller.js';
import { EmergencyContactService } from './emergency-contact.service.js';
import { JwtStrategy } from './jwt.strategy.js';
import { LoginLimitsService } from './login-limits.service.js';
import { OtpService } from './otp.service.js';
import { PasswordService } from './password.service.js';
import { SessionsService } from './sessions.service.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([User, DriverProfile]),
    PassportModule,
    NotifyModule,
    AuditModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_ACCESS_SECRET'),
        signOptions: {
          algorithm: 'HS256',
          // Read as SessionsService reads it, so the expiresIn a login reports is the token's.
          expiresIn: (config.get<string>('JWT_ACCESS_TTL') || '15m') as JwtSignOptions['expiresIn'],
        },
      }),
    }),
  ],
  controllers: [AuthController, EmergencyContactController, UsersController, DriverVerificationController],
  providers: [
    AuthService,
    PasswordService,
    OtpService,
    SessionsService,
    LoginLimitsService,
    EmergencyContactService,
    UsersService,
    DriverVerificationService,
    JwtStrategy,
    // Global guards run in this order: first who you are, then what you may do.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  // The real-time module checks socket handshakes with the same session and token rules.
  exports: [SessionsService, JwtModule],
})
export class IdentityModule {}
