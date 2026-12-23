import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Audit } from '../../common/decorators/audit.decorator.js';
import { CurrentUserId } from '../../common/decorators/current-user-id.decorator.js';
import { EmergencyContactDto } from './dto/emergency-contact.dto.js';
import { EmergencyContactService } from './emergency-contact.service.js';

/**
 * The logged-in user's emergency contact: the person an SOS alerts (FR-ID-2, FR-TR-5). The audit log
 * says who saved or removed one and when, never the contact itself: it is someone else's name and phone.
 */
@ApiTags('Users')
@Controller('users/me/emergency-contact')
export class EmergencyContactController {
  constructor(private readonly contacts: EmergencyContactService) {}

  @Get()
  @ApiOperation({ summary: 'Your emergency contact (null when none is saved)' })
  get(@CurrentUserId() userId: number) {
    return this.contacts.get(userId);
  }

  @Audit('EMERGENCY_CONTACT_SAVED', 'users', { hideValues: true })
  @Put()
  @ApiOperation({
    summary: 'Save your emergency contact',
    description: 'Replaces the one saved before. It must be someone else: your own phone is 400.',
  })
  set(@CurrentUserId() userId: number, @Body() dto: EmergencyContactDto) {
    return this.contacts.set(userId, dto);
  }

  @Audit('EMERGENCY_CONTACT_REMOVED', 'users')
  @Delete()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove your emergency contact' })
  remove(@CurrentUserId() userId: number) {
    return this.contacts.remove(userId);
  }
}
