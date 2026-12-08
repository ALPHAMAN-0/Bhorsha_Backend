import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { Page } from '../../common/dto/page.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import type { CreateZoneRuleDto } from './dto/create-zone-rule.dto.js';
import type { UpdateZoneRuleDto } from './dto/update-zone-rule.dto.js';
import type { ZoneRulesQueryDto } from './dto/zone-rules-query.dto.js';
import { isSimplePolygon } from './geometry.js';
import {
  DEFAULT_DEEP_WATER_BANS,
  DEFAULT_DEEP_WATER_HOURS,
  toPublicZoneView,
  toZoneRuleView,
  ZoneRuleKind,
  type ZoneRuleRow,
} from './zone-rule.js';

const LIVE_SQL = `removed_at IS NULL AND starts_at <= now() AND ends_at > now()`;
const MAX_PUBLIC_ZONES = 500;
const HOUR_MS = 3_600_000;

/** zone_rules: the admin's time-boxed vehicle bans for an area (README §15, FR-FL-4). Expiry is checked in the query. */
@Injectable()
export class ZoneRulesService {
  private readonly deepWaterHours: number;

  constructor(
    private readonly dataSource: DataSource,
    config: ConfigService,
  ) {
    const hours = Number(config.get('DEEP_WATER_DEFAULT_HOURS', DEFAULT_DEEP_WATER_HOURS));
    this.deepWaterHours = Number.isFinite(hours) && hours > 0 ? hours : DEFAULT_DEEP_WATER_HOURS;
  }

  async create(actor: AuthUser, dto: CreateZoneRuleDto) {
    const circle = [dto.center_lat, dto.center_lng, dto.radius_m];
    const hasCircle = circle.every((v) => v !== undefined);
    if (hasCircle === (dto.polygon !== undefined) || (!hasCircle && circle.some((v) => v !== undefined))) {
      throw new BadRequestException(
        'Send the area as a circle (center_lat, center_lng and radius_m) or as a polygon, not both and not neither',
      );
    }
    if (dto.polygon && !isSimplePolygon(dto.polygon)) {
      throw new BadRequestException('polygon must be simple: its edges must not cross each other');
    }
    if (dto.kind === ZoneRuleKind.DIRECTIVE && !dto.vehicle_types) {
      throw new BadRequestException('vehicle_types is required for a DIRECTIVE');
    }
    if (dto.kind === ZoneRuleKind.DIRECTIVE && !dto.ends_at) {
      throw new BadRequestException('ends_at is required for a DIRECTIVE: zone rules are time-boxed');
    }
    const startsAt = dto.starts_at ? new Date(dto.starts_at) : new Date();
    const endsAt = dto.ends_at ? new Date(dto.ends_at) : new Date(startsAt.getTime() + this.deepWaterHours * HOUR_MS);
    this.assertWindow(startsAt, endsAt);

    const [row]: ZoneRuleRow[] = await this.dataSource.query(
      `INSERT INTO zone_rules (kind, banned_vehicle_types, center_lat, center_lng, radius_m, polygon,
                               starts_at, ends_at, reason, created_by)
       VALUES ($1, $2::varchar[], $3, $4, $5, $6::jsonb, $7, $8, $9, $10)
       RETURNING *`,
      [
        dto.kind,
        dto.vehicle_types ?? DEFAULT_DEEP_WATER_BANS,
        dto.center_lat ?? null,
        dto.center_lng ?? null,
        dto.radius_m ?? null,
        dto.polygon ? JSON.stringify(dto.polygon.map((p) => ({ lat: p.lat, lng: p.lng }))) : null,
        startsAt,
        endsAt,
        dto.reason,
        actor.id,
      ],
    );
    return toZoneRuleView(row);
  }

