import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { ApiPagination } from '../../common/dto/page.js';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import { UserIdParamDto } from './dto/user-id-param.dto.js';
import { SuspensionsService } from './suspensions.service.js';

@ApiTags('Support Domain')
@Controller('users')
export class SuspensionsController {
  constructor(private readonly suspensions: SuspensionsService) {}

  @Get('me/suspensions')
  @ApiPagination()
  @ApiOperation({
    summary: 'Your own suspensions, newest first',
    description: '3 counted strikes suspend you for 7 days. active is true while one is running.',
  })
  mine(@CurrentUser() user: AuthUser, @Query() q: PaginationQueryDto) {
    return this.suspensions.listFor(user.id, q.page, q.limit);
  }

  @Roles(Role.ADMIN, Role.SUPPORT)
  @Get(':id/suspensions')
  @ApiPagination()
  @ApiOperation({ summary: "A user's suspensions, newest first (Support / Admin)" })
  of(@Param() p: UserIdParamDto, @Query() q: PaginationQueryDto) {
    return this.suspensions.listFor(p.id, q.page, q.limit);
  }
}
