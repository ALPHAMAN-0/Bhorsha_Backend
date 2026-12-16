import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { createHash } from 'node:crypto';

/**
 * Files people upload and the API keeps in Postgres (bytea): driver papers (R6) and complaint
 * evidence (R12). Until object storage exists, a file is at most 2 MB and must be a JPEG, a PNG or
 * a PDF, judged by its content.
 */
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

export type StoredContentType = 'image/jpeg' | 'image/png' | 'application/pdf';

/** The uploaded file as multer hands it over (memory storage). */
export interface UploadedFileLike {
  buffer: Buffer;
  originalname?: string;
  size: number;
}

/**
 * The real type of the file, from its first bytes. The Content-Type a client sends is not trusted:
 * a renamed .exe must not be stored as a photo.
 */
export function sniffContentType(bytes: Buffer): StoredContentType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= png.length && png.every((b, i) => bytes[i] === b)) {
    return 'image/png';
  }
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString('latin1') === '%PDF-') {
    return 'application/pdf';
  }
  return null;
}

/** A file name safe to store and to send back in Content-Disposition: letters, digits, dot, dash, underscore. */
export function safeFileName(name: string | undefined, fallback: string): string {
  const cleaned = (name ?? '')
    .normalize('NFKD')
    .replace(/[^\w.-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+/, '')
    .slice(-120);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The file's bytes and real type, or 400 / 413 with what is wrong. */
export function checkUpload(file: UploadedFileLike | undefined, what: string): { bytes: Buffer; contentType: StoredContentType } {
  if (!file?.buffer || file.size === 0) {
    throw new BadRequestException(`Attach the ${what} as "file" (multipart/form-data)`);
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new PayloadTooLargeException('The file is larger than 2 MB');
  }
  const contentType = sniffContentType(file.buffer);
  if (!contentType) {
    throw new BadRequestException('Only JPEG, PNG or PDF files are accepted');
  }
  return { bytes: file.buffer, contentType };
}
