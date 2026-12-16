import { Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post } from '@nestjs/common';
import { ApiConflictResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Audit } from '../../common/decorators/audit.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Idempotent } from '../../common/decorators/idempotency-key.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import { SharePromptsService } from './share-prompts.service.js';

/** R9 (FR-SH-4): the driver asks a solo rider to share; the rider answers within 60 s. */
@ApiTags('Share a solo ride')
@Controller()
export class SharePromptsController {
  constructor(private readonly prompts: SharePromptsService) {}

  @Roles(Role.DRIVER)
  @Idempotent()
  @Audit('SHARE_PROMPT_SENT', 'share_prompts')
  @Post('rides/:id/share-prompt')
  @ApiOperation({
    summary: 'Ask my solo rider to open the ride for sharing (driver)',
    description:
      'Only on my running solo CAR or CNG ride, once per ride, and only when the shared fare is lower. The rider ' +
      'sees the shared fare and has 60 s; no answer counts as no.',
  })
  @ApiConflictResponse({ description: 'Not running, already shared, already asked, or sharing would not lower the fare' })
  ask(@CurrentUser() driver: AuthUser, @Param('id', ParseIntPipe) rideId: number) {
    return this.prompts.ask(driver, rideId);
  }

  @Roles(Role.DRIVER, Role.RIDER)
  @Get('rides/:id/share-prompt')
  @ApiOperation({
    summary: "The ride's share question, for its driver and rider",
    description: 'status PENDING (with seconds_left), ACCEPTED, DECLINED or EXPIRED; 404 when nobody asked.',
  })
  forRide(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) rideId: number) {
    return this.prompts.forRide(user, rideId);
  }

  @Roles(Role.RIDER)
  @Idempotent()
  @Audit('SHARE_PROMPT_ACCEPTED', 'share_prompts')
  @Post('share-prompts/:id/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Yes: open my ride for sharing (rider)',
    description: 'My fare drops to the shared fare at once, and the free seats can take co-riders.',
  })
  accept(@CurrentUser() rider: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.prompts.accept(rider, id);
  }

  @Roles(Role.RIDER)
  @Audit('SHARE_PROMPT_DECLINED', 'share_prompts')
  @Post('share-prompts/:id/decline')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'No thanks (rider)', description: 'Nothing changes and nothing counts against me.' })
  decline(@CurrentUser() rider: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.prompts.decline(rider, id);
  }
}
