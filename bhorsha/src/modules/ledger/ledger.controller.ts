import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { Role } from '../identity/entities/user.entity.js';
import { LedgerQueryDto } from './dto/ledger-query.dto.js';
import { LedgerReportsService } from './ledger-reports.service.js';

/** The books, for Admin and Support (read-only: only money events write the ledger). */
@ApiTags('Ledger')
@Roles(Role.ADMIN, Role.SUPPORT)
@Controller('ledger')
export class LedgerController {
  constructor(private readonly reports: LedgerReportsService) {}

  @Get('accounts')
  @ApiOperation({
    summary:
      'Platform account balances and the totals of user accounts (Admin / Support)',
    description:
      'Balances are signed in paisa terms converted to Tk: debit +, credit -. All balances together sum to 0.',
  })
  accounts() {
    return this.reports.accounts();
  }

  @Get('transfers')
  @ApiOperation({
    summary: 'Money events with their lines, newest first (Admin / Support)',
  })
  transfers(@Query() query: LedgerQueryDto) {
    return this.reports.transfers(query.cursor ?? null, query.limit);
  }

  @Get('check')
  @ApiOperation({
    summary: 'Check the books: every transfer must sum to zero (NFR-04)',
    description:
      'Lists any transfer whose lines do not sum to zero. An empty list means the books balance.',
  })
  check() {
    return this.reports.check();
  }
}