  async list(query: ZoneRulesQueryDto): Promise<Page<ReturnType<typeof toZoneRuleView>>> {
    const { page, limit } = query;
    const where = `($1::boolean IS NULL OR $1 = (${LIVE_SQL})) AND ($2::varchar IS NULL OR kind = $2)`;
    const filter = [query.active ?? null, query.kind ?? null];
    const rows: ZoneRuleRow[] = await this.dataSource.query(
      `SELECT *, (${LIVE_SQL}) AS active FROM zone_rules WHERE ${where}
        ORDER BY id DESC LIMIT $3 OFFSET $4`,
      [...filter, limit, (page - 1) * limit],
    );
    const [{ total }] = await this.dataSource.query(`SELECT count(*)::int AS total FROM zone_rules WHERE ${where}`, filter);
    return { data: rows.map(toZoneRuleView), meta: { page, limit, total } };
  }

  async findOne(id: number) {
    return toZoneRuleView(await this.load(id));
  }

  async update(id: number, dto: UpdateZoneRuleDto) {
    if (Object.values(dto).every((v) => v === undefined)) {
      throw new BadRequestException('Send at least one field to change');
    }
    const current = await this.load(id);
    if (current.removed_at) {
      throw new ConflictException('This zone rule was removed');
    }
    const startsAt = dto.starts_at ? new Date(dto.starts_at) : current.starts_at;
    const endsAt = dto.ends_at ? new Date(dto.ends_at) : current.ends_at;
    if (dto.starts_at !== undefined || dto.ends_at !== undefined) {
      this.assertWindow(startsAt, endsAt); // a rule that already ended may still get a new reason
    }
    const [[row]]: [ZoneRuleRow[], number] = await this.dataSource.query(
      `UPDATE zone_rules
          SET banned_vehicle_types = $2::varchar[], starts_at = $3, ends_at = $4, reason = $5, updated_at = now()
        WHERE id = $1 AND removed_at IS NULL
       RETURNING *, (${LIVE_SQL}) AS active`,
      [id, dto.vehicle_types ?? current.banned_vehicle_types, startsAt, endsAt, dto.reason ?? current.reason],
    );
    if (!row) {
      throw new ConflictException('This zone rule was removed');
    }
    return toZoneRuleView(row);
  }

  /** Soft removal: the row stays for the record, and the rule stops applying at once. */
  async remove(actor: AuthUser, id: number) {
    await this.load(id);
    // TypeORM's Postgres driver answers an UPDATE as [rows, affected].
    const [[row]]: [ZoneRuleRow[], number] = await this.dataSource.query(
      `UPDATE zone_rules SET removed_at = now(), removed_by = $2, updated_at = now()
        WHERE id = $1 AND removed_at IS NULL
       RETURNING *, false AS active`,
      [id, actor.id],
    );
    if (!row) {
      throw new ConflictException('This zone rule was already removed');
    }
    return toZoneRuleView(row);
  }

  /** What the rider app draws: every rule in force now, without staff ids. */
  async listActivePublic() {
    const rows = await this.activeRows();
    return rows.slice(0, MAX_PUBLIC_ZONES).map(toPublicZoneView);
  }

  /** Rules in force at `at` (default now), of one kind or all. Used by the corridor check. */
  async activeRows(kind?: ZoneRuleKind, at: Date = new Date()): Promise<ZoneRuleRow[]> {
    return this.dataSource.query(
      `SELECT * FROM zone_rules
        WHERE removed_at IS NULL AND starts_at <= $1 AND ends_at > $1 AND ($2::varchar IS NULL OR kind = $2)
        ORDER BY id`,
      [at, kind ?? null],
    );
  }

  private assertWindow(startsAt: Date, endsAt: Date) {
    if (endsAt <= startsAt) {
      throw new BadRequestException('ends_at must be after starts_at');
    }
    if (endsAt <= new Date()) {
      throw new BadRequestException('ends_at must be in the future');
    }
  }

  private async load(id: number): Promise<ZoneRuleRow> {
    const [row]: ZoneRuleRow[] = await this.dataSource.query(
      `SELECT *, (${LIVE_SQL}) AS active FROM zone_rules WHERE id = $1`,
      [id],
    );
    if (!row) {
      throw new NotFoundException(`Zone rule ${id} not found`);
    }
    return row;
  }
}
