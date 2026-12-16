import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/guards/auth-user.js';
import type { Tx } from '../../common/transaction.js';
import { Role } from '../identity/entities/user.entity.js';

export const GENDERS = ['FEMALE', 'MALE', 'OTHER'] as const;
export type Gender = (typeof GENDERS)[number];

export interface GenderView {
  /** Self-declared; null when not given. Never shown to anyone else. */
  gender: Gender | null;
  women_only_sharing: {
    /** False until the team's policy review switches it on (WOMEN_ONLY_SHARING_ENABLED). */
    available: boolean;
    /** May this rider book a women-only shared ride (and join one)? */
    eligible: boolean;
  };
}

const NOT_AVAILABLE = 'Women-only sharing is not available yet';

/**
 * Women-only sharing (R16, FR-SH-9): the switch, the rider's self-declared gender and the booking
 * check. The database triggers of the WomenOnlySharing migration keep the rule itself.
 */
@Injectable()
export class WomenOnlyService {
  readonly enabled: boolean;

  constructor(
    private readonly dataSource: DataSource,
    config: ConfigService,
  ) {
    this.enabled = config.get<string>('WOMEN_ONLY_SHARING_ENABLED', 'false') === 'true';
  }

  async genderOf(userId: number, tx?: Tx): Promise<Gender | null> {
    const sql = 'SELECT gender FROM users WHERE id = $1';
    const row = tx
      ? await tx.one<{ gender: Gender | null }>(sql, [userId])
      : ((await this.dataSource.query(sql, [userId])) as Array<{ gender: Gender | null }>)[0];
    return row?.gender ?? null;
  }

  async view(user: AuthUser): Promise<GenderView> {
    return this.toView(await this.genderOf(user.id));
  }

  /** Saves (or clears, with null) the rider's answer. A rider on a women-only ride keeps hers (409). */
  async setGender(user: AuthUser, gender: Gender | null): Promise<GenderView> {
    if (!this.enabled) {
      throw new BadRequestException(NOT_AVAILABLE); // not collected while nothing uses it
    }
    if (user.role !== Role.RIDER) {
      throw new ForbiddenException('Only riders choose women-only sharing');
    }
    const [rows] = (await this.dataSource.query('UPDATE users SET gender = $2 WHERE id = $1 RETURNING gender', [
      user.id,
      gender,
    ])) as [Array<{ gender: Gender | null }>, number];
    return this.toView(rows[0]?.gender ?? null);
  }

  /** The booking check: a women-only ride is shared, wanted by a woman, and only while switched on. */
  async assertCanBook(tx: Tx, riderId: number, isShared: boolean): Promise<void> {
    if (!this.enabled) {
      throw new BadRequestException(NOT_AVAILABLE);
    }
    if (!isShared) {
      throw new BadRequestException('women_only needs is_shared: a solo ride has no co-riders');
    }
    if ((await this.genderOf(riderId, tx)) !== 'FEMALE') {
      throw new ForbiddenException('Women-only sharing is for women: set your gender (PUT /users/me/gender) first');
    }
  }

  /** May this rider take a seat on a women-only ride? */
  async assertMayJoin(riderId: number): Promise<void> {
    if ((await this.genderOf(riderId)) !== 'FEMALE') {
      throw new ForbiddenException('This ride is for women only');
    }
  }

  private toView(gender: Gender | null): GenderView {
    return {
      gender,
      women_only_sharing: { available: this.enabled, eligible: this.enabled && gender === 'FEMALE' },
    };
  }
}
