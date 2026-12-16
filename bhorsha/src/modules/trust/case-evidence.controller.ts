import { Body, Controller, Get, Param, ParseIntPipe, Post, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Audit } from '../../common/decorators/audit.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { MAX_UPLOAD_BYTES, type UploadedFileLike } from '../../common/files/stored-file.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import type { AuthRequest } from '../../common/guards/support-auth.js';
import { sendFile } from '../../common/http/send-file.js';
import { RateLimiter } from '../../common/rate-limit/rate-limiter.js';
import { CaseEvidenceService } from './case-evidence.service.js';
import { ADD_EVIDENCE_BODY, AddEvidenceDto } from './dto/add-evidence.dto.js';

const UPLOADS_PER_HOUR = 20;

/** Complaint evidence and the evidence pack (R12, FR-TS-1/2). */
@ApiTags('Support Domain')
@Controller('cases')
export class CaseEvidenceController {
  constructor(
    private readonly evidence: CaseEvidenceService,
    private readonly limiter: RateLimiter,
  ) {}

  @Audit('CASE_EVIDENCE_ADDED', 'case_evidence')
  @Post(':id/evidence')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody(ADD_EVIDENCE_BODY)
  @ApiOperation({
    summary: 'Attach a photo or document to a case (its reporter, or Support / Admin)',
    description:
      'JPEG, PNG or PDF up to 2 MB, checked by its content, with an optional caption. Only while the case is OPEN or ' +
      'UNDER_REVIEW (409 after), at most 10 files a case. Evidence cannot be changed or deleted; its SHA-256 is kept.',
  })
  add(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AddEvidenceDto,
    @UploadedFile() file: UploadedFileLike | undefined,
  ) {
    this.limiter.enforce(`case-evidence:${user.id}`, UPLOADS_PER_HOUR, 3_600_000, 'At most 20 uploads an hour: try again later');
    return this.evidence.add(user, id, dto, file);
  }

  @Get(':id/evidence')
  @ApiOperation({ summary: "A case's evidence, oldest first (its reporter, or Support / Admin)" })
  list(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.evidence.list(user, id);
  }

  @Get(':id/evidence/:evidenceId/file')
  @ApiProduces('image/jpeg', 'image/png', 'application/pdf')
  @ApiOperation({ summary: 'Download one evidence file (its reporter, or Support / Admin)' })
  async download(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Param('evidenceId', ParseIntPipe) evidenceId: number,
    @Res() res: Response,
  ) {
    sendFile(res, await this.evidence.file(user, id, evidenceId));
  }

  @Get(':id/evidence-pack')
  @ApiProduces('application/pdf')
  @ApiOperation({
    summary: 'Export the case as one PDF (Support / Admin)',
    description:
      'The case, the parties, the ride and its passengers, strikes from the case, the audit history and every ' +
      'evidence file with its SHA-256 (pictures drawn in). Each export is written to the audit log, with the ' +
      "PDF's own SHA-256, before the file is sent.",
  })
  async pack(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Req() req: AuthRequest,
    @Res() res: Response,
  ) {
    sendFile(res, await this.evidence.pack(user, id, { userId: user.id, requestId: req.requestId, ip: req.ip }));
  }
}
