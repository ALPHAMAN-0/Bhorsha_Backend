import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Length } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Body of POST /payments/refunds/:refundId/resolve (Admin): what the bKash merchant portal shows. */
export class ResolveRefundDto {
  @ApiProperty({ enum: ['SUCCEEDED', 'FAILED'], description: 'SUCCEEDED: bKash paid it back. FAILED: it was never paid' })
  @IsIn(['SUCCEEDED', 'FAILED'])
  status: 'SUCCEEDED' | 'FAILED';

  @ApiPropertyOptional({ example: 'BFR7KXH2Q9', maxLength: 100, description: "bKash's refund transaction id, when it was paid" })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  refundTrxId?: string;

  @ApiProperty({ example: 'Merchant portal shows the refund, paid on 7 Dec', minLength: 3, maxLength: 200 })
  @Transform(trim)
  @IsString()
  @Length(3, 200)
  note: string;
}
