import { Body, Controller, Param, ParseIntPipe, Post } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { RidesService } from '../trips/rides.service.js';
import { SOS_EXAMPLES, SosLocationDto, TriggerSosDto } from './dto/trigger-sos.dto.js';
import { SafetyService } from './safety.service.js';
import { Audit } from '../../common/decorators/audit.decorator.js';

/** SOS alerts. For an alert about a ride, trips checks that the sender is on it. */
@ApiTags('Rider Domain')
@Controller()
export class SafetyController {
  constructor(
    private readonly ridesService: RidesService,
    private readonly safetyService: SafetyService,
  ) {}

  @Audit('SOS_SENT', 'rides')
  @Post('rides/:id/sos')
  @ApiOperation({
    summary: 'Send an SOS for a ride you are on (ops, the safety inbox and your emergency contact)',
    description:
      'Ops sees it live (sos:alert); the safety inbox gets an email; your emergency contact gets an SMS with a ' +
      'live-tracking link (valid 2 hours). The answer has the link, how the SMS went and the 999 shortcut. ' +
      '404 if the ride does not exist, 403 if you are not its driver or one of its riders, ' +
      '503 if neither the email nor the SMS could be sent.',
  })
  @ApiHeader({ name: 'x-user-id', description: 'Passenger User ID', required: false, example: '3' })
  async triggerRideSos(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SosLocationDto,
  ) {
    const ride = await this.ridesService.findOne(user, id);
    return this.safetyService.triggerSos(user.id, ride, dto.lat, dto.lng);
  }

  @Audit('SOS_SENT', 'users')
  @Post('sos')
  @ApiOperation({
    summary: 'Send an SOS, with or without a ride (ops, the safety inbox and your emergency contact)',
    description:
      'ride_id is optional. When given, it must be a ride you are on (404 / 403 otherwise). ' +
      'Same alerts as POST /rides/:id/sos. 503 if neither the email nor the SMS could be sent.',
  })
  @ApiBody({ type: TriggerSosDto, examples: SOS_EXAMPLES })
  @ApiHeader({ name: 'x-user-id', description: 'Passenger User ID', required: false, example: '3' })
  async triggerGeneralSos(@CurrentUser() user: AuthUser, @Body() dto: TriggerSosDto) {
    const ride = dto.ride_id ? await this.ridesService.findOne(user, dto.ride_id) : null;
    return this.safetyService.triggerSos(user.id, ride, dto.lat, dto.lng);
  }
}
