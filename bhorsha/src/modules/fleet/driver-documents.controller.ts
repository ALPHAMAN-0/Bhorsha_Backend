import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ApiDriverDomain } from '../../common/decorators/api-driver-domain.decorator.js';
import { Audit } from '../../common/decorators/audit.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { ApiPagination } from '../../common/dto/page.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { sendFile } from '../../common/http/send-file.js';
import { RateLimiter } from '../../common/rate-limit/rate-limiter.js';
import { Role } from '../identity/entities/user.entity.js';
import { MAX_DOCUMENT_BYTES } from './driver-document.js';
import { DriverDocumentsService, type UploadedFileLike } from './driver-documents.service.js';
import { ListDocumentsQueryDto } from './dto/list-documents-query.dto.js';
import { ReviewDocumentDto } from './dto/review-document.dto.js';
import { UPLOAD_DOCUMENT_BODY, UploadDocumentDto } from './dto/upload-document.dto.js';

const UPLOADS_PER_HOUR = 20;

/** The driver's side of R6 (FR-DR-1): upload papers and see what the Admin decided. */
@ApiDriverDomain()
@Controller('drivers')
export class DriverDocumentsController {
  constructor(
    private readonly documents: DriverDocumentsService,
    private readonly limiter: RateLimiter,
  ) {}

  @Roles(Role.DRIVER)
  @Get('me/documents')
  @ApiOperation({
    summary: 'My documents and what is still missing',
    description:
      'The checklist has the licence and NID plus registration, fitness certificate and tax token for each of my ' +
      'vehicles, each MISSING, PENDING, APPROVED or REJECTED (with the reason). Only a verified driver can go online.',
  })
  listMine(@CurrentUser() user: AuthUser) {
    return this.documents.listMine(user.id);
  }

  @Roles(Role.DRIVER)
  @Audit('DRIVER_DOCUMENT_UPLOADED', 'driver_documents')
  @Post('me/documents')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody(UPLOAD_DOCUMENT_BODY)
  @ApiOperation({
    summary: 'Upload a document (licence, NID or vehicle paper)',
    description:
      'JPEG, PNG or PDF up to 2 MB, checked by its content. A new upload replaces my PENDING copy of the same paper; ' +
      'an approved copy stays valid until the Admin approves the new one. At most 20 uploads an hour.',
  })
  upload(
    @CurrentUser() user: AuthUser,
    @Body() dto: UploadDocumentDto,
    @UploadedFile() file: UploadedFileLike | undefined,
  ) {
    this.limiter.enforce(`document-upload:${user.id}`, UPLOADS_PER_HOUR, 3_600_000, 'At most 20 uploads an hour: try again later');
    return this.documents.upload(user.id, dto, file);
  }

  @Roles(Role.ADMIN, Role.SUPPORT)
  @Get(':id/documents')
  @ApiOperation({
    summary: "A driver's documents, old uploads too (Admin / Support)",
    description:
      'What the Admin checks before PATCH /drivers/:id/verify. vehicles has the type and registration number of ' +
      'each vehicle, to compare with its papers.',
  })
  listForDriver(@Param('id', ParseIntPipe) driverId: number) {
    return this.documents.listForDriver(driverId);
  }
}

/** The Admin's side of R6: the review queue, the files and the decision. */
@ApiTags('Driver documents')
@Controller('driver-documents')
export class DriverDocumentReviewController {
  constructor(private readonly documents: DriverDocumentsService) {}

  @Roles(Role.ADMIN, Role.SUPPORT)
  @Get()
  @ApiPagination()
  @ApiOperation({ summary: 'Documents waiting for review, oldest first (Admin / Support)', description: 'status defaults to PENDING.' })
  list(@Query() query: ListDocumentsQueryDto) {
    return this.documents.list(query);
  }

  @Roles(Role.DRIVER, Role.ADMIN, Role.SUPPORT)
  @Get(':id/file')
  @ApiProduces('image/jpeg', 'image/png', 'application/pdf')
  @ApiOperation({
    summary: 'Download the file of a document',
    description: "A driver can download only their own documents (anyone else's is 404); Admin and Support any.",
  })
  async file(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Res() res: Response) {
    sendFile(res, await this.documents.fileOf(user, id));
  }

  @Roles(Role.ADMIN)
  @Audit('DRIVER_DOCUMENT_REVIEWED', 'driver_documents')
  @Patch(':id')
  @ApiOperation({
    summary: 'Approve or reject a PENDING document (Admin)',
    description: 'A rejection needs a note, which the driver sees. Approving replaces the older approved copy.',
  })
  review(@CurrentUser() actor: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: ReviewDocumentDto) {
    return this.documents.review(actor, id, dto);
  }
}
