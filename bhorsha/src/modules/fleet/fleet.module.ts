import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../audit/audit.module.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { DriverDocumentReviewController, DriverDocumentsController } from './driver-documents.controller.js';
import { DriverDocumentsService } from './driver-documents.service.js';
import { DriverHeartbeatService } from './driver-heartbeat.service.js';
import { DriversController } from './drivers.controller.js';
import { DriversService } from './drivers.service.js';
import { DriverProfile } from './entities/driver-profile.entity.js';
import { Vehicle } from './entities/vehicle.entity.js';
import { VehiclesController } from './vehicles.controller.js';
import { VehiclesService } from './vehicles.service.js';

/**
 * Owns driver_profiles and vehicles: the driver's profile, status, location and vehicles.
 * DriverHeartbeatService sets drivers offline when their location stops arriving.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([DriverProfile, Vehicle]),
    AuditModule, // the audit row for each automatic offline
    LedgerModule, // a driver above the dues limit can't go online
  ],
  // DriverDocumentsController comes before any other 'drivers/:id' route so 'me/documents' is never read as an id.
  controllers: [VehiclesController, DriversController, DriverDocumentsController, DriverDocumentReviewController],
  providers: [VehiclesService, DriversService, DriverHeartbeatService, DriverDocumentsService],
  // Trips and sharing check the driver through DriversService; trips reads vehicle types through VehiclesService.
  exports: [DriversService, VehiclesService],
})
export class FleetModule {}
