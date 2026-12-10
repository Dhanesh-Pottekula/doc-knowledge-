import type { Readable } from 'node:stream';
import { v4 as uuidv4 } from 'uuid';
import type { TenantTransactionManager } from '../db/tenantTx.js';
import type { DocumentRepository } from '../repositories/documentRepository.js';
import type { DocumentVersionRepository } from '../repositories/documentVersionRepository.js';
import type { ChatRepository } from '../repositories/chatRepository.js';
import type { IFileStorage } from '../gateways/storage/fileStorage.interface.js';
import type { IngestionPipelineService } from './ingestionPipelineService.js';
import type {
  DeleteSummaryDTO,
  DocumentVersionDTO,
  DocumentWithActiveVersionDTO,
  UploadOutcomeDTO,
} from '../domain/dtos.js';
import { ConflictError, NotFoundError } from '../domain/errors.js';
import { extractBaseStem, normalizeFilename } from '../domain/filenameUtils.js';

export interface ValidatedUploadFile {
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  sha256Hash: string;
  buffer: Buffer;
}

export interface UploadOptions {
  targetDocumentId?: string;
  conflictMode?: 'new_version' | 'separate_document';
}

export interface FileStreamDTO {
  stream: Readable;
  mimeType: string;
  originalFilename: string;
}

export class DocumentService {
  constructor(
    private readonly txManager: TenantTransactionManager,
    private readonly docRepo: DocumentRepository,
    private readonly versionRepo: DocumentVersionRepository,
    private readonly chatRepo: ChatRepository,
    private readonly fileStorage: IFileStorage,
    private readonly ingestionPipeline: IngestionPipelineService
  ) {}

  async list(userId: string): Promise<DocumentWithActiveVersionDTO[]> {
    return this.txManager.runAsTenant(userId, (client) =>
      this.docRepo.listWithActiveAndLatestVersions(client)
    );
  }

  async getVersions(
    userId: string,
    documentId: string
  ): Promise<DocumentVersionDTO[]> {
    return this.txManager.runAsTenant(userId, async (client) => {
      const doc = await this.docRepo.findById(client, documentId);
      if (!doc) {
        throw new NotFoundError('Document not found');
      }
      const versions = await this.versionRepo.listByDocument(client, documentId);
      return versions.map((v) => ({
        id: v.id,
        version_number: v.version_number,
        status: v.status,
        is_active: v.is_active,
        sha256_hash: v.sha256_hash,
        original_filename: v.original_filename,
        mime_type: v.mime_type,
        file_size_bytes: Number(v.file_size_bytes),
        page_count: v.page_count,
        table_count: v.table_count,
        unreadable_pages: v.unreadable_pages_json ?? [],
        overview: v.overview_json,
        error_message: v.error_message,
        created_at: v.created_at.toISOString(),
        activated_at: v.activated_at ? v.activated_at.toISOString() : null,
      }));
    });
  }

