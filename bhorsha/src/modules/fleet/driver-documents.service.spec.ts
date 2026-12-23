import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { DataSource } from 'typeorm';
import { ROLES_KEY } from '../../common/decorators/roles.decorator.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import { DocumentDecision, DriverDocumentStatus, DriverDocumentType, type DriverDocumentRow } from './driver-document.js';
import { DriverDocumentReviewController, DriverDocumentsController } from './driver-documents.controller.js';
import { DriverDocumentsService } from './driver-documents.service.js';
import type { UploadDocumentDto } from './dto/upload-document.dto.js';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const driver: AuthUser = { id: 5, role: Role.DRIVER, suspendedUntil: null };
const otherDriver: AuthUser = { id: 6, role: Role.DRIVER, suspendedUntil: null };
const admin: AuthUser = { id: 1, role: Role.ADMIN, suspendedUntil: null };

interface StoredDoc extends DriverDocumentRow {
  content: Buffer;
}

/** A small in-memory driver_documents table that answers the service's SQL. */
function setup(opts: { drivers?: number[]; vehicles?: Array<{ id: number; driver_id: number }> } = {}) {
  const drivers = opts.drivers ?? [5, 6];
  const vehicles = opts.vehicles ?? [{ id: 3, driver_id: 5 }];
  const docs: StoredDoc[] = [];
  const sqlLog: string[] = [];

  const same = (d: StoredDoc, p: unknown[]) => d.driver_id === p[0] && d.doc_type === p[1] && d.vehicle_id === (p[2] ?? null);
  const plain = ({ content: _c, ...rest }: StoredDoc) => rest;

  const rowsOf = (sql: string, p: unknown[]): unknown[] => {
    sqlLog.push(sql);
    if (sql.includes('FROM driver_profiles')) {
      return drivers.includes(p[0] as number) ? [{ user_id: p[0] }] : [];
    }
    if (sql.includes('FROM vehicles WHERE id = $1')) {
      return vehicles.filter((v) => v.id === p[0] && v.driver_id === p[1]);
    }
    if (sql.includes('FROM vehicles WHERE driver_id')) {
      return vehicles.filter((v) => v.driver_id === p[0]).map((v) => ({ id: v.id, type: 'CAR', reg_no: `DHAKA-${v.id}` }));
    }
    if (sql.includes("SET status = 'SUPERSEDED'")) {
      const from = sql.includes("status = 'PENDING'") ? 'PENDING' : 'APPROVED';
      docs.filter((d) => same(d, p) && d.status === from).forEach((d) => (d.status = DriverDocumentStatus.SUPERSEDED));
      return [];
    }
    if (sql.startsWith('INSERT INTO driver_documents')) {
      const row: StoredDoc = {
        id: docs.length + 1,
        driver_id: p[0] as number,
        vehicle_id: p[1] as number | null,
        doc_type: p[2] as DriverDocumentType,
        status: DriverDocumentStatus.PENDING,
        file_name: p[3] as string,
        content_type: p[4] as StoredDoc['content_type'],
        size_bytes: p[5] as number,
        sha256: p[6] as string,
        content: p[7] as Buffer,
        review_note: null,
        reviewed_by: null,
        reviewed_at: null,
        created_at: new Date(),
        updated_at: new Date(),
      };
      docs.push(row);
      return [plain(row)];
    }
    if (sql.includes('SELECT driver_id, content')) {
      return docs.filter((d) => d.id === p[0]);
    }
    if (sql.includes('WHERE id = $1 FOR UPDATE')) {
      return docs.filter((d) => d.id === p[0]).map(plain);
    }
    if (sql.includes('SET status = $2, review_note')) {
      const d = docs.find((x) => x.id === p[0] && x.status === DriverDocumentStatus.PENDING);
      if (!d) return [];
      Object.assign(d, { status: p[1], review_note: p[2], reviewed_by: p[3], reviewed_at: new Date() });
      return [plain(d)];
    }
    if (sql.includes('WHERE driver_id = $1 AND ($2::boolean')) {
      return docs
        .filter((d) => d.driver_id === p[0] && (p[1] || d.status !== DriverDocumentStatus.SUPERSEDED))
        .sort((a, b) => b.id - a.id)
        .map(plain);
    }
    if (sql.includes('count(*)::int AS total')) {
      return [{ total: docs.filter((d) => d.status === p[0]).length }];
    }
    if (sql.includes('FROM driver_documents WHERE status = $1')) {
      return docs.filter((d) => d.status === p[0]).map(plain);
    }
    throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
  };

  const query = vi.fn((sql: string, params: unknown[] = [], structured?: boolean) => {
    const rows = rowsOf(sql.trim(), params);
    return Promise.resolve(structured ? { records: rows } : rows);
  });
  const runner = {
    connect: vi.fn(),
    startTransaction: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    release: vi.fn(),
    query,
  };
  const dataSource = { createQueryRunner: () => runner, query: (sql: string, p: unknown[]) => query(sql, p) };
  const service = new DriverDocumentsService(dataSource as unknown as DataSource);
  return { service, docs, runner, sqlLog };
}

