import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length, Matches } from 'class-validator';
import { OTP_MESSAGE, OTP_PATTERN, PASSWORD_MAX, PASSWORD_MIN, PHONE_MESSAGE, PHONE_PATTERN } from './user-fields.js';

/** Body of POST /auth/password/reset. */
export class ResetPasswordDto {
  @ApiProperty({ example: '+8801712345678' })
  @Matches(PHONE_PATTERN, { message: PHONE_MESSAGE })
  phone: string;

  @ApiProperty({ example: '123456', description: 'The 6-digit code POST /auth/otp texted (purpose PASSWORD_RESET)' })
  @Matches(OTP_PATTERN, { message: OTP_MESSAGE })
  otp: string;

  @ApiProperty({ example: 'N3wStr0ngPass!', minLength: PASSWORD_MIN, maxLength: PASSWORD_MAX })
  @IsString()
  @Length(PASSWORD_MIN, PASSWORD_MAX)
  newPassword: string;
}
