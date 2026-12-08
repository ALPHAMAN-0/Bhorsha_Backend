import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, FindOptionsWhere, IsNull, Repository } from 'typeorm';
import type { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import type { Page } from '../../common/dto/page.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import {
  bpsToPercent,
  paisaToTk,
  percentToBps,
  tkToPaisa,
} from '../../common/money.js';
import { runInTransaction } from '../../common/transaction.js';
import type { VehicleType } from '../fleet/vehicle-type.js';
import type { FareRuleHistoryQueryDto } from './dto/fare-rule-history-query.dto.js';
import type { UpdateFareRuleDto } from './dto/update-fare-rule.dto.js';
import { FareRule } from './entities/fare-rule.entity.js';

/** A fare rule as the API shows it: amounts in Tk, the discount in percent. */
export interface FareRuleView {
  id: number;
  vehicleType: VehicleType;
  baseTk: number;
  perKmTk: number;
  perMinTk: number;
  baseDistanceM: number;
  ceilingBaseTk: number;
  ceilingPerKmTk: number;
  shareDiscountPercent: number;
  /** When this version took effect. */
  effectiveFrom: Date;
  /** When a change replaced it; null for the current version. */
  effectiveTo: Date | null;
  updatedBy: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export function toFareRuleView(rule: FareRule): FareRuleView {
  return {
    id: rule.id,
    vehicleType: rule.vehicleType,
    baseTk: paisaToTk(rule.basePaisa),
    perKmTk: paisaToTk(rule.perKmPaisa),
    perMinTk: paisaToTk(rule.perMinPaisa),
    baseDistanceM: rule.baseDistanceM,
    ceilingBaseTk: paisaToTk(rule.ceilingBasePaisa),
    ceilingPerKmTk: paisaToTk(rule.ceilingPerKmPaisa),
    shareDiscountPercent: bpsToPercent(rule.shareDiscountBps),
    effectiveFrom: rule.effectiveFrom,
    effectiveTo: rule.effectiveTo,
    updatedBy: rule.updatedBy,
    createdAt: rule.createdAt,
    updatedAt: rule.updatedAt,
  };
}

@Injectable()
export class FareRulesService {
  constructor(
    @InjectRepository(FareRule) private readonly rules: Repository<FareRule>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /** The rule in force now for each vehicle type (the current versions). */
  async list(query: PaginationQueryDto): Promise<Page<FareRuleView>> {
    const { page, limit } = query;
    const [rows, total] = await this.rules.findAndCount({
      where: { effectiveTo: IsNull() },
      order: { id: 'ASC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    return { data: rows.map(toFareRuleView), meta: { page, limit, total } };
  }

  /** Every version of the rules, newest first, optionally for one vehicle type. */
  async history(query: FareRuleHistoryQueryDto): Promise<Page<FareRuleView>> {
    const { page, limit, vehicleType } = query;
    const where: FindOptionsWhere<FareRule> = vehicleType ? { vehicleType } : {};
    const [rows, total] = await this.rules.findAndCount({
      where,
      order: { effectiveFrom: 'DESC', id: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    return { data: rows.map(toFareRuleView), meta: { page, limit, total } };
  }

  /**
   * Changes the tariff of one vehicle type by versioning: in one transaction the current row is
   * closed (effective_to = now) and a new row with the changed values starts (effective_from =
   * now). The API sends Tk; the database stores paisa. A rate above the legal ceiling is refused
   * with 409 (the database's ck_fare_rules_within_ceiling backs this up through the exception
   * filter). The id must be the current version's: an older id is a 409 too, so two admins can't
   * both change the same version.
   */
  async update(
    actor: AuthUser,
    id: number,
    dto: UpdateFareRuleDto,
  ): Promise<FareRuleView> {
    if (
      dto.baseTk === undefined &&
      dto.perKmTk === undefined &&
      dto.perMinTk === undefined &&
      dto.shareDiscountPercent === undefined
    ) {
      throw new BadRequestException(
        'Send at least one of baseTk, perKmTk, perMinTk or shareDiscountPercent',
      );
    }
    return runInTransaction(this.dataSource, async (runner) => {
      const rule = await runner.manager.findOne(FareRule, {
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!rule) {
        throw new NotFoundException('Fare rule not found');
      }
      if (rule.effectiveTo !== null) {
        const current = await runner.manager.findOne(FareRule, {
          where: { vehicleType: rule.vehicleType, effectiveTo: IsNull() },
        });
        throw new ConflictException({
          message: 'This fare rule version was replaced by a newer one',
          currentId: current?.id ?? null,
        });
      }

      const basePaisa =
        dto.baseTk === undefined ? rule.basePaisa : tkToPaisa(dto.baseTk);
      const perKmPaisa =
        dto.perKmTk === undefined ? rule.perKmPaisa : tkToPaisa(dto.perKmTk);
      const overCeiling = [
        { field: 'baseTk', value: basePaisa, max: rule.ceilingBasePaisa },
        { field: 'perKmTk', value: perKmPaisa, max: rule.ceilingPerKmPaisa },
      ]
        .filter(({ value, max }) => value > max)
        .map(({ field, max }) => ({ field, max: paisaToTk(max) }));
      if (overCeiling.length > 0) {
        throw new ConflictException({
          message: 'Fare is above the legal ceiling',
          details: overCeiling,
        });
      }

      // The old row ends at the instant the new one starts. Not now(), the transaction's start: a
      // version made after that moment (a race) would end before it began and break
      // effective_to >= effective_from. The clock, but never earlier than the row being closed.
      const [{ now }] = (await runner.query(
        'SELECT GREATEST(clock_timestamp(), $1::timestamptz) AS now',
        [rule.effectiveFrom],
      )) as {
        now: Date;
      }[];
      await runner.manager.update(FareRule, { id }, { effectiveTo: now });
      const next = await runner.manager.save(
        runner.manager.create(FareRule, {
          vehicleType: rule.vehicleType,
          basePaisa,
          perKmPaisa,
          perMinPaisa:
            dto.perMinTk === undefined
              ? rule.perMinPaisa
              : tkToPaisa(dto.perMinTk),
          baseDistanceM: rule.baseDistanceM,
          ceilingBasePaisa: rule.ceilingBasePaisa,
          ceilingPerKmPaisa: rule.ceilingPerKmPaisa,
          shareDiscountBps:
            dto.shareDiscountPercent === undefined
              ? rule.shareDiscountBps
              : percentToBps(dto.shareDiscountPercent),
          effectiveFrom: now,
          effectiveTo: null,
          updatedBy: actor.id,
        }),
      );
      return toFareRuleView(next);
    });
  }
}
