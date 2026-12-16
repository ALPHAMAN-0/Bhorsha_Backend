import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto.js';
import { DriverDocumentStatus } from '../driver-document.js';

/** GET /driver-documents: the Admin's review queue. */
export class ListDocumentsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: DriverDocumentStatus, default: DriverDocumentStatus.PENDING })
  @IsOptional()
  @IsEnum(DriverDocumentStatus, { message: 'status must be PENDING, APPROVED, REJECTED or SUPERSEDED' })
  status?: DriverDocumentStatus;
}
