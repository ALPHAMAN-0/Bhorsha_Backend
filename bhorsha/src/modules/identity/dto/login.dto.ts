import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { PASSWORD_MAX, PHONE_MESSAGE, PHONE_PATTERN, trim } from './user-fields.js';

export class LoginDto {
  @ApiProperty({ example: '+8801712345678' })
  @Matches(PHONE_PATTERN, { message: PHONE_MESSAGE })
  phone: string;

  @ApiProperty({ example: 'Str0ngPass!' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(PASSWORD_MAX)
  password: string;

  @ApiPropertyOptional({
    example: 'android-7f3c2a',
    maxLength: 100,
    description: "The app's id for this device: shown in the user's sessions",
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  deviceId?: string;

  @ApiPropertyOptional({ example: 'Samsung Galaxy A15', maxLength: 100 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  deviceName?: string;
}
