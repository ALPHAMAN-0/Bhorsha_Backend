import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiConflictResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsIn, ValidateIf } from 'class-validator';
import { Audit } from '../../common/decorators/audit.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import { type Gender, GENDERS, WomenOnlyService } from './women-only.service.js';

/** PUT /users/me/gender (R16). */
export class SetGenderDto {
  @ApiProperty({ enum: GENDERS, nullable: true, example: 'FEMALE', description: 'null clears it' })
  @ValidateIf((_dto, value) => value !== null)
  @IsIn(GENDERS, { message: `gender must be one of ${GENDERS.join(', ')} or null` })
  gender: Gender | null;
}

/** R16 (FR-SH-9): the rider's self-declared gender, asked only for women-only sharing. */
@ApiTags('Rider Domain')
@Controller('users/me/gender')
export class WomenOnlyController {
  constructor(private readonly womenOnly: WomenOnlyService) {}

  @Get()
  @ApiOperation({ summary: 'Your gender as you gave it, and whether you can choose women-only sharing' })
  get(@CurrentUser() user: AuthUser) {
    return this.womenOnly.view(user);
  }

  @Roles(Role.RIDER)
  @Audit('GENDER_SET', 'users')
  @Put()
  @ApiOperation({
    summary: 'Say your gender, for women-only sharing',
    description:
      'Optional and self-declared; used only to let women book (and join) women-only shared rides, and never ' +
      'shown to other users. 400 while women-only sharing is switched off.',
  })
  @ApiConflictResponse({ description: 'You are on a women-only ride: change it after the ride' })
  set(@CurrentUser() user: AuthUser, @Body() dto: SetGenderDto) {
    return this.womenOnly.setGender(user, dto.gender ?? null);
  }
}
