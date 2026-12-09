import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, Matches } from 'class-validator';
import { OtpPurpose } from '../otp.service.js';
import { PHONE_MESSAGE, PHONE_PATTERN } from './user-fields.js';

/** Body of POST /auth/otp. */
export class RequestOtpDto {
  @ApiProperty({ example: '+8801712345678' })
  @Matches(PHONE_PATTERN, { message: PHONE_MESSAGE })
  phone: string;

  @ApiProperty({ enum: OtpPurpose, example: OtpPurpose.SIGN_UP, description: 'SIGN_UP or PASSWORD_RESET' })
  @IsEnum(OtpPurpose, { message: 'purpose must be SIGN_UP or PASSWORD_RESET' })
  purpose: OtpPurpose;
}
