import { IsInt, Min } from 'class-validator';

/** The payload of the socket messages ride:join and ride:leave. */
export class JoinRideDto {
  @IsInt({ message: 'rideId must be a whole number' })
  @Min(1, { message: 'rideId must be at least 1' })
  rideId: number;
}
