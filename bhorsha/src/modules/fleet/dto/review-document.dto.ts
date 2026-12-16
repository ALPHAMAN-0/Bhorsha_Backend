import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsString, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { DocumentDecision } from '../driver-document.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** PATCH /driver-documents/:id: the Admin approves or rejects a PENDING document. */
export class ReviewDocumentDto {
  @ApiProperty({ enum: DocumentDecision, example: DocumentDecision.REJECTED })
  @IsEnum(DocumentDecision, { message: 'decision must be APPROVED or REJECTED' })
  decision: DocumentDecision;

  @ApiPropertyOptional({
    example: 'The photo is blurry: upload a clear one',
    description: 'Required when rejecting: the driver sees it in the app',
  })
  @Transform(trim)
  @ValidateIf((dto: ReviewDocumentDto) => dto.decision === DocumentDecision.REJECTED || dto.note !== undefined)
  @IsString({ message: 'note is required when rejecting a document' })
  @MinLength(3, { message: 'note is required when rejecting a document' })
  @MaxLength(300)
  note?: string;
}
