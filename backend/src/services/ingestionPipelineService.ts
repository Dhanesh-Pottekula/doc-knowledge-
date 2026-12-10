import type { TenantTransactionManager } from '../db/tenantTx.js';
import type { IFileStorage } from '../gateways/storage/fileStorage.interface.js';
import type { DocumentParserRegistry } from '../gateways/parsers/parserRegistry.js';
import type { HierarchicalTableChunker } from '../gateways/chunker/hierarchicalTableChunker.js';
import type { IEmbeddingProvider } from '../gateways/ai/interfaces.js';
import type { DocumentVersionRepository } from '../repositories/documentVersionRepository.js';
import type { ChunkRepository } from '../repositories/chunkRepository.js';
import type { PromptSafetyService } from './promptSafetyService.js';
import type { ChildChunkEntity, ParentChunkEntity } from '../domain/entities.js';

export interface IngestionJob {
  userId: string;
  documentId: string;
  versionId: string;
  versionNumber: number;
  title: string;
  originalFilename: string;
  mimeType: string;
  storageKey: string;
}

export class IngestionPipelineService {
  private readonly queue: IngestionJob[] = [];
  private readonly activeJobs = new Map<string, AbortController>();
  private readonly idleWaiters = new Map<string, Array<() => void>>();
  private runningCount = 0;
  private readonly maxConcurrency = 2;

  constructor(
    private readonly txManager: TenantTransactionManager,
    private readonly fileStorage: IFileStorage,
    private readonly parserRegistry: DocumentParserRegistry,
    private readonly chunker: HierarchicalTableChunker,
    private readonly embeddingProvider: IEmbeddingProvider,
    private readonly versionRepo: DocumentVersionRepository,
    private readonly chunkRepo: ChunkRepository,
    private readonly safetyService: PromptSafetyService
  ) {}

  enqueue(job: IngestionJob): void {
    this.queue.push(job);
    this.drainQueue();
  }

  abortByDocument(documentId: string): void {
    // Remove queued jobs for this document
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (this.queue[i]!.documentId === documentId) {
        this.queue.splice(i, 1);
      }
    }
    const ac = this.activeJobs.get(documentId);
    if (ac) {
      ac.abort();
      this.activeJobs.delete(documentId);
    }
  }

  waitForDocument(documentId: string): Promise<void> {
    const isQueued = this.queue.some((j) => j.documentId === documentId);
    const isActive = this.activeJobs.has(documentId);
    if (!isQueued && !isActive) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const list = this.idleWaiters.get(documentId) ?? [];
      list.push(resolve);
      this.idleWaiters.set(documentId, list);
    });
  }

  private notifyWaiters(documentId: string): void {
    const isQueued = this.queue.some((j) => j.documentId === documentId);
    const isActive = this.activeJobs.has(documentId);
    if (isQueued || isActive) return;
    const list = this.idleWaiters.get(documentId);
    if (list) {
      this.idleWaiters.delete(documentId);
      for (const resolve of list) resolve();
    }
  }

  private drainQueue(): void {
    while (this.runningCount < this.maxConcurrency && this.queue.length > 0) {
      const job = this.queue.shift()!;
      const ac = new AbortController();
      this.activeJobs.set(job.documentId, ac);
      this.runningCount += 1;

      void this.runJob(job, ac.signal).finally(() => {
        this.runningCount -= 1;
        this.activeJobs.delete(job.documentId);
        this.notifyWaiters(job.documentId);
        this.drainQueue();
      });
    }
  }

  private async updateStageSafe(
    userId: string,
    versionId: string,
    status: 'parsing' | 'chunking' | 'embedding' | 'failed',
    errorMessage: string | null = null
  ): Promise<void> {
    await this.txManager
      .runAsTenant(userId, (client) =>
        this.versionRepo.updateStage(client, versionId, status, errorMessage)
      )
      .catch(() => undefined);
  }

  private async runJob(job: IngestionJob, signal: AbortSignal): Promise<void> {
    try {
      if (signal.aborted) return;

      // 1. Parsing
      await this.updateStageSafe(job.userId, job.versionId, 'parsing');
      const buffer = await this.fileStorage.readBuffer(job.storageKey);
      const parser = this.parserRegistry.resolve(job.mimeType);
      const parsedDoc = await parser.parse(buffer, job.originalFilename, signal);

      if (signal.aborted) return;

      if (parsedDoc.is_fully_scanned) {
        await this.updateStageSafe(
          job.userId,
          job.versionId,
          'failed',
          'Scanned image-only PDF detected; OCR is not enabled in v1.'
        );
        return;
      }

      // 2. Chunking & Overview
      await this.updateStageSafe(job.userId, job.versionId, 'chunking');
      const hierarchy = await this.chunker.buildHierarchy(
        { title: job.title, versionNumber: job.versionNumber },
        parsedDoc,
        this.safetyService,
        signal
      );

      if (signal.aborted) return;

      if (hierarchy.parents.length === 0 || hierarchy.children.length === 0) {
        await this.updateStageSafe(
          job.userId,
          job.versionId,
          'failed',
          'No extractable text or tables found in document.'
        );
        return;
      }

      // 3. Embedding
      await this.updateStageSafe(job.userId, job.versionId, 'embedding');
      const vectors = await this.embeddingProvider.embedBatch(
        hierarchy.children.map((c) => c.search_text),
        signal
      );

      if (signal.aborted) return;

      const parentEntities: ParentChunkEntity[] = hierarchy.parents.map((p) => ({
        ...p,
        user_id: job.userId,
        document_id: job.documentId,
        version_id: job.versionId,
      }));

      const childEntities: ChildChunkEntity[] = hierarchy.children.map(
        (c, idx) => {
          const vec = vectors[idx];
          if (!vec) {
            throw new Error(`Missing embedding vector at index ${idx}`);
          }
          return {
            id: c.id,
            user_id: job.userId,
            document_id: job.documentId,
            version_id: job.versionId,
            parent_chunk_id: c.parent_chunk_id,
            is_active: false,
            child_kind: c.child_kind,
            search_text: c.search_text,
            embedding: vec,
          };
        }
      );

      // 4. Single ACID Activation Transaction (RLS-enforced)
      await this.txManager.runAsTenant(job.userId, async (client) => {
        if (signal.aborted) {
          throw new Error('Ingestion aborted before activation commit');
        }
        await this.chunkRepo.bulkInsertHierarchy(
          client,
          parentEntities,
          childEntities
        );
        await this.versionRepo.activateVersionAtomically(
          client,
          job.documentId,
          job.versionId,
          {
            pageCount: parsedDoc.page_count,
            tableCount: parsedDoc.table_count,
            unreadablePages: parsedDoc.unreadable_pages,
            overview: hierarchy.overview,
          }
        );
      });
    } catch (err) {
      if (signal.aborted) return;
      const msg =
        err instanceof Error ? err.message : 'Unexpected ingestion error';
      await this.updateStageSafe(
        job.userId,
        job.versionId,
        'failed',
        msg.slice(0, 500)
      );
    }
  }
}
