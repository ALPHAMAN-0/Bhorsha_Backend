import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EmergencyContactDto } from './dto/emergency-contact.dto.js';

/** The person an SOS alerts (FR-ID-2). Kept out of the user entity, so it loads only when asked for. */
export interface EmergencyContact {
  name: string;
  phone: string;
  relation: string | null;
}

const COLUMNS = `emergency_contact_name AS name, emergency_contact_phone AS phone,
                 emergency_contact_relation AS relation`;

@Injectable()
export class EmergencyContactService {
  constructor(private readonly dataSource: DataSource) {}

  /** The user's emergency contact, or null when they saved none. */
  async get(userId: number): Promise<EmergencyContact | null> {
    const [row]: (EmergencyContact | { name: null })[] = await this.dataSource.query(
      `SELECT ${COLUMNS} FROM users WHERE id = $1`,
      [userId],
    );
    return row && row.name !== null ? (row as EmergencyContact) : null;
  }

  /** Saves (or replaces) the contact. It must be someone else's phone. */
  async set(userId: number, dto: EmergencyContactDto): Promise<EmergencyContact> {
    const [rows] = (await this.dataSource.query(
      `UPDATE users
          SET emergency_contact_name = $2, emergency_contact_phone = $3, emergency_contact_relation = $4
        WHERE id = $1 AND phone <> $3
       RETURNING ${COLUMNS}`,
      [userId, dto.name, dto.phone, dto.relation ?? null],
    )) as [EmergencyContact[], number];
    if (rows.length === 0) {
      throw new BadRequestException('Your emergency contact must be someone else: not your own phone');
    }
    return rows[0];
  }

  async remove(userId: number): Promise<{ removed: boolean }> {
    const [rows] = (await this.dataSource.query(
      `UPDATE users
          SET emergency_contact_name = NULL, emergency_contact_phone = NULL, emergency_contact_relation = NULL
        WHERE id = $1 AND emergency_contact_name IS NOT NULL
       RETURNING id`,
      [userId],
    )) as [unknown[], number];
    return { removed: rows.length > 0 };
  }
}
