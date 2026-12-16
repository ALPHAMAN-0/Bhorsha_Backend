import PDFDocument from 'pdfkit';
import { paisaToTk } from '../../common/money.js';

/**
 * The evidence pack (R12, FR-TS-2): one PDF with everything an officer needs to decide a case, or
 * to hand it on: the case, the ride, strikes, what happened and every evidence file with its
 * SHA-256. Pure: the service loads the data, this only draws it.
 */

export interface Party {
  id: number;
  name: string;
  role: string;
}

export interface PackPoint {
  lat: number;
  lng: number;
}

export interface EvidencePackData {
  generatedAt: Date;
  generatedBy: Party;
  case: {
    id: number;
    type: string;
    status: string;
    description: string;
    amountClaimedPaisa: string | number | null;
    resolution: string | null;
    createdAt: Date;
    resolvedAt: Date | null;
    reporter: Party;
    subject: Party | null;
    assignedTo: Party | null;
  };
  ride: {
    id: number;
    status: string;
    vehicleType: string;
    isShared: boolean;
    driver: Party | null;
    times: Array<[label: string, at: Date | null]>;
    cancelReason: string | null;
    passengers: Array<{
      rider: Party;
      status: string;
      pickup: PackPoint;
      drop: PackPoint;
      distanceM: number;
      farePaisa: string | number;
    }>;
  } | null;
  strikes: Array<{ id: number; user: Party; status: string; reason: string; issuedAt: Date; expiresAt: Date }>;
  history: Array<{ at: Date; action: string; byUserId: number | null }>;
  evidence: Array<{
    id: number;
    fileName: string;
    contentType: string;
    sizeBytes: number;
    sha256: string;
    caption: string | null;
    uploadedBy: Party;
    createdAt: Date;
    content: Buffer;
  }>;
}

const DHAKA_TIME = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dhaka', dateStyle: 'medium', timeStyle: 'short' });
const IMAGE_BOX: [number, number] = [420, 260];
/** A file's details and its picture: about 400 points. */
const ROOM_FOR_FIRST_FILE = 420;

/**
 * The built-in PDF fonts have Latin letters only: anything else (Bangla, emoji) prints as "?".
 * The text itself stays readable in the case in the app.
 */
export const pdfText = (value: string): string => value.replace(/[^\n -~ -ÿ]+/g, '?');

