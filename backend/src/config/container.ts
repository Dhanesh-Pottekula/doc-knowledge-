import type { Pool } from 'pg';
import type { AppEnv } from './env.js';
import { createAppPool } from '../db/pool.js';
import { TenantTransactionManager } from '../db/tenantTx.js';
import { UserRepository } from '../repositories/userRepository.js';
import { DocumentRepository } from '../repositories/documentRepository.js';
import { DocumentVersionRepository } from '../repositories/documentVersionRepository.js';
import { ChunkRepository } from '../repositories/chunkRepository.js';
import { ChatRepository } from '../repositories/chatRepository.js';
import { LocalDiskStorage } from '../gateways/storage/localDiskStorage.js';
import { SidecarPdfParser } from '../gateways/parsers/sidecarPdfParser.js';
import { DocxParser } from '../gateways/parsers/docxParser.js';
import { PlainTextParser } from '../gateways/parsers/plainTextParser.js';
import { DocumentParserRegistry } from '../gateways/parsers/parserRegistry.js';
import { createAIProviders, type AIProviders } from '../gateways/ai/providerFactory.js';
import { HierarchicalTableChunker } from '../gateways/chunker/hierarchicalTableChunker.js';
import { AuthService } from '../services/authService.js';
import { PromptSafetyService } from '../services/promptSafetyService.js';
import { CitationVerifierService } from '../services/citationVerifierService.js';
import { IngestionPipelineService } from '../services/ingestionPipelineService.js';
import { DocumentService } from '../services/documentService.js';
import { ChatContextCompactor } from '../services/chatContextCompactor.js';
import { RagOrchestratorService } from '../services/ragOrchestratorService.js';

export interface AppContainer {
  env: AppEnv;
  pool: Pool;
  txManager: TenantTransactionManager;
  aiProviders: AIProviders;
  userRepo: UserRepository;
  docRepo: DocumentRepository;
  versionRepo: DocumentVersionRepository;
  chunkRepo: ChunkRepository;
  chatRepo: ChatRepository;
  authService: AuthService;
  safetyService: PromptSafetyService;
  citationVerifier: CitationVerifierService;
  ingestionPipeline: IngestionPipelineService;
  documentService: DocumentService;
  compactor: ChatContextCompactor;
  ragOrchestrator: RagOrchestratorService;
}

export function createContainer(
  env: AppEnv,
  overrides?: Partial<AIProviders>
): AppContainer {
  const pool = createAppPool(env.DATABASE_APP_URL);
  const txManager = new TenantTransactionManager(pool, env.APP_DB_USER);

  const aiProviders: AIProviders = {
    ...createAIProviders(env),
    ...overrides,
  };

  const userRepo = new UserRepository();
  const docRepo = new DocumentRepository();
  const versionRepo = new DocumentVersionRepository();
  const chunkRepo = new ChunkRepository();
  const chatRepo = new ChatRepository();

  const fileStorage = new LocalDiskStorage(env.STORAGE_ROOT);
  const parserRegistry = new DocumentParserRegistry([
    new SidecarPdfParser(env.ML_SIDECAR_URL, 60000),
    new DocxParser(),
    new PlainTextParser(),
  ]);

  const safetyService = new PromptSafetyService();
  const citationVerifier = new CitationVerifierService(safetyService);
  const chunker = new HierarchicalTableChunker(aiProviders.helperLlm);

  const authService = new AuthService(txManager, userRepo, env.JWT_SECRET);
  const ingestionPipeline = new IngestionPipelineService(
    txManager,
    fileStorage,
    parserRegistry,
    chunker,
    aiProviders.embeddingProvider,
    versionRepo,
    chunkRepo,
    safetyService
  );
  const documentService = new DocumentService(
    txManager,
    docRepo,
    versionRepo,
    chatRepo,
    fileStorage,
    ingestionPipeline
  );
  const compactor = new ChatContextCompactor(
    txManager,
    chatRepo,
    aiProviders.helperLlm
  );
  const ragOrchestrator = new RagOrchestratorService(
    txManager,
    chunkRepo,
    chatRepo,
    aiProviders.embeddingProvider,
    aiProviders.rerankerProvider,
    aiProviders.chatLlm,
    aiProviders.helperLlm,
    safetyService,
    citationVerifier,
    compactor
  );

  return {
    env,
    pool,
    txManager,
    aiProviders,
    userRepo,
    docRepo,
    versionRepo,
    chunkRepo,
    chatRepo,
    authService,
    safetyService,
    citationVerifier,
    ingestionPipeline,
    documentService,
    compactor,
    ragOrchestrator,
  };
}
