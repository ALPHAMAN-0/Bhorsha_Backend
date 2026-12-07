import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';

/** Body of POST /auth/refresh. */
export class RefreshDto {
  @ApiProperty({ example: 'q8Yb0Wc2...', description: 'The refreshToken from the login (or the last refresh)' })
  @IsString()
  @Length(20, 200)
  refreshToken: string;
}
