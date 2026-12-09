import { Entity, PrimaryGeneratedColumn, Column } from 'typeorm';
/** One API request (migration RequestLogs1796282598000). Written in batches by RequestLogsService. */
@Entity('request_logs')
export class RequestLog {
 @PrimaryGeneratedColumn('identity',{type:'bigint'}) id: string;
 @Column({name:'request_id',type:'uuid'}) requestId: string;
 @Column({name:'created_at',type:'timestamptz'}) createdAt: Date;
 @Column({name:'user_id',type:'integer',nullable:true}) userId: number|null;
 @Column({type:'varchar',length:10}) method: string;
 @Column({type:'varchar',length:200,nullable:true}) route: string|null;
 @Column({type:'varchar',length:500}) path: string;
 @Column({name:'ride_id',type:'integer',nullable:true}) rideId: number|null;
 @Column({type:'smallint'}) status: number;
 @Column({name:'duration_ms',type:'integer'}) durationMs: number;
 @Column({name:'error_code',type:'varchar',length:64,nullable:true}) errorCode: string|null;
 @Column({name:'error_message',type:'varchar',length:300,nullable:true}) errorMessage: string|null;
 @Column({name:'ip_address',type:'inet',nullable:true}) ipAddress: string|null;
 @Column({name:'user_agent',type:'varchar',length:200,nullable:true}) userAgent: string|null;
}
