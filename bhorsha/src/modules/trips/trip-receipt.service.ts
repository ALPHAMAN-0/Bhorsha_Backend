import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { NotifyService } from '../notify/notify.service.js';
import { receiptEmail, type TripReceipt } from './trip-receipt.js';

const RECEIPT_SQL = `
SELECT p.ride_id           AS "rideId",
       rider.full_name     AS "riderName",
       rider.email         AS "riderEmail",
       driver.full_name    AS "driverName",
       r.vehicle_type      AS "vehicleType",
       v.reg_no            AS "regNo",
       r.is_shared         AS "isShared",
       p.seats,
       p.distance_m        AS "distanceM",
       p.locked_fare_paisa AS "farePaisa",
       p.picked_up_at      AS "pickedUpAt",
       p.dropped_at        AS "droppedAt"
  FROM ride_passengers p
  JOIN rides r          ON r.id = p.ride_id
  JOIN users rider      ON rider.id = p.rider_id
  LEFT JOIN users driver ON driver.id = r.driver_id
  LEFT JOIN vehicles v  ON v.id = r.vehicle_id
 WHERE p.id = $1 AND p.status = 'DROPPED'`;

/**
 * Emails the rider a receipt after a drop-off: the fare and the trip details.
 * It runs after the drop-off is saved and never throws, so a failed email can
 * never undo or block the drop-off. Riders without an email get no receipt.
 */
@Injectable()
export class TripReceiptService {
  private readonly logger = new Logger(TripReceiptService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly notifyService: NotifyService,
  ) {}

  /** Returns true when the mail server accepted the receipt. */
  async send(passengerId: number): Promise<boolean> {
    try {
      const rows: TripReceipt[] = await this.dataSource.query(RECEIPT_SQL, [
        passengerId,
      ]);
      const receipt = rows[0];
      if (!receipt) {
        this.logger.warn(`No drop-off found for passenger #${passengerId}`);
        return false;
      }
      if (!receipt.riderEmail) {
        this.logger.log(
          `No receipt for passenger #${passengerId}: the rider has no email`,
        );
        return false;
      }
      const sent = await this.notifyService.sendEmail({
        to: receipt.riderEmail,
        fromName: 'Bhorsha Receipts',
        ...receiptEmail(receipt),
      });
      if (!sent) {
        this.logger.warn(
          `The receipt for passenger #${passengerId} was not delivered`,
        );
      }
      return sent;
    } catch (error) {
      this.logger.error(
        `Could not send the receipt for passenger #${passengerId}: ${(error as Error).message}`,
      );
      return false;
    }
  }
}
