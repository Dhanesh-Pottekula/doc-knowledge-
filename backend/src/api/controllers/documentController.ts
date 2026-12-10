import type { NextFunction, Response } from 'express';
import { z } from 'zod';
import type { DocumentService } from '../../services/documentService.js';
import type { AuthenticatedRequest } from '../middleware/authGuard.js';
import type { UploadRequest } from '../middleware/uploadGuard.js';
import { ValidationError } from '../../domain/errors.js';

const uuidParam = z.string().uuid();

const uploadBodySchema = z.object({
  target_document_id: z.string().uuid().optional(),
  conflict_mode: z.enum(['new_version', 'separate_document']).optional(),
});

export class DocumentController {
  constructor(private readonly documentService: DocumentService) {}

  list = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const docs = await this.documentService.list(req.userId!);
      res.status(200).json({ documents: docs });
    } catch (err) {
      next(err);
    }
  };

  upload = async (
    req: AuthenticatedRequest & UploadRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const file = req.validatedFile;
      if (!file) {
        throw new ValidationError('Missing validated file');
      }
      const parsedBody = uploadBodySchema.safeParse(req.body ?? {});
      if (!parsedBody.success) {
        throw new ValidationError('Invalid upload options');
      }

      const outcome = await this.documentService.upload(req.userId!, file, {
        targetDocumentId: parsedBody.data.target_document_id,
        conflictMode: parsedBody.data.conflict_mode,
      });
      res.status(outcome.deduplicated ? 200 : 202).json(outcome);
    } catch (err) {
      next(err);
    }
  };

  versions = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const docId = uuidParam.safeParse(req.params.docId);
      if (!docId.success) throw new ValidationError('Invalid document ID');
      const versions = await this.documentService.getVersions(
        req.userId!,
        docId.data
      );
      res.status(200).json({ versions });
    } catch (err) {
      next(err);
    }
  };

  streamFile = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const docId = uuidParam.safeParse(req.params.docId);
      const verId = uuidParam.safeParse(req.params.verId);
      if (!docId.success || !verId.success) {
        throw new ValidationError('Invalid document or version ID');
      }

      const fileDto = await this.documentService.streamOriginalFile(
        req.userId!,
        docId.data,
        verId.data
      );

      res.setHeader('Content-Type', fileDto.mimeType);
      res.setHeader(
        'Content-Disposition',
        `inline; filename="${fileDto.originalFilename.replace(/"/g, '')}"`
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');

      fileDto.stream.on('error', (err) => next(err));
      fileDto.stream.pipe(res);
    } catch (err) {
      next(err);
    }
  };

  delete = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const docId = uuidParam.safeParse(req.params.docId);
      if (!docId.success) throw new ValidationError('Invalid document ID');
      const summary = await this.documentService.deletePermanently(
        req.userId!,
        docId.data
      );
      res.status(200).json(summary);
    } catch (err) {
      next(err);
    }
  };
}