  async upload(
    userId: string,
    file: ValidatedUploadFile,
    opts: UploadOptions = {}
  ): Promise<UploadOutcomeDTO> {
    const normName = normalizeFilename(file.originalFilename);
    const baseStem = extractBaseStem(file.originalFilename);

    const txOutcome = await this.txManager.runAsTenant(userId, async (client) => {
      let targetDocId = opts.targetDocumentId;
      let docTitle = file.originalFilename;

      if (targetDocId) {
        const locked = await this.docRepo.lockForUpdate(client, targetDocId);
        if (!locked) {
          throw new NotFoundError('Target document not found');
        }
        const existingDoc = await this.docRepo.findById(client, targetDocId);
        if (!existingDoc) {
          throw new NotFoundError('Target document not found');
        }
        docTitle = existingDoc.title;
      } else {
        const existingMatch = await this.docRepo.findByStemOrFilename(
          client,
          normName,
          baseStem
        );

        if (existingMatch && !opts.conflictMode) {
          const activeVer = await this.versionRepo.findActiveByDocumentId(
            client,
            existingMatch.id
          );
          throw new ConflictError(
            `A document matching '${file.originalFilename}' ('${existingMatch.title}') already exists in your library.`,
            'VERSION_CONFLICT',
            {
              existing_document_id: existingMatch.id,
              existing_title: existingMatch.title,
              current_active_version: activeVer?.version_number ?? 1,
              allowed_modes: ['new_version', 'separate_document'],
            }
          );
        }

        if (existingMatch && opts.conflictMode === 'new_version') {
          await this.docRepo.lockForUpdate(client, existingMatch.id);
          targetDocId = existingMatch.id;
          docTitle = existingMatch.title;
        }
      }

      if (targetDocId) {
        const activeVer = await this.versionRepo.findActiveByDocumentId(
          client,
          targetDocId
        );
        if (activeVer && activeVer.sha256_hash === file.sha256Hash) {
          return {
            outcome: {
              document_id: targetDocId,
              version_id: activeVer.id,
              title: docTitle,
              version_number: activeVer.version_number,
              status: activeVer.status,
              deduplicated: true,
            } satisfies UploadOutcomeDTO,
            job: null,
          };
        }
      } else {
        const created = await this.docRepo.create(
          client,
          userId,
          file.originalFilename,
          normName,
          baseStem
        );
        targetDocId = created.id;
        docTitle = created.title;
      }

      const nextVersionNumber = await this.versionRepo.getNextVersionNumber(
        client,
        targetDocId
      );
      const versionId = uuidv4();
      const storageKey = `${userId}/${targetDocId}/${versionId}/${file.sha256Hash.slice(0, 8)}.bin`;

      // Persist binary before committing queued row
      await this.fileStorage.save(storageKey, file.buffer);

      const ver = await this.versionRepo.createPending(
        client,
        {
          id: versionId,
          userId,
          documentId: targetDocId,
          sha256Hash: file.sha256Hash,
          originalFilename: file.originalFilename,
          mimeType: file.mimeType,
          fileSizeBytes: file.sizeBytes,
          storageKey,
        },
        nextVersionNumber
      );

      await this.docRepo.touchUpdatedAt(client, targetDocId);

      return {
        outcome: {
          document_id: targetDocId,
          version_id: ver.id,
          title: docTitle,
          version_number: ver.version_number,
          status: ver.status,
          deduplicated: false,
        } satisfies UploadOutcomeDTO,
        job: {
          userId,
          documentId: targetDocId,
          versionId: ver.id,
          versionNumber: ver.version_number,
          title: docTitle,
          originalFilename: file.originalFilename,
          mimeType: file.mimeType,
          storageKey,
        },
      };
    });

    if (txOutcome.job) {
      this.ingestionPipeline.enqueue(txOutcome.job);
    }

    return txOutcome.outcome;
  }

  async streamOriginalFile(
    userId: string,
    documentId: string,
    versionId: string
  ): Promise<FileStreamDTO> {
    const version = await this.txManager.runAsTenant(userId, (client) =>
      this.versionRepo.getForDownload(client, documentId, versionId)
    );
    if (!version) {
      throw new NotFoundError('Document version not found');
    }

    const stream = await this.fileStorage.createReadStream(version.storage_key);
    return {
      stream,
      mimeType: version.mime_type,
      originalFilename: version.original_filename,
    };
  }

  async deletePermanently(
    userId: string,
    documentId: string
  ): Promise<DeleteSummaryDTO> {
    // 1. Cancel any active/queued ingestion job for this document
    this.ingestionPipeline.abortByDocument(documentId);

    // 2. Scrub citations + cascade DELETE in one ACID RLS transaction
    const { versionsPurged, citationsScrubbed } =
      await this.txManager.runAsTenant(userId, async (client) => {
        const doc = await this.docRepo.findById(client, documentId);
        if (!doc) {
          throw new NotFoundError('Document not found');
        }

        const verCount = await this.versionRepo.countByDocument(
          client,
          documentId
        );
        const scrubbed = await this.chatRepo.scrubDeletedDocumentCitations(
          client,
          documentId
        );
        const deleted = await this.docRepo.hardDelete(client, documentId);
        if (!deleted) {
          throw new NotFoundError('Document not found');
        }
        return { versionsPurged: verCount, citationsScrubbed: scrubbed };
      });

    // 3. Delete physical files from disk
    let filesRemoved = 0;
    try {
      filesRemoved = await this.fileStorage.deletePrefix(
        `${userId}/${documentId}`
      );
    } catch {
      // Retry once asynchronously; DB state is already completely purged
      setTimeout(() => {
        void this.fileStorage
          .deletePrefix(`${userId}/${documentId}`)
          .catch(() => undefined);
      }, 500);
    }

    return {
      deleted: true,
      document_id: documentId,
      versions_purged: versionsPurged,
      citations_scrubbed: citationsScrubbed,
      files_removed: filesRemoved,
    };
  }
}