const file = (buffer: Buffer = JPEG, originalname = 'licence.jpg') => ({ buffer, originalname, size: buffer.length });
const licence: UploadDocumentDto = { type: DriverDocumentType.DRIVING_LICENCE };

describe('DriverDocumentsService.upload', () => {
  it('stores the file as PENDING with its real type, size and fingerprint', async () => {
    const { service, docs } = setup();
    const view = await service.upload(5, licence, file());
    expect(view).toMatchObject({
      driver_id: 5,
      vehicle_id: null,
      type: DriverDocumentType.DRIVING_LICENCE,
      status: DriverDocumentStatus.PENDING,
      content_type: 'image/jpeg',
      size_bytes: JPEG.length,
      file_name: 'licence.jpg',
    });
    expect(view.sha256).toHaveLength(64);
    expect(view).not.toHaveProperty('content');
    expect(docs[0].content.equals(JPEG)).toBe(true);
  });

  it('supersedes the older PENDING copy of the same paper', async () => {
    const { service, docs } = setup();
    await service.upload(5, licence, file());
    await service.upload(5, licence, file());
    expect(docs.map((d) => d.status)).toEqual([DriverDocumentStatus.SUPERSEDED, DriverDocumentStatus.PENDING]);
  });

  it('keeps an APPROVED copy when a new one is uploaded', async () => {
    const { service, docs } = setup();
    await service.upload(5, licence, file());
    docs[0].status = DriverDocumentStatus.APPROVED;
    await service.upload(5, licence, file());
    expect(docs.map((d) => d.status)).toEqual([DriverDocumentStatus.APPROVED, DriverDocumentStatus.PENDING]);
  });

  it('stores a vehicle paper against one of my vehicles', async () => {
    const { service } = setup();
    const view = await service.upload(5, { type: DriverDocumentType.TAX_TOKEN, vehicle_id: 3 }, file());
    expect(view.vehicle_id).toBe(3);
  });

  it("refuses someone else's vehicle with 404", async () => {
    const { service, runner } = setup({ vehicles: [{ id: 3, driver_id: 6 }] });
    await expect(service.upload(5, { type: DriverDocumentType.TAX_TOKEN, vehicle_id: 3 }, file())).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(runner.rollbackTransaction).toHaveBeenCalled();
  });

  it('needs vehicle_id for a vehicle paper and refuses it for a driver paper', async () => {
    const { service } = setup();
    await expect(service.upload(5, { type: DriverDocumentType.FITNESS_CERTIFICATE }, file())).rejects.toThrow(
      'vehicle_id is required',
    );
    await expect(service.upload(5, { type: DriverDocumentType.NATIONAL_ID, vehicle_id: 3 }, file())).rejects.toThrow(
      'leave vehicle_id out',
    );
  });

  it('refuses a missing, empty, too large or non-image file', async () => {
    const { service } = setup();
    await expect(service.upload(5, licence, undefined)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.upload(5, licence, file(Buffer.alloc(0)))).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.upload(5, licence, { buffer: JPEG, originalname: 'big.jpg', size: 3 * 1024 * 1024 }),
    ).rejects.toBeInstanceOf(PayloadTooLargeException);
    await expect(service.upload(5, licence, file(Buffer.from('MZ\x90\x00'), 'photo.jpg'))).rejects.toThrow(
      'JPEG, PNG or PDF',
    );
  });

  it('refuses a user without a driver profile', async () => {
    const { service } = setup({ drivers: [] });
    await expect(service.upload(5, licence, file())).rejects.toThrow('Driver profile not found');
  });

  it('cleans the file name before storing it', async () => {
    const { service } = setup();
    const view = await service.upload(5, licence, file(JPEG, '../../x"y.jpg'));
    expect(view.file_name).toBe('x_y.jpg');
  });
});

