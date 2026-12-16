import { Body, Controller, Get, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiConflictResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { RateLimiter } from '../../common/rate-limit/rate-limiter.js';
import { Role } from '../identity/entities/user.entity.js';
import { ChatQueryDto, SendMessageDto } from './dto/chat.dto.js';
import { RideChatService } from './ride-chat.service.js';

const MESSAGES_PER_MINUTE = 20;
const MINUTE_MS = 60_000;

/** R14 (FR-TR-4): chat between a rider and the ride's driver, phone numbers hidden (ADR-012). */
@ApiTags('Ride chat')
@Controller('rides/:id/chat')
export class RideChatController {
  constructor(
    private readonly chat: RideChatService,
    private readonly limiter: RateLimiter,
  ) {}

  @Roles(Role.RIDER, Role.DRIVER)
  @Post()
  @ApiOperation({
    summary: 'Write in the ride chat (rider or driver)',
    description:
      'A rider writes to the driver; the driver writes to one rider (rider_id). Only while the ride is under way ' +
      'and the seat is live. Phone numbers and email addresses are replaced with [number hidden] / [email hidden] ' +
      'before the message is kept. The other side gets `chat:message` on their socket.',
  })
  @ApiConflictResponse({ description: 'The ride is over for this rider: the chat is read-only' })
  send(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) rideId: number, @Body() dto: SendMessageDto) {
    this.limiter.enforce(`chat:${user.id}`, MESSAGES_PER_MINUTE, MINUTE_MS, 'At most 20 messages a minute: slow down');
    return this.chat.send(user, rideId, dto.text, dto.rider_id);
  }

  @Roles(Role.RIDER, Role.DRIVER, Role.SUPPORT, Role.ADMIN)
  @Get()
  @ApiOperation({
    summary: 'Read a ride chat thread',
    description: 'A rider reads their own; the driver and staff name the rider (rider_id). Oldest first, 100 at most.',
  })
  list(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) rideId: number, @Query() query: ChatQueryDto) {
    return this.chat.list(user, rideId, query.rider_id, query.after_id ?? 0);
  }
}
