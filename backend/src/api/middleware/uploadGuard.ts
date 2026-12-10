import crypto from 'node:crypto';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import {
  PayloadTooLargeError,
  UnsupportedMediaError,
  ValidationError,
} from '../../domain/errors.js';
import type { ValidatedUploadFile } from '../../services/documentService.js';

export interface UploadRequest extends Request {
  validatedFile?: ValidatedUploadFile;
}

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.docx', '.md', '.txt']);

function isPdfMagic(buf: Buffer): boolean {
  return (
    buf.length >= 5 &&
    buf[0] === 0x25 &&
    buf[1] === 0x50 &&
    buf[2] === 0x44 &&
    buf[3] === 0x46 &&
    buf[4] === 0x2d
  ); // %PDF-
}

function isZipMagic(buf: Buffer): boolean {
  return (
    buf.length >= 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07) &&
    (buf[3] === 0x04 || buf[3] === 0x06 || buf[3] === 0x08)
  );
}

function isLikelyUtf8Text(buf: Buffer): boolean {
  if (buf.length === 0) return false;
  // Reject NUL bytes (binary files)
  const sample = buf.subarray(0, Math.min(buf.length, 8192));
  if (sample.includes(0x00)) return false;
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    decoder.decode(sample);
    return true;
  } catch {
    return false;
  }
}

export function createUploadMiddleware(maxUploadMb: number) {
  const maxBytes = maxUploadMb * 1024 * 1024;
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes },
  });

  const multerSingle = upload.single('file');

  return (req: UploadRequest, res: Response, next: NextFunction): void => {
    multerSingle(req, res, (err: unknown) => {
      if (err) {
        if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
          next(
            new PayloadTooLargeError(
              `File exceeds maximum size of ${maxUploadMb} MB`
            )
          );
          return;
        }
        next(err);
        return;
      }

      const file = req.file;
      if (!file) {
        next(new ValidationError('No file uploaded under field "file"'));
        return;
      }

      const ext = path.extname(file.originalname).toLowerCase();
      if (!ALLOWED_EXTENSIONS.has(ext)) {
        next(
          new UnsupportedMediaError(
            `Unsupported file extension '${ext}'. Allowed: .pdf, .docx, .md, .txt`
          )
        );
        return;
      }

      const buf = file.buffer;
      let verifiedMime: string;

      if (ext === '.pdf') {
        if (!isPdfMagic(buf)) {
          next(
            new UnsupportedMediaError(
              'File does not have a valid %PDF- header'
            )
          );
          return;
        }
        verifiedMime = 'application/pdf';
      } else if (ext === '.docx') {
        if (!isZipMagic(buf)) {
          next(
            new UnsupportedMediaError(
              'File does not have a valid DOCX (OOXML ZIP) header'
            )
          );
          return;
        }
        verifiedMime =
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      } else {
        if (!isLikelyUtf8Text(buf)) {
          next(
            new UnsupportedMediaError(
              'Text/Markdown file is empty or contains invalid binary bytes'
            )
          );
          return;
        }
        verifiedMime = ext === '.md' ? 'text/markdown' : 'text/plain';
      }

      const sha256Hash = crypto.createHash('sha256').update(buf).digest('hex');

      req.validatedFile = {
        originalFilename: path.basename(file.originalname),
        mimeType: verifiedMime,
        sizeBytes: file.size,
        sha256Hash,
        buffer: buf,
      };
      next();
    });
  };
}
