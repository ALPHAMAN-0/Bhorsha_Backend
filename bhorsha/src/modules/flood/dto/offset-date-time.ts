import { applyDecorators } from '@nestjs/common';
import { IsDateString, Matches } from 'class-validator';

const WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * A timestamp that says its own offset: `2026-12-08T04:00:00Z` or `2026-12-08T10:00:00+06:00`.
 * Without an offset the server would read the time in its own local zone.
 */
export const IsOffsetDateTime = () =>
  applyDecorators(
    IsDateString(),
    Matches(WITH_OFFSET, { message: ({ property }) => `${property} must include a UTC offset: Z or +hh:mm (e.g. 2026-12-08T10:00:00+06:00)` }),
  );
