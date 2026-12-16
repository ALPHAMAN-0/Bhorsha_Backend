import { type EvidencePackData, pdfText, renderEvidencePack } from './evidence-pack.js';

// A real 1x1 PNG, a JPEG that is only a header (cannot be drawn) and a PDF.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const BROKEN_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PDF = Buffer.from('%PDF-1.4\n%test\n');
const at = new Date('2026-07-01T10:00:00Z');
const officer = { id: 1, name: 'Anyka Officer', role: 'SUPPORT' };
const rider = { id: 30, name: 'রোশনি Rider', role: 'RIDER' };
const driver = { id: 40, name: 'Karim Driver', role: 'DRIVER' };

const file = (id: number, contentType: string, content: Buffer) => ({
  id, fileName: `file-${id}`, contentType, sizeBytes: content.length, sha256: 'a'.repeat(64), caption: id === 1 ? 'The meter' : null,
  uploadedBy: rider, createdAt: at, content,
});

const data = (over: Partial<EvidencePackData> = {}): EvidencePackData => ({
  generatedAt: at,
  generatedBy: officer,
  case: {
    id: 12, type: 'OVERCHARGE', status: 'UNDER_REVIEW', description: 'চালক Tk 300 চাইলেন instead of Tk 260',
    amountClaimedPaisa: '30000', resolution: null, createdAt: at, resolvedAt: null,
    reporter: rider, subject: driver, assignedTo: officer,
  },
  ride: {
    id: 5, status: 'COMPLETED', vehicleType: 'CAR', isShared: false, driver,
    times: [['Booked', at], ['Cancelled', null]], cancelReason: null,
    passengers: [{ rider, status: 'DROPPED_OFF', pickup: { lat: 23.78, lng: 90.4 }, drop: { lat: 23.8, lng: 90.41 }, distanceM: 3400, farePaisa: '26000' }],
  },
  strikes: [{ id: 3, user: driver, status: 'ACTIVE', reason: 'Asked for more than the locked fare', issuedAt: at, expiresAt: at }],
  history: [{ at, action: 'CASE_CREATED', byUserId: 30 }, { at, action: 'CASE_UPDATED', byUserId: null }],
  evidence: [file(1, 'image/png', PNG), file(2, 'image/jpeg', BROKEN_JPEG), file(3, 'application/pdf', PDF)],
  ...over,
});

const pages = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type \/Page\b(?!s)/g) ?? []).length;

describe('renderEvidencePack', () => {
  it('makes a whole PDF, one page for the case and one per evidence file after the first', async () => {
    const pdf = await renderEvidencePack(data());
    const text = pdf.toString('latin1');
    expect(text.startsWith('%PDF-')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(pages(pdf)).toBeGreaterThanOrEqual(3);
  });

  it('draws a picture, and reports one it cannot draw instead of failing', async () => {
    const images = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Subtype \/Image/g) ?? []).length;
    expect(images(await renderEvidencePack(data({ evidence: [file(1, 'image/png', PNG)] })))).toBeGreaterThan(0);
    expect(images(await renderEvidencePack(data({ evidence: [file(2, 'image/jpeg', BROKEN_JPEG)] })))).toBe(0);
    expect(images(await renderEvidencePack(data({ evidence: [file(3, 'application/pdf', PDF)] })))).toBe(0);
  });

  it('copes with a case that has no ride, no strikes, no history and no files', async () => {
    const pdf = await renderEvidencePack(data({ ride: null, strikes: [], history: [], evidence: [] }));
    expect(pages(pdf)).toBe(1);
  });
});

describe('pdfText', () => {
  it('keeps Latin text and turns other scripts into ?', () => {
    expect(pdfText('Tk 300, café')).toBe('Tk 300, café');
    expect(pdfText('চালক Tk 300')).toBe('? Tk 300');
  });
});
