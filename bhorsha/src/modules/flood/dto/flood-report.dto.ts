import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto.js';
import { FloodVote } from '../flood-report.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
/** Shown to other riders as typed: plain text, no markup. */
const PLAIN_TEXT = /^[^<>]*$/;

/** A position from the phone's GPS. Stored to 6 decimals (about 10 cm). */
class PositionDto {
  @ApiProperty({ example: 23.7808 })
  @IsNumber({}, { message: 'lat must be a number' })
  @IsLatitude()
  lat: number;

  @ApiProperty({ example: 90.4067 })
  @IsNumber({}, { message: 'lng must be a number' })
  @IsLongitude()
  lng: number;
}

/** POST /flood-reports: deep water where the reporter is now. */
export class CreateFloodReportDto extends PositionDto {
  @ApiPropertyOptional({ example: 'Shantinagar crossing, knee deep', description: 'Shown to riders and drivers nearby' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(PLAIN_TEXT, { message: 'note must be plain text (no < or >)' })
  note?: string;
}

/** POST /flood-reports/:id/votes: is the water still there? Sent with where the voter is now. */
export class VoteFloodReportDto extends PositionDto {
  @ApiProperty({ enum: FloodVote, example: FloodVote.CONFIRM })
  @IsEnum(FloodVote, { message: 'vote must be CONFIRM or DENY' })
  vote: FloodVote;
}

/** DELETE /flood-reports/:id: why the Admin removes it. */
export class RemoveFloodReportDto {
  @ApiProperty({ example: 'Photo shows a dry road; reporter confused the street' })
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

/** GET /flood-reports/nearby. */
export class NearbyFloodReportsQueryDto {
  @ApiProperty({ example: 23.7808 })
  @Type(() => Number)
  @IsNumber({}, { message: 'lat must be a number' })
  @IsLatitude()
  lat: number;

  @ApiProperty({ example: 90.4067 })
  @Type(() => Number)
  @IsNumber({}, { message: 'lng must be a number' })
  @IsLongitude()
  lng: number;

  @ApiPropertyOptional({ example: 3, default: 3, minimum: 0.1, maximum: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({}, { message: 'radius_km must be a number' })
  @Min(0.1)
  @Max(10)
  radius_km: number = 3;
}

/** GET /flood-reports (staff). */
export class FloodReportsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ type: Boolean, description: 'true: live now. false: expired or removed' })
  @IsOptional()
  @Transform(({ value }) => (value === 'true' || value === '1' ? true : value === 'false' || value === '0' ? false : value))
  @IsBoolean({ message: 'active must be true or false' })
  active?: boolean;
}
