import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/**
 * POST /cases/:id/evidence, sent as multipart/form-data with the file in the "file" field (see
 * ADD_EVIDENCE_BODY for Swagger; the file is not a DTO property, the ValidationPipe would refuse it).
 */
export class AddEvidenceDto {
  @ApiPropertyOptional({ example: 'The meter screen when the driver asked for Tk 300' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  caption?: string;
}

export const ADD_EVIDENCE_BODY = {
  schema: {
    type: 'object',
    required: ['file'],
    properties: {
      file: { type: 'string', format: 'binary', description: 'JPEG, PNG or PDF, at most 2 MB' },
      caption: { type: 'string', maxLength: 300, example: 'The meter screen when the driver asked for Tk 300' },
    },
  },
};
