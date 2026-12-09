import {
  applyDecorators,
  BadRequestException,
  createParamDecorator,
  type ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import { ApiConflictResponse, ApiHeader, ApiUnprocessableEntityResponse } from '@nestjs/swagger';
import type { Request } from 'express';

export const IDEMPOTENT_KEY = 'idempotent';
export const IDEMPOTENCY_HEADER = 'Idempotency-Key';

/** 1-255 visible ASCII characters, such as a UUID (the same rule as ck_idempotency_keys_key). */
const KEY_PATTERN = /^[!-~]{1,255}$/;

/**
 * Reads and checks the Idempotency-Key header: 400 when it is missing or malformed.
 */
export function readIdempotencyKey(request: Pick<Request, 'headers'>): string {
  const raw = request.headers['idempotency-key'];
  const key = Array.isArray(raw) ? raw[0] : raw;
  if (key === undefined || key === '') {
    throw new BadRequestException(
      `The ${IDEMPOTENCY_HEADER} header is required here: send a new UUID for each action, and the same one when you retry it`,
    );
  }
  if (!KEY_PATTERN.test(key)) {
    throw new BadRequestException(
      `${IDEMPOTENCY_HEADER} must be 1-255 visible ASCII characters, such as a UUID`,
    );
  }
  return key;
}

/**
 * Marks a route that needs an Idempotency-Key header (README §8: booking, payment, change,
 * accept, join and handover). IdempotencyInterceptor runs the first request with a key and
 * answers every repeat with the same body, without running it again. Swagger shows the header.
 */
export const Idempotent = () =>
  applyDecorators(
    SetMetadata(IDEMPOTENT_KEY, true),
    ApiHeader({
      name: IDEMPOTENCY_HEADER,
      required: true,
      description:
        'A new UUID for each action, and the same one when you retry it. A repeat within 24 hours gets the ' +
        'first answer again (with the header Idempotent-Replayed: true) and changes nothing.',
      example: '6f1c2a51-8a4b-4c39-9a51-2b1f6c7d9e10',
    }),
    ApiConflictResponse({ description: 'The first request with this Idempotency-Key is still running' }),
    ApiUnprocessableEntityResponse({
      description: 'This Idempotency-Key was already used for a different request',
    }),
  );

/** Injects the Idempotency-Key header of an @Idempotent() route, for example to name a payment. */
export const IdempotencyKey = createParamDecorator((_data: unknown, ctx: ExecutionContext) =>
  readIdempotencyKey(ctx.switchToHttp().getRequest<Request>()),
);