describe('DriverDocumentsService.review', () => {
  async function pending() {
    const ctx = setup();
    await ctx.service.upload(5, licence, file());
    return ctx;
  }

  it('approves a PENDING document and records who did it', async () => {
    const { service } = await pending();
    const view = await service.review(admin, 1, { decision: DocumentDecision.APPROVED });
    expect(view).toMatchObject({ status: DriverDocumentStatus.APPROVED, reviewed_by: 1 });
    expect(view.reviewed_at).toBeInstanceOf(Date);
  });

  it('approving a new copy supersedes the older approved one', async () => {
    const { service, docs } = await pending();
    await service.review(admin, 1, { decision: DocumentDecision.APPROVED });
    await service.upload(5, licence, file());
    await service.review(admin, 2, { decision: DocumentDecision.APPROVED });
    expect(docs.map((d) => d.status)).toEqual([DriverDocumentStatus.SUPERSEDED, DriverDocumentStatus.APPROVED]);
  });

  it('rejects with the note the driver will see', async () => {
    const { service } = await pending();
    const view = await service.review(admin, 1, { decision: DocumentDecision.REJECTED, note: 'Blurry photo' });
    expect(view).toMatchObject({ status: DriverDocumentStatus.REJECTED, review_note: 'Blurry photo' });
  });

  it('refuses a document that was already decided', async () => {
    const { service } = await pending();
    await service.review(admin, 1, { decision: DocumentDecision.APPROVED });
    await expect(service.review(admin, 1, { decision: DocumentDecision.REJECTED, note: 'No' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('refuses an unknown document and a review of my own document', async () => {
    const { service } = await pending();
    await expect(service.review(admin, 99, { decision: DocumentDecision.APPROVED })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const self: AuthUser = { id: 5, role: Role.ADMIN, suspendedUntil: null };
    await expect(service.review(self, 1, { decision: DocumentDecision.APPROVED })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});

describe('DriverDocumentsService.fileOf', () => {
  it('gives the owner and the staff the file', async () => {
    const { service } = setup();
    await service.upload(5, licence, file());
    await expect(service.fileOf(driver, 1)).resolves.toMatchObject({ contentType: 'image/jpeg', fileName: 'licence.jpg' });
    await expect(service.fileOf(admin, 1)).resolves.toMatchObject({ content: JPEG });
  });

  it("answers 404 for another driver's document", async () => {
    const { service } = setup();
    await service.upload(5, licence, file());
    await expect(service.fileOf(otherDriver, 1)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('DriverDocumentsService lists', () => {
  it("shows the driver's checklist without superseded copies", async () => {
    const { service } = setup();
    await service.upload(5, licence, file());
    await service.upload(5, licence, file());
    const mine = await service.listMine(5);
    expect(mine).toMatchObject({ driver_id: 5, approved: 0, required: 5 });
    expect(mine.documents.map((d) => d.id)).toEqual([2]);
    expect(mine.checklist[0]).toMatchObject({ type: DriverDocumentType.DRIVING_LICENCE, status: 'PENDING', document_id: 2 });
  });

  it('shows the Admin every upload, old ones too', async () => {
    const { service } = setup();
    await service.upload(5, licence, file());
    await service.upload(5, licence, file());
    const all = await service.listForDriver(5);
    expect(all.documents.map((d) => d.id)).toEqual([2, 1]);
    expect(all.vehicles).toEqual([{ id: 3, type: 'CAR', reg_no: 'DHAKA-3' }]); // to compare with the papers
  });

  it('pages the review queue, PENDING by default', async () => {
    const { service } = setup();
    await service.upload(5, licence, file());
    const page = await service.list({ page: 1, limit: 10 });
    expect(page.meta).toEqual({ page: 1, limit: 10, total: 1 });
    expect(page.data[0].status).toBe(DriverDocumentStatus.PENDING);
  });

  it('answers 404 for a driver that does not exist', async () => {
    const { service } = setup({ drivers: [] });
    await expect(service.listForDriver(42)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('DriverDocuments controllers', () => {
  const reflector = new Reflector();
  const rolesOf = (target: object, name: string) =>
    reflector.get<Role[]>(ROLES_KEY, (target as Record<string, () => unknown>)[name]);

  it('lets only drivers upload, only staff read the queue and only the Admin decide', () => {
    expect(rolesOf(DriverDocumentsController.prototype, 'upload')).toEqual([Role.DRIVER]);
    expect(rolesOf(DriverDocumentsController.prototype, 'listForDriver')).toEqual([Role.ADMIN, Role.SUPPORT]);
    expect(rolesOf(DriverDocumentReviewController.prototype, 'list')).toEqual([Role.ADMIN, Role.SUPPORT]);
    expect(rolesOf(DriverDocumentReviewController.prototype, 'review')).toEqual([Role.ADMIN]);
  });

  it('limits uploads per driver before touching the database', async () => {
    const service = { upload: vi.fn() } as unknown as DriverDocumentsService;
    const limiter = { enforce: vi.fn() };
    const controller = new DriverDocumentsController(service, limiter as never);
    await controller.upload(driver, licence, file());
    expect(limiter.enforce).toHaveBeenCalledWith('document-upload:5', 20, 3_600_000, expect.any(String));
  });
});
