import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  checklistOf,
  DriverDocumentStatus,
  DriverDocumentType,
  type DriverDocumentRow,
  isVehiclePaper,
  safeFileName,
  sha256Hex,
  sniffContentType,
} from './driver-document.js';
import { ReviewDocumentDto } from './dto/review-document.dto.js';
import { UploadDocumentDto } from './dto/upload-document.dto.js';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const PDF = Buffer.from('%PDF-1.7\n');

function doc(overrides: Partial<DriverDocumentRow>): DriverDocumentRow {
  return {
    id: 1,
    driver_id: 5,
    vehicle_id: null,
    doc_type: DriverDocumentType.DRIVING_LICENCE,
    status: DriverDocumentStatus.PENDING,
    file_name: 'licence.jpg',
    content_type: 'image/jpeg',
    size_bytes: 6,
    sha256: 'x'.repeat(64),
    review_note: null,
    reviewed_by: null,
    reviewed_at: null,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  };
}

describe('sniffContentType', () => {
  it('recognises JPEG, PNG and PDF by their first bytes', () => {
    expect(sniffContentType(JPEG)).toBe('image/jpeg');
    expect(sniffContentType(PNG)).toBe('image/png');
    expect(sniffContentType(PDF)).toBe('application/pdf');
  });

  it('refuses anything else, whatever the client called it', () => {
    expect(sniffContentType(Buffer.from('MZ\x90\x00'))).toBeNull(); // a Windows .exe
    expect(sniffContentType(Buffer.from('<svg onload="x">'))).toBeNull();
    expect(sniffContentType(Buffer.alloc(0))).toBeNull();
  });
});

describe('safeFileName', () => {
  it('keeps a plain name', () => {
    expect(safeFileName('licence-front.jpg', 'f')).toBe('licence-front.jpg');
  });

  it('removes path parts, quotes and line breaks', () => {
    expect(safeFileName('../../etc/passwd', 'f')).toBe('etc_passwd');
    expect(safeFileName('a"b\r\nc.pdf', 'f')).toBe('a_b_c.pdf');
  });

  it('falls back when nothing usable is left', () => {
    expect(safeFileName(undefined, 'nid.png')).toBe('nid.png');
    expect(safeFileName('...', 'nid.png')).toBe('nid.png');
  });
});

describe('sha256Hex', () => {
  it('gives the 64-character fingerprint the table stores', () => {
    expect(sha256Hex(Buffer.from('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('isVehiclePaper', () => {
  it('splits driver papers from vehicle papers', () => {
    expect(isVehiclePaper(DriverDocumentType.NATIONAL_ID)).toBe(false);
    expect(isVehiclePaper(DriverDocumentType.TAX_TOKEN)).toBe(true);
  });
});

describe('checklistOf', () => {
  it('asks for two driver papers plus three per vehicle', () => {
    const list = checklistOf([3, 4], []);
    expect(list).toHaveLength(8);
    expect(list.every((c) => c.status === 'MISSING')).toBe(true);
    expect(list.filter((c) => c.vehicle_id === 4).map((c) => c.type)).toEqual([
      DriverDocumentType.VEHICLE_REGISTRATION,
      DriverDocumentType.FITNESS_CERTIFICATE,
      DriverDocumentType.TAX_TOKEN,
    ]);
  });

  it('shows the best state: APPROVED beats PENDING beats REJECTED', () => {
    const rows = [
      doc({ id: 1, status: DriverDocumentStatus.REJECTED, review_note: 'Blurry' }),
      doc({ id: 2, status: DriverDocumentStatus.APPROVED }),
      doc({ id: 3, status: DriverDocumentStatus.PENDING }),
    ];
    const [licence] = checklistOf([], rows);
    expect(licence).toMatchObject({ status: DriverDocumentStatus.APPROVED, document_id: 2, review_note: null });
  });

  it("passes the Admin's reason on when the only copy was rejected", () => {
    const [licence] = checklistOf([], [doc({ status: DriverDocumentStatus.REJECTED, review_note: 'Blurry' })]);
    expect(licence).toMatchObject({ status: DriverDocumentStatus.REJECTED, review_note: 'Blurry' });
  });

  it('ignores superseded copies and papers of another vehicle', () => {
    const rows = [
      doc({ status: DriverDocumentStatus.SUPERSEDED }),
      doc({ doc_type: DriverDocumentType.TAX_TOKEN, vehicle_id: 9, status: DriverDocumentStatus.APPROVED }),
    ];
    const list = checklistOf([3], rows);
    expect(list.every((c) => c.status === 'MISSING')).toBe(true);
  });
});

describe('UploadDocumentDto', () => {
  it('accepts a type and turns the form field vehicle_id into a number', async () => {
    const dto = plainToInstance(UploadDocumentDto, { type: 'TAX_TOKEN', vehicle_id: '3' });
    expect(await validate(dto)).toHaveLength(0);
    expect(dto.vehicle_id).toBe(3);
  });

  it('refuses an unknown type and a bad vehicle id', async () => {
    const errors = await validate(plainToInstance(UploadDocumentDto, { type: 'PASSPORT', vehicle_id: 'x' }));
    expect(errors.map((e) => e.property).sort()).toEqual(['type', 'vehicle_id']);
  });
});

describe('ReviewDocumentDto', () => {
  it('lets an approval go without a note', async () => {
    expect(await validate(plainToInstance(ReviewDocumentDto, { decision: 'APPROVED' }))).toHaveLength(0);
  });

  it('needs a note to reject', async () => {
    const errors = await validate(plainToInstance(ReviewDocumentDto, { decision: 'REJECTED', note: '  ' }));
    expect(errors.map((e) => e.property)).toEqual(['note']);
  });

  it('refuses another decision', async () => {
    const errors = await validate(plainToInstance(ReviewDocumentDto, { decision: 'MAYBE' }));
    expect(errors.map((e) => e.property)).toEqual(['decision']);
  });
});
