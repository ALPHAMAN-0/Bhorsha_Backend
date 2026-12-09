import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLog } from './entities/audit-log.entity.js';
import { RequestLog } from './entities/request-log.entity.js';
import { AuditLogsController } from './audit-logs.controller.js';
import { AuditLogsService } from './audit-logs.service.js';
import { RequestLogMiddleware } from './request-log.middleware.js';
import { RequestLogsController } from './request-logs.controller.js';
import { RequestLogsService } from './request-logs.service.js';
/**
 * audit_logs: who changed what, written in the same transaction as the change.
 * request_logs: every API request with its ID, written by RequestLogMiddleware on every route.
 */
@Module({
 imports: [TypeOrmModule.forFeature([AuditLog, RequestLog])],
 controllers: [AuditLogsController, RequestLogsController],
 providers: [AuditLogsService, RequestLogsService],
 exports: [AuditLogsService, RequestLogsService],
})
export class AuditModule implements NestModule {
 configure(consumer: MiddlewareConsumer): void {
  consumer.apply(RequestLogMiddleware).forRoutes('{*path}');
 }
}
