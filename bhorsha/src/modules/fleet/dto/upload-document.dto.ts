import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, Min } from 'class-validator';
import { DriverDocumentType } from '../driver-document.js';

/**
 * POST /drivers/me/documents, sent as multipart/form-data with the file in the "file" field.
 * Vehicle papers need vehicle_id (one of the driver's own vehicles); the licence and NID must not
 * have one. The service checks that pairing and the file itself.
 */
export class UploadDocumentDto {
  @ApiProperty({ enum: DriverDocumentType, example: DriverDocumentType.DRIVING_LICENCE })
  @IsEnum(DriverDocumentType, {
    message: `type must be one of ${Object.values(DriverDocumentType).join(', ')}`,
  })
  type: DriverDocumentType;

  @ApiPropertyOptional({ example: 3, description: 'Required for VEHICLE_REGISTRATION, FITNESS_CERTIFICATE and TAX_TOKEN' })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'vehicle_id must be a whole number' })
  @Min(1)
  vehicle_id?: number;

  @ApiProperty({ type: 'string', format: 'binary', description: 'JPEG, PNG or PDF, at most 2 MB' })
  file?: unknown;
}
