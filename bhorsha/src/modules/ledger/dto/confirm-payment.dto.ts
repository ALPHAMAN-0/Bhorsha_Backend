import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Body of POST /payments/:id/confirm: what the checkout sent the payer back with (bKash adds
 * paymentID and status to the return URL). Only a hint: the API asks the provider itself.
 */
export class ConfirmPaymentDto {
  @ApiPropertyOptional({
    enum: ['success', 'failure', 'cancel'],
    example: 'success',
    description: 'The status on the return URL. failure or cancel: the payment is not captured.',
  })
  @IsOptional()
  @IsIn(['success', 'failure', 'cancel'])
  status?: 'success' | 'failure' | 'cancel';

  @ApiPropertyOptional({ description: "The provider's payment id from the return URL (paymentID)", example: 'TR0011abc' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  paymentID?: string;
}
