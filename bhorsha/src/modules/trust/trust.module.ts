import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../audit/audit.module.js';
import { NotifyModule } from '../notify/notify.module.js';
import { SupportCase } from './entities/support-case.entity.js';
import { Strike } from './entities/strike.entity.js';
import { Appeal } from './entities/appeal.entity.js';
import { CaseEvidenceController } from './case-evidence.controller.js';
import { CaseEvidenceService } from './case-evidence.service.js';
import { CasesController } from './cases.controller.js';
import { CasesService } from './cases.service.js';
import { StrikesController } from './strikes.controller.js';
import { StrikesService } from './strikes.service.js';
import { AppealsController } from './appeals.controller.js';
import { AppealsService } from './appeals.service.js';
import { SuspensionsController } from './suspensions.controller.js';
import { SuspensionsService } from './suspensions.service.js';
@Module({
 imports: [TypeOrmModule.forFeature([SupportCase, Strike, Appeal]), AuditModule, NotifyModule],
 controllers: [CasesController, CaseEvidenceController, StrikesController, AppealsController, SuspensionsController],
 providers: [CasesService, CaseEvidenceService, StrikesService, AppealsService, SuspensionsService],
})
export class TrustModule {}
