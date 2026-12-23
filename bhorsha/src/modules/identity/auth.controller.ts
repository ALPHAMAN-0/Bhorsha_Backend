import { Body, Controller, Headers, HttpCode, HttpStatus, Ip, Post, Req } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Audit } from '../../common/decorators/audit.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import type { AuthenticatedRequest, AuthUser } from '../../common/guards/auth-user.js';
import { AuthService } from './auth.service.js';
import { LoginDto } from './dto/login.dto.js';
import { RefreshDto } from './dto/refresh.dto.js';
import { REGISTER_EXAMPLES, RegisterDto } from './dto/register.dto.js';
import { RequestOtpDto } from './dto/request-otp.dto.js';
import { ResetPasswordDto } from './dto/reset-password.dto.js';
import { SessionsService } from './sessions.service.js';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionsService,
  ) {}

  @Public()
  @Post('otp')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Text a 6-digit code to a phone, for sign-up or a password reset',
    description:
      'The code is valid 5 minutes and allows 5 tries; only the newest code counts. One code a minute per ' +
      'phone, a few an hour per phone and per network (429 with retryAfterSeconds). Locally the code is in the ' +
      'API log and in Mailpit (http://localhost:8025). The answer never tells whether the phone has an account: ' +
      'a sign-up for one that has gets a text that says so instead of a code, and a reset for one without gets no text.',
  })
  requestOtp(@Body() dto: RequestOtpDto, @Ip() ip: string) {
    return this.auth.requestOtp(dto, ip ?? null);
  }

  @Public()
  @Audit('USER_REGISTERED', 'users')
  @Post('register')
  @ApiOperation({
    summary: 'Register a rider or a driver, with the code texted to the phone',
    description:
      'First POST /auth/otp with purpose SIGN_UP, then send the code as otp. A driver also needs licenceNo; ' +
      'the user and the driver profile are created in one transaction. A taken phone, email or licence ' +
      'number returns 409, and the code can be used again.',
  })
  @ApiBody({ type: RegisterDto, examples: REGISTER_EXAMPLES })
  register(@Body() dto: RegisterDto) {
    return this.auth.register(dto);
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Log in with phone and password',
    description:
      'Returns an access token (15 minutes; use it with the Authorize button) and a refresh token for ' +
      'POST /auth/refresh. After 5 wrong passwords in 15 minutes the phone waits (429). A driver can be ' +
      'logged in on one device: logging in logs the other devices out.',
  })
  login(@Body() dto: LoginDto, @Ip() ip: string, @Headers('user-agent') userAgent?: string) {
    return this.auth.login(dto, { ip: ip ?? null, userAgent: userAgent ?? null });
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Swap a refresh token for a new access and refresh token',
    description:
      'Each refresh token works once. Using one a second time logs that device out (someone else may have ' +
      'a copy), so a client must not send two refreshes at the same time.',
  })
  refresh(@Body() dto: RefreshDto, @Ip() ip: string) {
    return this.sessions.refresh(dto.refreshToken, ip ?? null);
  }

  @Audit('LOGGED_OUT', 'users')
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Log this device out', description: 'Its access and refresh tokens stop working.' })
  logout(@CurrentUser() user: AuthUser) {
    return this.sessions.logout(user);
  }

  /** Audited by AuthService (PASSWORD_RESET): the route is public, so only it knows the account. */
  @Public()
  @Post('password/reset')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Set a new password with the code texted to the phone',
    description: 'First POST /auth/otp with purpose PASSWORD_RESET. Every device of the account is logged out.',
  })
  resetPassword(@Body() dto: ResetPasswordDto, @Req() request: AuthenticatedRequest) {
    return this.auth.resetPassword(dto, { requestId: request.requestId, ip: request.ip });
  }
}
