import type { Response } from 'express';

export interface FileToSend {
  content: Buffer;
  contentType: string;
  fileName: string;
}

/**
 * Sends a stored file (a driver document, complaint evidence, an evidence pack) as a download.
 * It bypasses the { success, data } envelope on purpose: the body is the file itself.
 * The browser must never guess another type, and nobody may cache a private file.
 */
export function sendFile(res: Response, file: FileToSend): void {
  const name = file.fileName.replace(/["\\\r\n]/g, '_');
  res
    .status(200)
    .set({
      'Content-Type': file.contentType,
      'Content-Length': String(file.content.length),
      'Content-Disposition': `attachment; filename="${name}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    })
    .end(file.content);
}
