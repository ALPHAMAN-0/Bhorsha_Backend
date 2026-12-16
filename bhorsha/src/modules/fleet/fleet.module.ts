import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../audit/audit.module.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { DriverDocumentReviewController, DriverDocumentsController } from './driver-documents.controller.js';
import { DriverDocumentsService } from './driver-documents.service.js';
import { DriverHeartbeatService } from './driver-heartbeat.service.js';
import { HeadingHomeController } from './heading-home.controller.js';
import { HeadingHomeService } from './heading-home.service.js';
import { DriversController } from './drivers.controller.js';
import { DriversService } from './drivers.service.js';
import { DriverProfile } from './entities/driver-profile.entity.js';
import { Vehicle } from './entities/vehicle.entity.js';
import { VehiclesController } from './vehicles.controller.js';
import { VehiclesService } from './vehicles.service.js';

/**
 * Owns driver_profiles, vehicles, driver_documents (R6) and heading_home_sessions (R8): the driver's
 * profile, status, location, vehicles, papers and the "heading home" filter.
 * DriverHeartbeatService sets drivers offline when their location stops arriving.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([DriverProfile, Vehicle]),
    AuditModule, // the audit row for each automatic offline
    LedgerModule, // a driver above the dues limit can't go online
  ],
  // Inside DriverDocumentsController, GET me/documents is declared before GET :id/documents, so 'me' is never read as an id.
  controllers: [
    VehiclesController,
    DriversController,
    HeadingHomeController,
    DriverDocumentsController,
    DriverDocumentReviewController,
  ],
  providers: [VehiclesService, DriversService, DriverHeartbeatService, DriverDocumentsService, HeadingHomeService],
  // Trips and sharing check the driver through DriversService; trips reads vehicle types through VehiclesService.
  // Dispatch and the open-ride list ask HeadingHomeService where a driver is heading (R8).
  exports: [DriversService, VehiclesService, HeadingHomeService],
})
export class FleetModule {}
