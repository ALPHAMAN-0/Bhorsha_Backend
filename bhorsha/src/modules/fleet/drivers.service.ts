import { ForbiddenException, Injectable, Optional, UnprocessableEntityException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { paisaToTk } from '../../common/money.js';
import { assertNotSuspended } from '../../common/suspension.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { gpsRejection } from '../realtime/gps-filter.js';
import { LocationService } from '../realtime/location.service.js';
import { Repository } from 'typeorm';
import { UpdateLocationDto } from './dto/update-location.dto.js';
import { UpdateStatusDto } from './dto/update-status.dto.js';
import {
  DriverAvailability,
  DriverProfile,
  DriverVerification,
} from './entities/driver-profile.entity.js';
import { HeadingHomeEnd } from './heading-home.js';
import { HeadingHomeService } from './heading-home.service.js';

@Injectable()
export class DriversService {
  constructor(
    @InjectRepository(DriverProfile)
    private readonly drivers: Repository<DriverProfile>,
    private readonly ledger: LedgerService,
    private readonly locations: LocationService,
    @Optional() private readonly headingHome?: HeadingHomeService,
  ) {}

  async findMe(userId: number): Promise<DriverProfile> {
    const profile = await this.drivers.findOne({
      where: { userId },
      relations: { user: true },
    });
    if (!profile) {
      throw new ForbiddenException('Only drivers have a driver profile');
    }
    return profile;
  }

  async updateStatus(
    userId: number,
    dto: UpdateStatusDto,
  ): Promise<DriverProfile> {
    const profile = await this.findMe(userId);
    const goingOnline = dto.status === DriverAvailability.ONLINE;
    if (goingOnline && profile.verification !== DriverVerification.VERIFIED) {
      throw new ForbiddenException('Only a verified driver can go online');
    }
    if (goingOnline) {
      assertNotSuspended(profile.user);
      // README §14: above the dues limit, settle through bKash before going online.
      const position = await this.ledger.driverPosition(userId);
      if (!position.canGoOnline) {
        throw new ForbiddenException(
          `You owe Tk ${paisaToTk(-position.netPaisa)}, above the limit of Tk ${paisaToTk(position.duesLimitPaisa)}: ` +
            'settle your dues (POST /drivers/me/dues/settle) to go online',
        );
      }
    }
    await this.drivers.update({ userId }, { status: dto.status });
    if (!goingOnline) {
      void this.locations.driverOffline(userId); // out of the live GEO sets at once
      await this.headingHome?.end(userId, HeadingHomeEnd.WENT_OFFLINE); // R8: a use ends with the shift
    }
    return { ...profile, status: dto.status };
  }

  async updateLocation(
    userId: number,
    dto: UpdateLocationDto,
  ): Promise<DriverProfile> {
    const profile = await this.findMe(userId);
    // README §10: bad accuracy, mock locations and impossible speeds are refused, nothing is saved.
    const rejection = gpsRejection(
      dto,
      profile.lastLat !== null && profile.lastLng !== null && profile.lastLocationAt
        ? { lat: profile.lastLat, lng: profile.lastLng, at: profile.lastLocationAt }
        : null,
    );
    if (rejection) {
      throw new UnprocessableEntityException(rejection);
    }
    const location = {
      lastLat: dto.lat,
      lastLng: dto.lng,
      lastLocationAt: new Date(),
    };
    await this.drivers.update({ userId }, location);
    // After the write: the live store, the ride rooms and ops. Never throws.
    void this.locations.record({
      driverId: userId,
      status: profile.status,
      lat: dto.lat,
      lng: dto.lng,
      accuracyM: dto.accuracyM,
      at: location.lastLocationAt,
    });
    return { ...profile, ...location };
  }
}
