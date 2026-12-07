import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, Length, Matches } from 'class-validator';
import { PHONE_MESSAGE, PHONE_PATTERN, trim } from './user-fields.js';

/** Body of PUT /users/me/emergency-contact: the person an SOS alerts (FR-ID-2). */
export class EmergencyContactDto {
  @ApiProperty({ example: 'Ayesha Rahman', minLength: 2, maxLength: 100 })
  @Transform(trim)
  @IsString()
  @Length(2, 100)
  name: string;

  @ApiProperty({ example: '+8801812345678', description: 'Someone else: not your own phone' })
  @Matches(PHONE_PATTERN, { message: PHONE_MESSAGE })
  phone: string;

  @ApiPropertyOptional({ example: 'Sister', maxLength: 40 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 40)
  relation?: string;
}
