import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';
import { MAX_MESSAGE_LENGTH } from '../chat-text.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** POST /rides/:id/chat (R14). */
export class SendMessageDto {
  @ApiProperty({ example: 'I am at the main gate', maxLength: MAX_MESSAGE_LENGTH })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_MESSAGE_LENGTH)
  text: string;

  @ApiPropertyOptional({ example: 30, description: 'Driver only: which rider of the ride to write to' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  rider_id?: number;
}

/** GET /rides/:id/chat (R14). */
export class ChatQueryDto {
  @ApiPropertyOptional({ example: 30, description: 'Driver and staff: whose thread to read' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  rider_id?: number;

  @ApiPropertyOptional({ example: 120, description: 'Only messages after this one (for polling)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  after_id?: number;
}
