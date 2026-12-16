import { Body, Controller, Delete, Get, Post } from '@nestjs/common';
import { ApiConflictResponse, ApiOperation } from '@nestjs/swagger';
import { ApiDriverDomain } from '../../common/decorators/api-driver-domain.decorator.js';
import { Audit } from '../../common/decorators/audit.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import { StartHeadingHomeDto } from './dto/start-heading-home.dto.js';
import { HeadingHomeService } from './heading-home.service.js';

/** R8 (FR-DR-4): the "heading home" filter. */
@ApiDriverDomain()
@Roles(Role.DRIVER)
@Controller('drivers/me/heading-home')
export class HeadingHomeController {
  constructor(private readonly headingHome: HeadingHomeService) {}

  @Get()
  @ApiOperation({ summary: 'Is heading home on, and how many uses are left today' })
  status(@CurrentUser() user: AuthUser) {
    return this.headingHome.status(user.id);
  }

  @Audit('HEADING_HOME_STARTED', 'heading_home_sessions')
  @Post()
  @ApiOperation({
    summary: 'Turn heading home on',
    description:
      'Until it ends, dispatch offers me only rides that take me towards this place: the drop-off is within 1 km of ' +
      'it, or the trip brings me at least 1 km closer and at least half of the trip is progress towards it. ' +
      'Twice a day (Dhaka time); each use turns itself off after 2 hours, or when I turn it off or go offline.',
  })
  @ApiConflictResponse({ description: 'Already on, or both uses of today are spent' })
  start(@CurrentUser() user: AuthUser, @Body() dto: StartHeadingHomeDto) {
    return this.headingHome.start(user.id, dto);
  }

  @Audit('HEADING_HOME_STOPPED', 'heading_home_sessions')
  @Delete()
  @ApiOperation({ summary: 'Turn heading home off (a use that was started still counts)' })
  stop(@CurrentUser() user: AuthUser) {
    return this.headingHome.stop(user.id);
  }
}