const when = (at: Date | null): string => (at ? `${DHAKA_TIME.format(new Date(at))} (Dhaka)` : '-');
const party = (p: Party | null): string => (p ? `${pdfText(p.name)} (user ${p.id}, ${p.role})` : '-');
const tk = (paisa: string | number): string => `Tk ${paisaToTk(paisa).toFixed(2)}`;
const size = (bytes: number): string => (bytes < 1024 ? `${bytes} bytes` : `${(bytes / 1024).toFixed(1)} KB`);
const at = (p: PackPoint): string => `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;

export function renderEvidencePack(data: EvidencePackData): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margin: 50,
    bufferPages: true,
    info: { Title: `Evidence pack, case ${data.case.id}`, Author: 'Bhorsha Support', Subject: 'Support case evidence' },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  header(doc, data);
  caseSection(doc, data.case);
  rideSection(doc, data.ride);
  strikesSection(doc, data.strikes);
  historySection(doc, data.history);
  evidenceSection(doc, data.evidence);
  pageNumbers(doc, data.case.id);
  doc.end();
  return done;
}

function heading(doc: PDFKit.PDFDocument, text: string): void {
  doc.moveDown(0.8).font('Helvetica-Bold').fontSize(13).fillColor('#0b5394').text(text).fillColor('black').moveDown(0.3);
}

function field(doc: PDFKit.PDFDocument, label: string, value: string): void {
  doc.font('Helvetica-Bold').fontSize(10).text(`${label}: `, { continued: true }).font('Helvetica').text(pdfText(value));
}

function header(doc: PDFKit.PDFDocument, data: EvidencePackData): void {
  doc.font('Helvetica-Bold').fontSize(20).text('Bhorsha evidence pack');
  doc.font('Helvetica').fontSize(12).text(`Support case ${data.case.id}`);
  doc.moveDown(0.5).fontSize(9).fillColor('#555555');
  doc.text(`Made ${when(data.generatedAt)} by ${party(data.generatedBy)}.`);
  doc.text('Confidential: it holds personal data. Share it only as the case requires.');
  doc.text('Each file carries its SHA-256: hashing the file again must give the same value.');
  doc.fillColor('black');
}

function caseSection(doc: PDFKit.PDFDocument, c: EvidencePackData['case']): void {
  heading(doc, 'The case');
  field(doc, 'Type', c.type);
  field(doc, 'Status', c.status);
  field(doc, 'Reported by', party(c.reporter));
  field(doc, 'About', party(c.subject));
  field(doc, 'Officer', party(c.assignedTo));
  field(doc, 'Opened', when(c.createdAt));
  if (c.amountClaimedPaisa !== null) {
    field(doc, 'Amount demanded', tk(c.amountClaimedPaisa));
  }
  doc.moveDown(0.3).font('Helvetica-Bold').text('What the reporter wrote:');
  doc.font('Helvetica').text(pdfText(c.description), { align: 'left' });
  if (c.resolution) {
    doc.moveDown(0.3);
    field(doc, `Decision (${when(c.resolvedAt)})`, c.resolution);
  }
}

function rideSection(doc: PDFKit.PDFDocument, ride: EvidencePackData['ride']): void {
  heading(doc, 'The ride');
  if (!ride) {
    doc.font('Helvetica').fontSize(10).text('The case names no ride.');
    return;
  }
  field(doc, 'Ride', `${ride.id}, ${ride.vehicleType}${ride.isShared ? ' (shared)' : ''}, ${ride.status}`);
  field(doc, 'Driver', party(ride.driver));
  for (const [label, time] of ride.times) {
    field(doc, label, when(time));
  }
  if (ride.cancelReason) {
    field(doc, 'Cancel reason', ride.cancelReason);
  }
  ride.passengers.forEach((p, i) => {
    doc.moveDown(0.2);
    field(doc, `Passenger ${i + 1}`, `${party(p.rider)}, ${p.status}`);
    doc.font('Helvetica').fontSize(9).text(
      `   pickup ${at(p.pickup)}, drop-off ${at(p.drop)}, ${(p.distanceM / 1000).toFixed(2)} km, fare ${tk(p.farePaisa)}`,
    );
  });
}

function strikesSection(doc: PDFKit.PDFDocument, strikes: EvidencePackData['strikes']): void {
  heading(doc, 'Strikes from this case');
  if (strikes.length === 0) {
    doc.font('Helvetica').fontSize(10).text('None.');
    return;
  }
  for (const s of strikes) {
    field(doc, `Strike ${s.id}`, `${party(s.user)}, ${s.status}, ${when(s.issuedAt)} until ${when(s.expiresAt)}`);
    doc.font('Helvetica').fontSize(9).text(`   ${pdfText(s.reason)}`);
  }
}

function historySection(doc: PDFKit.PDFDocument, history: EvidencePackData['history']): void {
  heading(doc, 'What happened (audit log)');
  if (history.length === 0) {
    doc.font('Helvetica').fontSize(10).text('Nothing recorded.');
    return;
  }
  doc.font('Helvetica').fontSize(9);
  for (const h of history) {
    doc.text(`${when(h.at)}  ${h.action}  by ${h.byUserId === null ? 'the system' : `user ${h.byUserId}`}`);
  }
}

function evidenceSection(doc: PDFKit.PDFDocument, evidence: EvidencePackData['evidence']): void {
  // The heading moves with the first file when the page has no room for its picture.
  if (evidence.length > 0 && doc.y > doc.page.height - ROOM_FOR_FIRST_FILE) {
    doc.addPage();
  }
  heading(doc, `Evidence (${evidence.length} ${evidence.length === 1 ? 'file' : 'files'})`);
  if (evidence.length === 0) {
    doc.font('Helvetica').fontSize(10).text('No files were attached.');
  }
  evidence.forEach((e, i) => {
    if (i > 0) {
      doc.addPage();
    }
    doc.font('Helvetica-Bold').fontSize(11).text(`File ${i + 1}: ${pdfText(e.fileName)}`);
    field(doc, 'Type and size', `${e.contentType}, ${size(e.sizeBytes)}`);
    field(doc, 'SHA-256', e.sha256);
    field(doc, 'Added', `${when(e.createdAt)} by ${party(e.uploadedBy)}`);
    if (e.caption) {
      field(doc, 'Caption', e.caption);
    }
    doc.moveDown(0.4);
    drawFile(doc, e);
  });
}

function drawFile(doc: PDFKit.PDFDocument, e: EvidencePackData['evidence'][number]): void {
  if (e.contentType === 'application/pdf') {
    doc.font('Helvetica-Oblique').fontSize(9).text('A PDF document: download it from the case to read it.');
    return;
  }
  try {
    doc.image(e.content, { fit: IMAGE_BOX });
  } catch (error) {
    doc.font('Helvetica-Oblique').fontSize(9).text(`The picture could not be drawn (${(error as Error).message}).`);
  }
}

function pageNumbers(doc: PDFKit.PDFDocument, caseId: number): void {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0; // writing in the margin must not open a new page
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#777777')
      .text(`Case ${caseId} evidence pack, page ${i + 1} of ${range.count}`, 50, doc.page.height - 35, {
        align: 'center',
        width: doc.page.width - 100,
      });
    doc.page.margins.bottom = bottom;
  }
}
